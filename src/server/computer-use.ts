import type { PoolClient } from 'pg';
import type { Message } from '../planner';
import { reserveBudget, type Thread } from './db';
import { directMessages, mac, scope } from './config';
import { queueBrowserReview } from './bot-actions';
import { computerRequest } from './computer-request';
import { AmbiguousDestination, browseSite, siteReply } from './computer-web';

// Reserve before browser I/O so a failed chat transaction cannot refund work.
// Only the short check and insert share the operator's spend lock. One job per
// venue, including failures, up to the available actor, chat and account quota.
export async function reserveBrowserJobs(thread: Pick<Thread, 'id'>, actor: string, requested: number) {
  const limit = process.env.HUGO_WEB_HOURLY_LIMIT ?? '20';
  if (!/^[1-9]\d{0,4}$/.test(limit) || Number(limit) > 10_000) return 0;
  if (!actor || !thread.id || !Number.isInteger(requested) || requested < 1 || requested > 2) return 0;
  const keys = [mac('web-actor', actor), mac('web-thread', thread.id)];
  return reserveBudget('browser', async (c) => {
    const result = await c.query(
      `WITH recent AS (
         SELECT actor_key,chat_key FROM bot_web_budget
         WHERE at>statement_timestamp()-interval '1 hour' LIMIT $3::int
       ), capacity AS (
         SELECT least($4::int, $3::int-count(*),
            3-count(*) FILTER (WHERE actor_key=$1),
            8-count(*) FILTER (WHERE chat_key=$2)) AS available
         FROM recent
       )
       INSERT INTO bot_web_budget(actor_key,chat_key)
       SELECT $1::text,$2::text FROM capacity CROSS JOIN LATERAL generate_series(1,available)`,
      [...keys, Number(limit), requested],
    );
    return result.rowCount ?? 0;
  });
}

export async function admitBrowser(thread: Thread, actor: string) {
  return (await reserveBrowserJobs(thread, actor, 1)) === 1;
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
  if (!(await admitBrowser(thread, actorKey)))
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
