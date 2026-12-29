import type { PoolClient } from 'pg';
import type { ProviderEvent, RemoteMessage } from '../provider';
import { directMessages, mac, open, seal } from './config';
import { controlDb, db, owner, transaction, type Owner, type Thread } from './db';
import { ingestMessage } from './inbox';
import { graph, recordGraphFailure } from './meta-transport';
import { metaFields, MetaError, type MetaClient } from './meta-client';
import { channelOwner, metaBinding, metaChatId, metaMode, metaReady, metaWindowMs } from './meta-config';
import { metaMessageKey, type MetaEvent } from './meta-events';

const credential = () => mac('meta-credential', process.env.META_IG_ACCESS_TOKEN ?? '');
export async function metaStatus(o: Owner) {
  const current = metaBinding(o);
  const invalid =
    o.meta_credential &&
    (await controlDb().query('SELECT 1 FROM bot_meta_invalid WHERE credential=$1', [o.meta_credential]))
      .rowCount;
  return {
    route: o.meta_dm_key ? ('meta' as const) : ('unipile' as const),
    mode: metaMode(),
    configured: !!current,
    verifiedAt: current && o.meta_probe_key === current ? o.meta_probe_at?.toISOString() : undefined,
    checkedAt: o.meta_checked_at?.toISOString(),
    issue: invalid ? 'auth' : o.meta_issue || (o.meta_dm_key && !metaReady(o) ? 'configuration' : undefined),
  };
}

export function metaApplies(e: MetaEvent) {
  return (
    e.accountId === process.env.META_IG_ACCOUNT_ID &&
    e.senderId !== e.accountId &&
    /^\d+$/.test(e.senderId) &&
    Date.parse(e.at) <= Date.now() + 5000
  );
}

export function metaPayload(
  e: MetaEvent,
  accountId: string,
  chatId: string,
): Extract<ProviderEvent, { message: RemoteMessage }> {
  const message = {
    chatId,
    senderId: e.senderId,
    id: e.id,
    self: false,
    text: e.text,
    at: e.at,
    replyTo: e.replyTo,
  };
  const base = { message, accountId, eventId: e.eventId };
  return e.kind === 'reaction'
    ? { ...base, kind: 'reaction', removed: !!e.removed }
    : { ...base, kind: e.kind === 'edit' ? 'update' : e.kind };
}

// A WhatsApp phone preview has its own Graph ID but no signed DM. Exclude
// only an empty companion to a verified phone message, before *both* missed
// webhook recovery and the last-message check. Graph timestamps lose millis.
export async function withoutPhonePreviews(
  c: PoolClient,
  chat: string,
  account: string,
  peer: string,
  history: Awaited<ReturnType<MetaClient['history']>>,
) {
  const candidates = history.flatMap((item, i) => {
    const previous = history[i - 1];
    if (!item.emptyItem || !previous || previous.self || item.self || item.text || item.replyTo) return [];
    const delta = Date.parse(item.at) - Date.parse(previous.at);
    if (
      delta < 0 ||
      delta > 1000 ||
      !/(?:^|[^\d])(?:\+?1[ ().-]*)?\(?[2-9]\d{2}\)?[ .-]*[2-9]\d{2}[ .-]*\d{4}(?!\d)/.test(previous.text)
    )
      return [];
    return [{ item, previous }];
  });
  if (!candidates.length) return history;
  // Never hide a known message (including an edit to empty), or infer a
  // phone answer from unverified history. Batch all candidates in one read.
  const { rows } = await c.query<{ card: string }>(
    `
    SELECT a.card FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
      AS a(card,source,digest,source_event,card_event)
    JOIN events e ON e.id=a.source_event AND e.chat_id=$1 AND e.body IS NULL
    JOIN message_marks m ON m.chat_id=$1 AND m.message_id=a.source AND m.digest=a.digest
    WHERE NOT EXISTS(SELECT 1 FROM message_marks WHERE chat_id=$1 AND message_id=a.card)
      AND NOT EXISTS(SELECT 1 FROM events WHERE id=a.card_event)`,
    [
      chat,
      candidates.map((x) => x.item.id),
      candidates.map((x) => x.previous.id),
      candidates.map((x) => mac('content', x.previous.text)),
      candidates.map((x) => metaMessageKey(account, peer, x.previous.id)),
      candidates.map((x) => metaMessageKey(account, peer, x.item.id)),
    ],
  );
  const skip = new Set(rows.map((r) => r.card));
  return history.filter((item) => !skip.has(item.id));
}

// Only a signed recent DM establishes webhook proof. In verify mode store
// timestamps and a binding digest only. The existing DM service stays live.
export async function ingestMeta(events: MetaEvent[]): Promise<boolean> {
  const mode = metaMode();
  if (mode === 'off' || !events.length) return false;
  const snapshot = await owner();
  const key = metaBinding(snapshot);
  if (!key || !snapshot.bot_direct_since || snapshot.all_chats || !snapshot.enabled_at) return false;
  const applicable = events.filter(metaApplies);
  if (!applicable.length) return false;
  if (!snapshot.meta_dm_key) {
    if (
      mode === 'verify' &&
      !snapshot.paused &&
      snapshot.active &&
      applicable.some(
        (e) =>
          e.kind === 'new' &&
          Date.parse(e.at) > Date.now() - 300000 &&
          Date.parse(e.at) >= +snapshot.bot_direct_since!,
      )
    )
      await db().query(
        "UPDATE organizer SET meta_probe_key=$1,meta_probe_at=clock_timestamp(),meta_issue=CASE WHEN meta_issue='webhook' THEN NULL ELSE meta_issue END WHERE account_id=$2 AND meta_dm_key IS NULL",
        [key, snapshot.account_id],
      );
    return false;
  }
  if (mode !== 'active' || snapshot.meta_dm_key !== key) return false;
  let queued = false;
  // Transactions per ordered peer avoid locking unrelated conversations and
  // keep a whole message + edit batch ahead of worker delivery.
  const peers = new Map<string, MetaEvent[]>();
  for (const e of applicable) {
    const items = peers.get(e.senderId) ?? [];
    items.push(e);
    peers.set(e.senderId, items);
  }
  for (const [senderId, items] of peers) {
    await transaction(async (c) => {
      const chatId = metaChatId(process.env.META_IG_ACCOUNT_ID!, senderId);
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['meta-ingress:' + chatId]);
      const o = channelOwner(await owner(c, 'share'), chatId);
      if (!o.account_id || !o.meta_dm_since || o.meta_dm_key !== key || !o.bot_direct_since || !o.enabled_at)
        return;
      const start = Math.max(+o.meta_dm_since, +o.bot_direct_since, +o.enabled_at);
      const peer = mac('participant', JSON.stringify([chatId, senderId]));
      let thread = (await c.query<Thread>('SELECT * FROM threads WHERE id=$1', [chatId])).rows[0];
      for (const e of items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
        const at = Date.parse(e.at);
        if (!(at >= start)) continue;
        if (!thread) {
          if (e.kind !== 'new' || o.paused || !o.active || o.interrupted) continue;
          thread = (
            await c.query<Thread>(
              `INSERT INTO threads(id,name,is_group,selected,bot_approved,direct_peer,started_at,synced,sync_after,meta_recipient)
            VALUES ($1,'Direct message',false,true,true,$2,$3,true,NULL,$4) RETURNING *`,
              [chatId, peer, new Date(start), seal(chatId, senderId)],
            )
          ).rows[0];
        }
        if (thread.is_group || !thread.bot_approved || thread.direct_peer !== peer || !thread.meta_recipient)
          return;
        const event = metaPayload(e, o.account_id, chatId);
        if (!(await ingestMessage(c, event, true))) continue;
        if (e.kind === 'new' && !o.paused && o.active && !thread.muted) {
          // A retry cannot refresh eligibility, nor can an edit, a heart or an echo.
          await c.query(
            `INSERT INTO bot_meta_windows(chat_id,inbound_at) VALUES ($1,least($2::timestamptz,clock_timestamp()))
            ON CONFLICT(chat_id) DO UPDATE SET inbound_at=greatest(bot_meta_windows.inbound_at,excluded.inbound_at)`,
            [chatId, e.at],
          );
        }
        queued = true;
      }
    });
  }
  return queued;
}

// Renew an existing, independently verified binding even during a group
// outage. Initial cutover still requires an active primary connection.
function canVerify(o: Owner, key: string) {
  return (o.active && !o.interrupted) || (o.unipile_offline && o.meta_dm_key === key && !!o.meta_dm_since);
}

export async function checkMetaRoute() {
  if (!directMessages() || metaMode() !== 'active') return;
  const o = await owner();
  const key = metaBinding(o);
  if (
    !o.account_id ||
    !key ||
    !canVerify(o, key) ||
    o.paused ||
    o.all_chats ||
    !o.bot_direct_since ||
    (o.meta_dm_key && o.meta_dm_key !== key)
  )
    return;
  const token = credential();
  if (
    o.meta_dm_key &&
    o.meta_credential === token &&
    o.meta_checked_at &&
    Date.now() - +o.meta_checked_at < 3600000 &&
    !(await controlDb().query('SELECT 1 FROM bot_meta_invalid WHERE credential=$1', [token])).rowCount
  )
    return;
  let issue: string | null = null;
  if (
    !o.meta_dm_key &&
    (o.meta_probe_key !== key || !o.meta_probe_at || Date.now() - +o.meta_probe_at >= metaWindowMs)
  )
    issue = 'webhook';
  if (!issue) {
    try {
      const client = graph(o);
      const id = await client.identity();
      if (id.id !== process.env.META_IG_ACCOUNT_ID || id.username.toLowerCase() !== 'hugothedog.co')
        issue = 'identity';
      else {
        const fields = await client.subscriptions();
        if (!metaFields.every((f) => fields.includes(f))) issue = 'subscriptions';
      }
    } catch (error) {
      await recordGraphFailure(o, error);
      issue = error instanceof MetaError ? error.kind : 'unavailable';
    }
  }
  if (issue) {
    await db().query(
      'UPDATE organizer SET meta_issue=$1,meta_checked_at=NULL WHERE account_id=$2 AND (meta_dm_key IS NULL OR meta_dm_key=$3)',
      [issue, o.account_id, key],
    );
    return;
  }
  return transaction(async (c) => {
    const fresh = await owner(c, true);
    if (
      fresh.account_id !== o.account_id ||
      !canVerify(fresh, key) ||
      fresh.paused ||
      metaBinding(fresh) !== key ||
      fresh.meta_probe_key !== key ||
      (fresh.meta_dm_key && fresh.meta_dm_key !== key)
    )
      return;
    if (!fresh.meta_dm_key) {
      // Provider IDs differ. Never guess a match from a display name,
      // lose a stop or strand a pre-existing private reminder.
      const busy = await c.query(`SELECT 1 FROM threads t WHERE NOT t.is_group AND t.bot_approved AND
        (t.stopped OR t.muted OR EXISTS(SELECT 1 FROM events e WHERE e.chat_id=t.id AND e.body IS NOT NULL)
        OR EXISTS(SELECT 1 FROM deliveries d WHERE d.chat_id=t.id AND d.status IN ('pending','sending'))
        OR EXISTS(SELECT 1 FROM bot_actions a WHERE a.chat_id=t.id AND a.state IN ('draft','ready','quoted','pending','submitting','unknown')))
        UNION ALL SELECT 1 FROM bot_direct_probes LIMIT 1`);
      if (busy.rowCount) {
        await c.query("UPDATE organizer SET meta_issue='existing_chats'");
        return;
      }
    }
    await c.query('DELETE FROM bot_meta_invalid WHERE credential=$1', [token]);
    await c.query(
      `UPDATE organizer SET meta_dm_key=$1,meta_dm_since=coalesce(meta_dm_since,clock_timestamp()),meta_credential=$2,
      meta_issue=NULL,meta_checked_at=clock_timestamp()`,
      [key, token],
    );
  });
}

export async function metaRecipient(
  c: PoolClient,
  o: Owner,
  t: Pick<Thread, 'id' | 'is_group' | 'direct_peer' | 'started_at' | 'meta_recipient'>,
) {
  if (!metaReady(o) || !t.meta_recipient || t.is_group) throw new MetaError('configuration');
  const id = open<string>(t.id, t.meta_recipient);
  if (
    metaChatId(process.env.META_IG_ACCOUNT_ID!, id) !== t.id ||
    t.direct_peer !== mac('participant', JSON.stringify([t.id, id]))
  )
    throw new MetaError('invalid');
  const {
    rows: [window],
  } = await c.query<{ inbound_at: Date }>(
    `SELECT inbound_at FROM bot_meta_windows WHERE chat_id=$1 AND NOT EXISTS
    (SELECT 1 FROM bot_meta_invalid WHERE credential=$2)`,
    [t.id, credential()],
  );
  if (!window || +window.inbound_at < +t.started_at || Date.now() - +window.inbound_at >= metaWindowMs)
    throw new MetaError('window');
  return { id, last: window.inbound_at };
}
