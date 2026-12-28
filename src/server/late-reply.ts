import { isMetaChat } from './meta-config';
import { allowed, db, owner, transaction, type Thread } from './db';
import { scope } from './config';
import { history, type Client } from './process';
import { historyRetryAt, historyUsage } from './instagram';
import { pendingFor, reconcile } from './reconcile';

export type FollowUpTarget = {
  accountId: string;
  chatId: string;
  since: number;
  promptId: string;
  previewUrl?: string;
};
// A delayed webhook can trail the message in the inbox by tens of seconds.
// Only check a chat while our question is still the last message and keep
// the great majority of the provider's quota for ordinary delivery checks.
export const followUpDelays = [3000, 7000, 14000, 23000] as const;

export async function checkFollowUp(api: Pick<Client, 'messages'>, target: FollowUpTarget) {
  const { accountId, chatId, since, promptId } = target;
  if (isMetaChat(chatId) || scope() !== 'bot' || Date.now() - since > 35000 || since > Date.now() + 5000)
    return 'done';
  const valid = async (c: Parameters<typeof owner>[0] = db(), lock = false) => {
    const org = await owner(c, lock);
    if (org.account_id !== accountId || org.interrupted || !org.active || org.paused) return;
    const t = (
      await c.query<Thread>(
        `SELECT * FROM threads WHERE id=$1 AND started_at<=$2 AND NOT EXISTS (${pendingFor('$1')}) AND NOT EXISTS (SELECT 1 FROM deliveries WHERE chat_id=$1 AND kind='reply' AND status IN ('pending','sending'))` +
          (lock ? ' FOR UPDATE' : ''),
        [chatId, new Date(since)],
      )
    ).rows[0];
    if (!t || !allowed(org, t) || !t.bot_approved) return;
    const latest = history(t).at(-1);
    if (latest?.senderId === 'owner' && latest.id === promptId) return t;
  };
  const quota = await historyUsage(accountId);
  if (
    !quota ||
    quota.remaining < Math.max(100, quota.allowance * 0.85) ||
    (await historyRetryAt(accountId)) ||
    !(await valid())
  )
    return 'done';
  const recent = await api.messages(accountId, chatId, new Date(since - 1));
  const incoming = recent.filter(
    (m) =>
      !m.self && m.chatId === chatId && Date.parse(m.at) >= since && Date.parse(m.at) <= Date.now() + 5000,
  );
  if (!incoming.length) return 'waiting';
  // A webhook or opt-out may have landed during the HTTP call. Check
  // again under the normal worker locks before admitting any messages.
  return transaction(async (c) => {
    const t = await valid(c, true);
    if (!t) return 'done' as const;
    await reconcile(c, accountId, t, incoming);
    return 'received' as const;
  });
}
