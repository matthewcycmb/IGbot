import type { PoolClient } from 'pg';
import type { Message } from '../planner';
import { reserveBudget, type Thread } from './db';
import { directMessages, mac, scope } from './config';
import { queueBrowserReview } from './bot-actions';
import { computerRequest } from './computer-request';
import { AmbiguousDestination, browseSite, siteReply } from './computer-web';

// Use a short independent admission transaction, including across chat workers.
// Count failed and declined jobs too. Keep only hour-lived keyed digests.
export async function admitBrowser(c: PoolClient, thread: Thread, actor: string) {
  const keys = [mac('web-actor', actor), mac('web-thread', thread.id)];
  const result = await c.query(
    `INSERT INTO bot_web_budget(actor_key,chat_key)
     SELECT $1::text,$2::text FROM bot_web_budget WHERE at>clock_timestamp()-interval '1 hour'
     HAVING count(*)<20 AND count(*) FILTER (WHERE actor_key=$1)<3
       AND count(*) FILTER (WHERE chat_key=$2)<8`,
    keys,
  );
  return result.rowCount === 1;
}

export async function computerReply(
  c: PoolClient,
  thread: Thread,
  latest: Message,
  text: string,
  actorKey?: string,
  run = browseSite,
): Promise<string | undefined> {
  if (
    scope() !== 'bot' ||
    !thread.bot_approved ||
    !thread.selected ||
    thread.muted ||
    thread.stopped ||
    latest.senderId === 'owner' ||
    (!thread.is_group && (!directMessages() || thread.direct_peer !== latest.senderId))
  )
    return;
  const task = computerRequest(text);
  if (!task || typeof task === 'string') return task;
  if (
    process.env.HUGO_WEB_ENABLED !== '1' ||
    !actorKey ||
    (run === browseSite && (!process.env.OPENAI_API_KEY || process.env.NODE_TEST_CONTEXT))
  )
    return 'My browser isn’t connected right now. I haven’t opened anything.';
  if (task.needsApproval && !thread.is_group)
    return 'I can only visit supported public sites in DMs. Try “Find the Kitsilano menu on nuba.ca.”';
  if (!(await reserveBudget('browser', (client) => admitBrowser(client, thread, actorKey))))
    return 'I’ve hit my browser limit for now. Try again in an hour.';
  if (task.needsApproval) return queueBrowserReview(c, thread, latest, task);
  try {
    // A group can request computer use, never enable desktop privileges.
    const native =
      thread.is_group &&
      task.desktop &&
      process.env.HUGO_CLOUD !== '1' &&
      process.env.HUGO_ISOLATED_DESKTOP === '1';
    return siteReply(await run(task, { native }));
  } catch (error) {
    if (error instanceof AmbiguousDestination)
      return 'I found more than one matching page. Which location or option did you mean?';
    return siteReply();
  }
}
