import type { PoolClient } from 'pg';
import type { Message } from '../planner';
import { controlDb, reserveBudget, type Thread } from './db';
import { directMessages, mac, scope } from './config';
import { queueBrowserReview } from './bot-actions';
import { computerRequest } from './computer-request';
import { AmbiguousDestination, browseSite, siteReply } from './computer-web';

const perPerson = 5;
const perChat = 10;
function operatorLimit() {
  const value = process.env.HUGO_WEB_HOURLY_LIMIT ?? '20';
  return /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 10_000 ? Number(value) : 0;
}

// Reserve before browser I/O so a failed chat transaction cannot refund work.
// Only the short check and insert share the operator's spend lock. One job per
// venue, including failures, up to the available actor, chat and account quota.
export async function reserveBrowserJobs(thread: Pick<Thread, 'id'>, actor: string, requested: number) {
  const limit = operatorLimit();
  if (!limit) return 0;
  if (!actor || !thread.id || !Number.isInteger(requested) || requested < 1 || requested > 2) return 0;
  const keys = [mac('web-actor', actor), mac('web-thread', thread.id)];
  return reserveBudget('browser', async (c) => {
    const result = await c.query(
      `WITH recent AS (
         SELECT actor_key,chat_key FROM bot_web_budget
         WHERE at>statement_timestamp()-interval '1 hour' LIMIT $3::int
       ), capacity AS (
         SELECT least($4::int, $3::int-count(*),
            $5::int-count(*) FILTER (WHERE actor_key=$1),
            $6::int-count(*) FILTER (WHERE chat_key=$2)) AS available
         FROM recent
       )
       INSERT INTO bot_web_budget(actor_key,chat_key)
       SELECT $1::text,$2::text FROM capacity CROSS JOIN LATERAL generate_series(1,available)`,
      [...keys, limit, requested, perPerson, perChat],
    );
    return result.rowCount ?? 0;
  });
}

export async function admitBrowser(thread: Thread, actor: string) {
  return (await reserveBrowserJobs(thread, actor, 1)) === 1;
}

// Only denied jobs need an estimate. No extra query on a successful request,
// and no operator lock while looking up the next available slot. The Nth
// newest job must expire in each full window, even if a cap was just reduced.
export async function browserLimitReply(
  thread: Pick<Thread, 'id'>,
  actor: string,
  kind: 'browser' | 'search' = 'browser',
) {
  const message = 'I’ve hit my ' + kind + ' limit for now.';
  const limit = operatorLimit();
  if (!limit || !thread.id || !actor) return message;
  try {
    const {
      rows: [result],
    } = await controlDb().query<{ minutes: number | null }>(
      `WITH recent AS NOT MATERIALIZED (
         SELECT actor_key, chat_key, at FROM bot_web_budget
         WHERE at > statement_timestamp() - interval '1 hour'
       )
       SELECT ceil(extract(epoch FROM (greatest(
         (SELECT at FROM recent WHERE actor_key=$1 ORDER BY at DESC OFFSET $3 LIMIT 1),
         (SELECT at FROM recent WHERE chat_key=$2 ORDER BY at DESC OFFSET $4 LIMIT 1),
         (SELECT at FROM recent ORDER BY at DESC OFFSET $5 LIMIT 1)
       ) + interval '1 hour' - statement_timestamp())) / 60)::int AS minutes`,
      [mac('web-actor', actor), mac('web-thread', thread.id), perPerson - 1, perChat - 1, limit - 1],
    );
    if (result?.minutes) return message + ' Try again in about ' + result.minutes + ' min.';
  } catch {
    // A failed estimate never admits the job or masks the limit.
  }
  return message + ' Try again shortly.';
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
  if (!(await admitBrowser(thread, actorKey))) return browserLimitReply(thread, actorKey);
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
