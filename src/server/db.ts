import { Pool, type PoolClient } from 'pg';
import type { Plan } from '../planner';
import { isMetaChat } from './meta-config';
import { directMessages, mac, scope } from './config';

const globalDb = globalThis as typeof globalThis & { igbotPool?: Pool; igbotControl?: Pool };
function createPool(max: number) {
  if (!process.env.DATABASE_URL) throw Error('Missing DATABASE_URL');
  const cloud = process.env.HUGO_CLOUD === '1';
  if (
    cloud &&
    (scope() !== 'bot' || !process.env.HUGO_DATABASE_CA || new URL(process.env.DATABASE_URL).search)
  )
    throw Error('Expected a dedicated bot database with a verified TLS connection');
  return new Pool({
    connectionString: process.env.DATABASE_URL,
    max,
    ...(max === 3 && { allowExitOnIdle: true, idleTimeoutMillis: 5000 }),
    connectionTimeoutMillis: 4000,
    ...(cloud && {
      ssl: {
        ca: Buffer.from(process.env.HUGO_DATABASE_CA!, 'base64').toString('utf8'),
        rejectUnauthorized: true,
      },
      idleTimeoutMillis: 5000,
      allowExitOnIdle: true,
    }),
  });
}
export function db() {
  return (globalDb.igbotPool ??= createPool(6));
}
// Independent commits must remain possible even when all workers hold a client.
export function controlDb() {
  return (globalDb.igbotControl ??= createPool(3));
}
export async function reserveBudget<T>(kind: 'turn' | 'browser', run: (c: PoolClient) => Promise<T>) {
  return transaction(async (c) => {
    // Browser jobs share a fixed pool. Message turns lock only the affected
    // actor and chat in admitRequest, leaving other conversations independent.
    if (kind === 'browser') await c.query('SELECT pg_advisory_xact_lock(723340, 2)');
    return run(c);
  }, controlDb());
}

export type Owner = {
  account_id: string | null;
  account_name: string | null;
  bot_handle?: string | null;
  bot_direct_since?: Date | null;
  meta_dm_key?: string | null;
  meta_dm_since?: Date | null;
  meta_probe_key?: string | null;
  meta_probe_at?: Date | null;
  meta_checked_at?: Date | null;
  meta_credential?: string | null;
  meta_issue?: string | null;
  self_id: string | null;
  active: boolean;
  interrupted: boolean;
  unipile_offline?: boolean;
  recovery_after: Date | null;
  paused: boolean;
  enforced?: boolean;
  organizer_name: string;
  prompt_style: number;
  timezone: string;
  all_chats: boolean;
  enabled_at: Date | null;
  calendar_key: string | null;
  worker_at: Date | null;
};
export type Thread = {
  id: string;
  name: string;
  is_group: boolean;
  selected: boolean;
  bot_approved?: boolean;
  setup_offered?: boolean;
  support_paused?: boolean;
  direct_peer?: string | null;
  meta_recipient?: Buffer | null;
  muted: boolean;
  stopped: boolean;
  started_at: Date;
  plans: Plan[];
  history: Buffer | null;
  history_until: Date | null;
  synced: boolean;
  sync_attempts: number;
};
export type Delivery = {
  chat_id: string;
  plan_id: string;
  revision: number;
  kind:
    | 'confirm'
    | 'remind'
    | 'locked'
    | 'rechecked'
    | 'followup'
    | 'second'
    | 'reply'
    | 'nudge'
    | 'welcome'
    | 'chat_reminder';
  reply_body?: Buffer | null;
  due_at: Date;
  defer_until: Date | null;
  status: 'pending' | 'sending' | 'sent' | 'unavailable' | 'cancelled';
  digest: string | null;
  provider_id: string | null;
};
export function allowed(o: Owner, t: Thread) {
  const mode = scope();
  return (
    !!o.account_id &&
    o.active &&
    !o.paused &&
    !t.muted &&
    mode !== 'off' &&
    (mode === 'bot'
      ? !!t.bot_approved &&
        !o.all_chats &&
        !t.stopped &&
        (t.is_group
          ? !isMetaChat(t.id)
          : directMessages() &&
            !!o.bot_direct_since &&
            !!t.direct_peer &&
            (o.meta_dm_key ? isMetaChat(t.id) && !!t.meta_recipient : !isMetaChat(t.id)))
      : !t.bot_approved && (!t.is_group || mode === 'groups' || mode === 'inbox')) &&
    (t.selected || (mode === 'inbox' && o.all_chats))
  );
}

export async function transaction<T>(fn: (c: PoolClient) => Promise<T>, pool: Pool = db()) {
  const c = await pool.connect();
  const control = pool === globalDb.igbotControl;
  let broken = false;
  const disconnected = () => {
    broken = true;
  };
  c.on('error', disconnected);
  try {
    // Control transactions only perform short SQL checks. A terminated
    // invocation must not strand an account-wide advisory lock in the pooler.
    // SET LOCAL leaves the next transaction and longer form operations alone.
    await c.query(control ? "BEGIN; SET LOCAL idle_in_transaction_session_timeout = '2s'" : 'BEGIN');
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    if (!broken) await c.query('ROLLBACK').catch(disconnected);
    throw error;
  } finally {
    c.off('error', disconnected);
    c.release(broken);
  }
}
export async function owner(c: PoolClient | Pool = db(), lock: boolean | 'share' = false) {
  const extra = scope() === 'bot' ? ', EXISTS(SELECT 1 FROM bot_enforcement) AS enforced' : '';
  const o = (
    await c.query<Owner>(
      'SELECT o.*' +
        extra +
        ' FROM organizer o' +
        (lock === 'share' ? ' FOR SHARE OF o' : lock ? ' FOR UPDATE OF o' : ''),
    )
  ).rows[0];
  if (o?.enforced) o.paused = true;
  return o;
}
export function workerOwner(c: PoolClient) {
  return owner(c, scope() === 'bot' ? 'share' : true);
}

// Private replies start at explicit server activation, even if no group
// has been selected. Disabling clears context but retains explicit stops.
export async function configureDirectMessages(c: PoolClient) {
  if (scope() !== 'bot') return;
  if (directMessages()) {
    await c.query(`UPDATE organizer SET enabled_at=coalesce(enabled_at,clock_timestamp()),
      bot_direct_since=coalesce(bot_direct_since,clock_timestamp())
      WHERE account_id IS NOT NULL AND NOT all_chats`);
  } else {
    await c.query(`UPDATE organizer SET bot_direct_since=NULL;
      DELETE FROM bot_direct_probes;
      UPDATE events SET body=NULL WHERE chat_id IN (SELECT id FROM threads WHERE bot_approved AND NOT is_group);
      DELETE FROM threads WHERE bot_approved AND NOT is_group AND NOT stopped`);
  }
}
export async function clearData(c: PoolClient) {
  if (scope() === 'bot')
    await c.query(
      'DELETE FROM bot_enforcement; DELETE FROM bot_meta_grants; DELETE FROM bot_customer_profiles',
    );
  await c.query(
    'DELETE FROM auth_attempt; DELETE FROM events; DELETE FROM threads; DELETE FROM sync_cursor; DELETE FROM organizer; INSERT INTO organizer(singleton) VALUES(true)',
  );
}
// A hold may arrive after a verified stop has been queued but before
// processing. Commit those opt-outs before discarding stale work.
export async function retainStops(c: PoolClient) {
  if (scope() !== 'bot') return;
  const stops = await c.query<{ chat_id: string }>(`SELECT DISTINCT e.chat_id FROM events e
    JOIN threads t ON t.id=e.chat_id JOIN organizer o ON o.account_id=e.account_id
    WHERE e.stop_candidate=e.chat_id AND e.body IS NOT NULL AND t.bot_approved`);
  for (const { chat_id } of stops.rows) await mute(c, chat_id, true);
}
export async function forgetWaitlistBrowser(c: PoolClient, chat: string) {
  if (isMetaChat(chat))
    await c.query('DELETE FROM bot_live_handoffs WHERE token_key=$1', [mac('waitlist-device', chat)]);
}
export async function mute(c: PoolClient, id: string, stopped = false) {
  if (scope() === 'bot') {
    await c.query(
      "UPDATE bot_concierge_calls SET state='cancelled',payload=NULL WHERE chat_id=$1 AND payload IS NOT NULL",
      [id],
    );
    await forgetWaitlistBrowser(c, id);
    await c.query('DELETE FROM bot_setup_sessions WHERE chat_id=$1', [id]);
    await c.query('DELETE FROM chat_tasks WHERE chat_id=$1', [id]);
  }
  if (scope() === 'bot')
    await c.query("DELETE FROM bot_actions WHERE chat_id=$1 AND state IN ('draft','ready','quoted')", [id]);
  await c.query(
    "UPDATE threads SET muted=true, stopped=stopped OR $2, history=NULL, history_until=NULL, plans='[]' WHERE id=$1",
    [id, stopped],
  );
  await c.query('DELETE FROM chat_routes WHERE chat_id=$1 AND NOT verified', [id]);
  await c.query('UPDATE events SET body=NULL WHERE chat_id=$1', [id]);
  await c.query(
    "UPDATE deliveries SET status='cancelled', reply_body=NULL WHERE chat_id=$1 AND status IN ('pending','sending')",
    [id],
  );
}
