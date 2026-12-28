import { isStopCommand } from '../planner/evaluate';
import { isDraftCancellation } from './bot-actions';
import { addressedText } from './bot-address';
import { isChatReminderCancellation } from './chat-reminders';
import { cloudActive, inCloud } from './cloud-control';
import { botHandle, mac, seal } from './config';
import { owner, transaction } from './db';
import { webhookKey } from './inbox';
import { channelOwner, metaBinding, metaChatId, metaMode } from './meta-config';
import type { MetaEvent } from './meta-events';
import { ingestMeta, metaApplies, metaPayload } from './meta-routing';

// Only independent, ordinary private messages can share a transaction.
// Any alias, control, competing thread update or ineligible peer falls back
// to the ordinary per-peer path, including opt-outs while paused.
async function ordinaryMessages(events: MetaEvent[]) {
  const queued = new Set<string>();
  if (events.length < 2 || metaMode() !== 'active') return queued;
  const entries = events.map((e) => ({ e, chat: metaChatId(e.accountId, e.senderId) }));
  return transaction(async (c) => {
    // Same lock order and keys as ingestMeta -> ingestMessage. Sort within
    // each lock class so overlapping serverless instances cannot interleave.
    await c.query("SET LOCAL lock_timeout = '3s'");
    const lock = (keys: string[]) =>
      c.query(
        'SELECT pg_advisory_xact_lock(hashtextextended(k,0)) FROM (SELECT k FROM unnest($1::text[]) k ORDER BY k) ordered',
        [keys],
      );
    await lock(entries.map(({ chat }) => 'meta-ingress:' + chat));
    const o = channelOwner(await owner(c, 'share'), entries[0].chat);
    const account = o.account_id;
    if (
      !account ||
      !o.meta_dm_since ||
      !o.bot_direct_since ||
      !o.enabled_at ||
      !o.meta_dm_key ||
      o.meta_dm_key !== metaBinding(o) ||
      o.all_chats ||
      o.paused ||
      !o.active ||
      o.interrupted
    )
      return queued;
    const start = Math.max(+o.meta_dm_since, +o.bot_direct_since, +o.enabled_at);
    const handle = botHandle(o.bot_handle) || '';
    const fresh = entries.filter(({ e }) => {
      const command = addressedText(e.text, handle) ?? e.text;
      return (
        e.kind === 'new' &&
        metaApplies(e) &&
        e.senderId !== o.self_id &&
        Date.parse(e.at) >= start &&
        !isStopCommand(command) &&
        !isDraftCancellation(command) &&
        !isChatReminderCancellation(command) &&
        !/\bcancel\b/i.test(command)
      );
    });
    if (!fresh.length) return queued;
    const routes = fresh.map(({ chat }) => webhookKey(account, chat));
    await lock(routes);
    // Existing rows must pass the same private-chat tests as allowed(),
    // activeStart() and ingestMessage(). Hold those rows through commit.
    // Check marks even when the original queued body has already expired.
    // Only a newly inserted event can advance the 24-hour window.
    const result = await c.query<{ chat_id: string }>(
      `WITH incoming AS (
         SELECT * FROM unnest($1::text[],$2::text[],$3::bytea[],$4::text[],$5::text[],$6::timestamptz[],$7::bytea[],$10::text[],$11::text[])
           AS i(chat_id,peer,recipient,route,event_id,at_time,body,message_id,digest)
         WHERE NOT EXISTS (SELECT 1 FROM chat_routes WHERE verified AND webhook_key=i.route)
           AND NOT EXISTS (SELECT 1 FROM bot_enforcement)
       ), created AS (
         INSERT INTO threads(id,name,is_group,selected,bot_approved,direct_peer,started_at,synced,sync_after,meta_recipient)
         SELECT chat_id,'Direct message',false,true,true,peer,$8,true,NULL,recipient FROM incoming i
         ON CONFLICT DO NOTHING RETURNING id
       ), known AS (
         SELECT t.id FROM incoming i JOIN threads t ON t.id=i.chat_id
         WHERE t.bot_approved AND t.selected AND NOT t.is_group AND NOT t.muted AND NOT t.stopped
           AND t.direct_peer=i.peer AND t.meta_recipient IS NOT NULL AND t.started_at<=i.at_time
         FOR SHARE OF t SKIP LOCKED
       ), eligible AS (
         SELECT id FROM created UNION ALL SELECT id FROM known
       ), accepted AS (
         INSERT INTO events(id,account_id,chat_id,occurred_at,body,run_at)
         SELECT i.event_id,$9,i.chat_id,i.at_time,i.body,now()
         FROM incoming i JOIN eligible t ON t.id=i.chat_id
         WHERE NOT EXISTS (SELECT 1 FROM message_marks m WHERE m.chat_id=i.chat_id
           AND m.message_id=i.message_id AND m.digest=i.digest)
         ON CONFLICT DO NOTHING RETURNING chat_id,occurred_at
       )
       INSERT INTO bot_meta_windows(chat_id,inbound_at)
       SELECT chat_id,least(occurred_at,clock_timestamp()) FROM accepted
       ON CONFLICT(chat_id) DO UPDATE SET inbound_at=greatest(bot_meta_windows.inbound_at,excluded.inbound_at)
       RETURNING chat_id`,
      [
        fresh.map((x) => x.chat),
        fresh.map(({ chat, e }) => mac('participant', JSON.stringify([chat, e.senderId]))),
        fresh.map(({ chat, e }) => seal(chat, e.senderId)),
        routes,
        fresh.map((x) => x.e.eventId),
        fresh.map((x) => x.e.at),
        fresh.map(({ chat, e }) => seal(chat, metaPayload(e, account, chat))),
        new Date(start),
        account,
        fresh.map(({ e }) => e.id),
        fresh.map(({ e }) => mac('content', e.text)),
      ],
    );
    const inserted = new Set(result.rows.map((r) => r.chat_id));
    for (const { e, chat } of fresh) if (inserted.has(chat)) queued.add(e.eventId);
    return queued;
  });
}

type Arrival = {
  events: MetaEvent[];
  deadline: number;
  weight: number;
  resolve: (queued: boolean) => void;
  reject: (error: unknown) => void;
};

// Bound the admission queue separately from the six-client database pool.
// A crash, overload or failed commit must leave the request unacknowledged so
// Meta can retry it. Never use this queue for accepted work or cache consent.
const pending = new Map<Arrival, ReturnType<typeof setTimeout>>();
const maxWait = 15_000;
let waitingWeight = 0;
let running = false;
async function dispatch(batch: Arrival[]) {
  if (inCloud() && !(await cloudActive())) throw Error('Inactive webhook');
  const counts = new Map<string, number>();
  for (const { events } of batch)
    for (const e of events) counts.set(e.senderId, (counts.get(e.senderId) ?? 0) + 1);
  const singles = batch.flatMap(({ events }) =>
    events.length === 1 && counts.get(events[0].senderId) === 1 && events[0].kind === 'new' ? events : [],
  );
  const inserted = await ordinaryMessages(singles);
  const remaining = batch.filter((job) => {
    if (job.events.length !== 1 || !inserted.has(job.events[0].eventId)) return true;
    job.resolve(true);
    return false;
  });
  // Never split a provider batch. Preserve order across requests involving
  // the same peer and bound outstanding checkouts for exceptional events.
  const groups = new Map<string, Arrival[]>();
  const mixed = remaining.some((j) => j.events.length !== 1);
  for (const job of remaining) {
    const peer = mixed ? '' : job.events[0].senderId;
    if (!groups.has(peer)) groups.set(peer, []);
    groups.get(peer)!.push(job);
  }
  const work = groups.values();
  await Promise.all(
    Array.from({ length: Math.min(3, groups.size) }, async () => {
      for (const jobs of work)
        for (const job of jobs) {
          try {
            if (performance.now() >= job.deadline) throw Error('Webhook admission timeout');
            job.resolve(await ingestMeta(job.events));
          } catch (error) {
            job.reject(error);
          }
        }
    }),
  );
}

async function drain() {
  while (pending.size) {
    const batch: Arrival[] = [];
    for (const [job, timer] of pending) {
      pending.delete(job);
      clearTimeout(timer);
      waitingWeight -= job.weight;
      if (performance.now() >= job.deadline) job.reject(Error('Webhook admission timeout'));
      else batch.push(job);
      if (batch.length === 128) break;
    }
    if (!batch.length) break;
    try {
      await dispatch(batch);
    } catch (error) {
      for (const job of batch) job.reject(error);
    }
  }
  running = false;
}

export function ingestSignedMeta(events: MetaEvent[]) {
  return new Promise<boolean>((resolve, reject) => {
    if (!events.length) return resolve(false);
    // A long DM consumes proportionally more buffer space than a short one.
    const weight = events.reduce((n, e) => n + 1 + Math.floor(e.text.length / 1024), 0);
    if (waitingWeight + weight > 16384) return reject(Error('Webhook buffer full'));
    waitingWeight += weight;
    const job = { events, resolve, reject, weight, deadline: performance.now() + maxWait };
    pending.set(
      job,
      setTimeout(() => {
        if (!pending.delete(job)) return;
        waitingWeight -= weight;
        reject(Error('Webhook admission timeout'));
      }, maxWait),
    );
    if (!running) {
      running = true;
      setImmediate(drain);
    }
  });
}
