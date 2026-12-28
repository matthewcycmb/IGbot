import type { PoolClient } from 'pg';
import { ProviderError, type Chat, type Unipile } from '../provider';
import { directMessages, mac } from './config';
import { allowed, type Owner, type Thread } from './db';
import { lockRoute, messageProof, route, webhookKey } from './inbox';
import { reconcile } from './reconcile';

type Probe = {
  event_id: string;
  account_id: string;
  chat_id: string;
  message_id: string;
  proof: string;
  occurred_at: Date;
  attempts: number;
};
type Directory = Pick<Unipile, 'chat' | 'chats' | 'messages'>;

// The DM identifier may differ between Instagram webhooks and the inbox.
// Metadata can locate one candidate. Only a matching live message in a
// writable, non-disappearing 1:1 chat can switch on replies.
async function lookup(api: Directory, probe: Probe): Promise<Chat | undefined> {
  try {
    return await api.chat(probe.account_id, probe.chat_id, 'webhook');
  } catch (error) {
    if (!(error instanceof ProviderError) || (error.status !== 404 && error.status !== 400)) throw error;
  }
  const { items } = await api.chats(probe.account_id);
  const matching = items.filter((chat) =>
    chat.lastMessageId
      ? chat.lastMessageId === probe.message_id
      : chat.lastMessageAt && Date.parse(chat.lastMessageAt) === +probe.occurred_at,
  );
  if (matching.length === 1) return matching[0];
}

export async function discoverDirect(c: PoolClient, org: Owner, api: Directory): Promise<boolean> {
  if (
    org.meta_dm_key ||
    !directMessages() ||
    !org.active ||
    org.interrupted ||
    org.paused ||
    !org.enabled_at ||
    !org.bot_direct_since ||
    !org.account_id ||
    org.all_chats
  )
    return false;
  const job = (
    await c.query<Probe>(`SELECT * FROM bot_direct_probes p WHERE run_at<=now()
    AND NOT EXISTS (SELECT 1 FROM bot_direct_probes older WHERE older.chat_id=p.chat_id
      AND older.run_at<=now() AND (older.occurred_at,older.event_id)<(p.occurred_at,p.event_id))
    ORDER BY occurred_at,event_id LIMIT 1 FOR UPDATE SKIP LOCKED`)
  ).rows[0];
  if (!job) return false;
  const done = async (ids = [job.event_id]) => {
    await c.query('DELETE FROM bot_direct_probes WHERE event_id=ANY($1::text[])', [ids]);
    return true;
  };
  const start = Math.max(+org.enabled_at, +org.bot_direct_since, Date.now() - 300000);
  if (org.account_id !== job.account_id || +job.occurred_at < start || +job.occurred_at > Date.now() + 5000)
    return done();
  const later = async (err?: unknown) => {
    if (job.attempts >= 2) return done();
    const delay = err instanceof ProviderError && err.status === 429 ? (err.retryAfter ?? 3600) : 3;
    await c.query(
      `UPDATE bot_direct_probes SET attempts=attempts+1,run_at=now()+$2*interval '1 second'
      WHERE event_id=$1`,
      [job.event_id, delay],
    );
    return true;
  };
  let chat: Chat | undefined;
  try {
    chat = await lookup(api, job);
  } catch (error) {
    return later(error);
  }
  if (!chat) return later();
  if (chat.group) return done();
  const key = webhookKey(job.account_id, job.chat_id);
  const known = await route(c, chat.id, webhookKey(job.account_id, chat.id));
  if (
    known === null ||
    (known &&
      (known.id !== chat.id ||
        known.is_group ||
        !allowed(org, known) ||
        +known.started_at > +job.occurred_at))
  )
    return done();
  let messages;
  try {
    messages = await api.messages(job.account_id, chat.id, new Date(+job.occurred_at - 1));
  } catch (error) {
    return later(error);
  }
  const incoming = messages.filter(
    (m) => !m.self && m.senderId !== org.self_id && m.profileId !== org.self_id && m.chatId === chat.id,
  );
  const match = (probe: Probe) => {
    const found = incoming.filter((m) => m.id === probe.message_id);
    if (found.length !== 1) return;
    const [m] = found;
    if (Date.parse(m.at) === +probe.occurred_at && messageProof(m) === probe.proof) return m;
  };
  const source = match(job);
  if (!source) return later();
  const peer = mac('participant', JSON.stringify([chat.id, source.senderId]));
  if (known && known.direct_peer !== peer) return done();
  await lockRoute(c, key);
  const routed = await route(c, job.chat_id, key);
  if (routed === null || (routed && routed.id !== chat.id)) return done();
  const alias = chat.id !== job.chat_id;
  if (
    alias &&
    !routed &&
    (await c.query('SELECT 1 FROM chat_routes WHERE verified AND chat_id=$1', [chat.id])).rowCount
  )
    return done();
  // Keep DM names off the operator dashboard and start exactly at the
  // verified inbound message. Do not import old private conversations.
  const thread =
    known ??
    (
      await c.query<Thread>(
        `INSERT INTO threads
    (id,name,is_group,selected,bot_approved,direct_peer,started_at,synced,sync_after)
    VALUES ($1,'Direct message',false,true,true,$2,$3,true,NULL) RETURNING *`,
        [chat.id, peer, job.occurred_at],
      )
    ).rows[0];
  await c.query('DELETE FROM chat_routes WHERE NOT verified AND webhook_key=$1', [key]);
  if (alias && !routed)
    await c.query('INSERT INTO chat_routes(chat_id,webhook_key,verified,run_at) VALUES ($1,$2,true,NULL)', [
      chat.id,
      key,
    ]);
  // Several webhooks can precede the first route binding. Reuse only this
  // bounded snapshot, with an independent proof for each due sibling. Keep
  // missing, ambiguous or deferred probes for their own verification.
  const batch = new Map([[source.id, source]]);
  const ids = [job.event_id];
  if (incoming.length > 1) {
    const siblings = await c.query<Probe>(
      `SELECT * FROM bot_direct_probes
       WHERE account_id=$1 AND chat_id=$2 AND run_at<=now() AND event_id<>$3
       AND occurred_at BETWEEN $4 AND $5 AND message_id=ANY($6::text[])
       ORDER BY occurred_at,event_id LIMIT 20 FOR UPDATE SKIP LOCKED`,
      [
        job.account_id,
        job.chat_id,
        job.event_id,
        job.occurred_at,
        new Date(Date.now() + 5000),
        incoming.map((m) => m.id),
      ],
    );
    for (const probe of siblings.rows) {
      const m = match(probe);
      if (!m || m.senderId !== source.senderId) continue;
      batch.set(m.id, m);
      ids.push(probe.event_id);
    }
  }
  await reconcile(c, job.account_id, thread, [...batch.values()]);
  return done(ids);
}
