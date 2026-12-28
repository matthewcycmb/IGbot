import { isMetaChat } from './meta-config';
import { ProviderError, type Chat } from '../provider';
import { mac, scope } from './config';
import { allowed, db, owner, transaction, type Thread } from './db';
import { activeStart, lockRoute, route, webhookKey } from './inbox';
import { historyRetryAt, historyUsage } from './instagram';
import type { Client } from './process';
import { pendingFor, reconcile } from './reconcile';

type Reader = Pick<Client, 'messages' | 'chats'>;
type Hint = Pick<Chat, 'id' | 'group' | 'lastMessageAt'>;
const freshness = 35_000;

// Use separate keyed deadlines from the normal message-history rate limit.
// Claims are shared across Vercel instances and expire if a worker stops.
async function claim(key: string, seconds: number) {
  const result = await db().query(
    `INSERT INTO bot_history_limits(account_key,retry_at)
     VALUES ($1,clock_timestamp()+$2*interval '1 second')
     ON CONFLICT(account_key) DO UPDATE SET retry_at=excluded.retry_at
     WHERE bot_history_limits.retry_at<=clock_timestamp()`,
    [key, seconds],
  );
  return result.rowCount === 1;
}

async function available(accountId: string) {
  const org = await owner();
  if (
    org.account_id !== accountId ||
    !org.active ||
    org.interrupted ||
    org.paused ||
    org.all_chats ||
    !org.enabled_at
  )
    return false;
  const quota = await historyUsage(accountId);
  return (
    !!quota && quota.remaining >= Math.max(100, quota.allowance * 0.85) && !(await historyRetryAt(accountId))
  );
}

// The directory and signed chat.update signal are hints only. Neither can
// enroll a new thread, change its peer, or supply the actual message text.
export async function checkChatUpdate(api: Reader, accountId: string, hint: Hint) {
  if (
    isMetaChat(hint.id) ||
    (!hint.group && (await owner()).meta_dm_key) ||
    scope() !== 'bot' ||
    !hint.lastMessageAt
  )
    return false;
  const stamp = Date.parse(hint.lastMessageAt);
  if (!Number.isFinite(stamp) || stamp < Date.now() - freshness || stamp > Date.now() + 5000) return false;
  // A signed chat update can use the same alternate ID as a message webhook.
  // Use only an existing unambiguous route, never a name or directory preview.
  const key = webhookKey(accountId, hint.id);
  const bound = await transaction((c) => route(c, hint.id, key));
  if (!bound || bound.is_group !== hint.group || !bound.bot_approved) return false;
  const chatId = bound.id;
  const timestampKey = JSON.stringify([accountId, chatId, stamp]);
  const echoKey = mac('inbox-echo', timestampKey);
  const eligible = async (c: Parameters<typeof owner>[0] = db(), lock = false) => {
    const org = await owner(c, lock);
    if (org.account_id !== accountId || org.interrupted || !org.enabled_at) return;
    const t = (
      await c.query<Thread>(
        `SELECT * FROM threads WHERE id=$1 AND is_group=$2 AND bot_approved
      AND NOT EXISTS (${pendingFor('$1')})
      AND NOT EXISTS (SELECT 1 FROM events WHERE chat_id=$1 AND occurred_at>=$3)
      AND NOT EXISTS (SELECT 1 FROM bot_history_limits WHERE account_key=$4 AND retry_at>now())
      AND NOT EXISTS (SELECT 1 FROM deliveries WHERE chat_id=$1 AND status IN ('pending','sending') AND kind='reply')` +
          (lock ? ' FOR UPDATE' : ''),
        [chatId, hint.group, new Date(stamp), echoKey],
      )
    ).rows[0];
    if (!t || !allowed(org, t)) return;
    const since = Math.max(+activeStart(org, t), Date.now() - freshness);
    if (stamp >= since) return { t, since, self: org.self_id };
  };
  const before = await eligible();
  if (!before || !(await available(accountId))) return false;
  // Coalesce identical hints from the directory and webhook. A recent echo
  // must not suppress the next incoming message in this chat.
  if (!(await claim(mac('inbox-hint', timestampKey), 4))) return false;
  // No planner locks held while waiting for Instagram. Recheck approval and
  // pending work after the read, including an opt-out or concurrent webhook.
  const messages = await api.messages(accountId, chatId, new Date(before.since - 1));
  const incoming = messages.filter(
    (m) =>
      m.chatId === chatId &&
      !m.self &&
      m.senderId !== before.self &&
      m.profileId !== before.self &&
      Date.parse(m.at) >= before.since &&
      Date.parse(m.at) <= Date.now() + 5000 &&
      (hint.group || mac('participant', JSON.stringify([chatId, m.senderId])) === before.t.direct_peer),
  );
  if (!incoming.some((m) => Date.parse(m.at) >= stamp)) {
    // Instagram may give a sent DM a different timestamp from our local send.
    // A confirmed self echo needs no further reads for that exact timestamp.
    if (messages.some((m) => m.chatId === chatId && m.self && Date.parse(m.at) === stamp))
      await claim(echoKey, 40);
    return false;
  }
  return transaction(async (c) => {
    const after = await eligible(c, true);
    if (
      !after ||
      after.self !== before.self ||
      after.t.direct_peer !== before.t.direct_peer ||
      +after.t.started_at !== +before.t.started_at
    )
      return false;
    await lockRoute(c, key);
    if ((await route(c, hint.id, key))?.id !== chatId) return false;
    const fresh = incoming.filter((m) => Date.parse(m.at) >= after.since);
    if (!fresh.length) return false;
    await reconcile(c, accountId, after.t, fresh);
    return true;
  });
}

const scanCooldown = 2.5;

// Avoid holding a worker open after a rate limit or exhausting the budget.
// A short scan claim only suppresses this tick of an overlapping watch.
export async function directoryAvailable(accountId: string) {
  if (scope() !== 'bot') return false;
  const quota = await historyUsage(accountId, true);
  if (quota && quota.remaining <= Math.max(100, quota.allowance * 0.6)) return false;
  const { rowCount } = await db().query(
    `SELECT 1 FROM bot_history_limits WHERE account_key=$1
      AND retry_at>clock_timestamp()+$2*interval '1 second'`,
    [mac('inbox-scan', accountId), scanCooldown],
  );
  return rowCount === 0;
}

// One page per account, independently budgeted from per-chat history.
// No traversal of the whole inbox and no provider request for stale entries.
export async function scanInbox(api: Reader, accountId: string) {
  if (scope() !== 'bot' || !(await available(accountId)) || !(await directoryAvailable(accountId)))
    return false;
  const key = mac('inbox-scan', accountId);
  if ((await owner()).meta_dm_key || !(await claim(key, scanCooldown))) return false;
  let list;
  try {
    list = await api.chats(accountId);
    // If the provider stops reporting the independent chat-list allowance,
    // leave ordinary webhooks and targeted checks running, but cool down scans.
    if (!(await historyUsage(accountId, true)))
      await db().query(
        "UPDATE bot_history_limits SET retry_at=clock_timestamp()+interval '1 hour' WHERE account_key=$1",
        [key],
      );
  } catch (error) {
    const seconds = error instanceof ProviderError && error.status === 429 ? (error.retryAfter ?? 3600) : 60;
    await db().query(
      `UPDATE bot_history_limits SET retry_at=greatest(retry_at,clock_timestamp()+$2*interval '1 second') WHERE account_key=$1`,
      [key, seconds],
    );
    return false;
  }
  // Give private messages priority when several chats are active.
  const recent = list.items.filter(
    (t) => t.lastMessageAt && Date.parse(t.lastMessageAt) >= Date.now() - freshness,
  );
  recent.sort((a, b) => Number(a.group) - Number(b.group));
  for (const hint of recent) {
    if (await checkChatUpdate(api, accountId, hint)) return true;
  }
  return false;
}

// An approved conversation can go silent mid-burst while several webhook
// notifications are being held upstream. A short, account-wide watch catches
// the first DM in another approved thread too. No forever polling loop.
// Cover a DM 67s after activity even when that activity comes at the very
// end of a 26s lease. Use the same budget, lease and cooldown for all hints.
export const scanDelays = Array.from({ length: 33 }, (_, i) => 2000 + 3000 * i);

async function claimWatch(accountId: string) {
  if ((await owner()).meta_dm_key || !(await available(accountId)) || !(await directoryAvailable(accountId)))
    return false;
  return claim(mac('inbox-watch', accountId), 26);
}

export async function startWatch(accountId: string, eventId: string) {
  if (scope() !== 'bot') return false;
  const { rowCount } = await db().query(
    `SELECT 1 FROM events e JOIN threads t ON t.id=e.chat_id
     WHERE e.id=$1 AND e.account_id=$2 AND e.received_at>clock_timestamp()-interval '10 seconds'
     AND t.bot_approved AND t.selected AND NOT t.muted AND NOT t.stopped`,
    [eventId, accountId],
  );
  return !!rowCount && claimWatch(accountId);
}

// Opening a previously idle conversation can precede its first reply. Only
// a read of a known sent message can start the same bounded account watch.
// Keep no reader identity. A read never enqueues a message by itself.
export async function startReadWatch(accountId: string, chatId: string, messageId: string, at: string) {
  const age = Date.now() - Date.parse(at);
  if (scope() !== 'bot' || !Number.isFinite(age) || age < -5000 || age >= 15000) return false;
  const valid = await transaction(async (c) => {
    const org = await owner(c);
    if (org.account_id !== accountId || !org.enabled_at || org.interrupted) return false;
    const t = await route(c, chatId, webhookKey(accountId, chatId));
    if (!t || !t.bot_approved || !allowed(org, t)) return false;
    const { rowCount } = await c.query(
      `SELECT 1 FROM deliveries WHERE chat_id=$1 AND provider_id=$2
        AND status='sent' AND attempted_at>=$3 LIMIT 1`,
      [t.id, messageId, activeStart(org, t)],
    );
    return !!rowCount;
  });
  return valid && claimWatch(accountId);
}
