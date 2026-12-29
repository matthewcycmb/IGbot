import { AsyncLocalStorage } from 'node:async_hooks';
import type { PoolClient } from 'pg';
import { CapacityHeld, ProviderError, providerRoutes, retrySeconds, type ProviderRoute } from '../provider';
import { mac } from './config';
import { controlDb, transaction } from './db';
import { enforcePause } from './enforcement';
import { isMetaChat, metaMode } from './meta-config';
import { metaRoutes } from './meta-client';
import { metaRouteName } from './meta-transport';

// The dedicated Hugo account's configured ceilings. These are *per route*.
// Use conservative rolling windows locally even across provider window resets.
const minuteLimit = 50;
const dayLimit = 3000;
const deliveryRoutes = new Set<ProviderRoute>(['account', 'chat', 'messages', 'reactions', 'send']);
// Directory and chat metadata are needed to approve a group. History and
// all actions require an existing group approval once Meta takes private DMs.
const protectedRoutes = new Set<ProviderRoute>([
  'messages',
  'reactions',
  'send',
  'typing',
  'pin',
  'attachment',
]);
const cooldownKey = (accountId: string) => mac('unipile-cooldown', accountId);
const priority = new AsyncLocalStorage<'reminder' | 'review'>();
export function withReminderCapacity<T>(run: () => T): T {
  return priority.run('reminder', run);
}

// Only the dashboard's authenticated incident review may refresh account
// status while paused. This grant never permits reading or sending DMs.
export function withEnforcementReview<T>(run: () => T): T {
  return priority.run('review', run);
}

export function quotaHeaders(headers: Headers) {
  if (headers.get('x-cache')?.toUpperCase() === 'HIT') return;
  const values = ['limit', 'remaining', 'reset'].map((name) => headers.get('x-ratelimit-' + name));
  if (!values.every((v) => v && /^\d{1,9}$/.test(v))) return;
  const [allowance, remaining, seconds] = values.map(Number);
  if (!allowance || remaining > allowance || !seconds || seconds > 86400 * 31) return;
  return { allowance, remaining, seconds };
}

// Only inspect machine-readable error codes from failed API responses. Never
// infer account enforcement from a user's text, a name, a URL or a chat event.
export class ProviderRestriction extends ProviderError {}

function restriction(type: unknown) {
  switch (type) {
    case 'provider/too_many_requests':
    case 'provider/usage_limit_reached':
      return 'provider_limit';
    case 'provider/unknown_authentication_context':
    case 'provider/invalid_authorization':
    case 'provider/challenge_required':
    case 'provider/checkpoint_required':
      return 'challenge';
    case 'provider/account_locked':
    case 'api/account_locked':
      return 'account_locked';
    case 'provider/action_blocked':
    case 'api/account_restricted':
    case 'provider/account_restricted':
    case 'provider/account_suspended':
      return 'restriction';
    case 'provider/account_warning':
    case 'provider/enforcement_warning':
      return 'warning';
  }
}

// Reserve at least 10% of each delivery route, and more if more reminders
// actually fall due within the window. Reminders never bypass a hard limit.
function reserve(allowance: number, due: number, reminder: boolean) {
  return reminder ? 0 : Math.min(allowance, Math.max(Math.ceil(allowance / 10), due));
}

async function holdSeconds(c: PoolClient, route: string, key: string, reminder: boolean, cooldown: string) {
  // Lock only the admission decision, never a chat, delivery or network call.
  // The second statement gets a fresh snapshot after the previous commit.
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key + route]);
  // Replies can complete out of order. Keep the smallest active counter
  // for each reported window, including other requests still in flight.
  const { rows } = await c.query<{
    minute: number;
    day: number;
    minuteWait: number;
    dayWait: number;
    minuteDue: number;
    dayDue: number;
    quotaDue: number;
    allowance: number | null;
    left: number | null;
    resetWait: number | null;
    retryWait: number | null;
  }>(
    `WITH calls AS (
       SELECT started_at,completed_at,allowance,remaining,reset_at,retry_at
       FROM bot_provider_calls WHERE route=$1 AND account_key=$2 AND NOT held AND NOT cached
       AND started_at > now()-interval '24 hours'
     ), quota AS (
       SELECT DISTINCT ON(allowance) started_at,allowance,remaining,reset_at FROM calls
       WHERE reset_at>now() ORDER BY allowance,remaining,started_at DESC
     ), usage AS (
       SELECT count(*) FILTER(WHERE started_at>now()-interval '1 minute')::int AS minute,
              count(*)::int AS day,
              ceil(extract(epoch FROM min(started_at) FILTER(WHERE started_at>now()-interval '1 minute')
                +interval '1 minute'-now()))::int AS "minuteWait",
              ceil(extract(epoch FROM min(started_at)+interval '24 hours'-now()))::int AS "dayWait",
              greatest(ceil(extract(epoch FROM max(retry_at)-now()))::int,
                (SELECT ceil(extract(epoch FROM retry_at-clock_timestamp()))::int
                 FROM bot_history_limits WHERE account_key=$3)) AS "retryWait"
       FROM calls
     ), scheduled AS (
       SELECT due_at
       FROM deliveries WHERE NOT $4::boolean AND status IN ('pending','sending') AND kind IN ('chat_reminder','remind','second')
         AND chat_id NOT LIKE 'meta:%'
         AND due_at BETWEEN now()-interval '5 minutes' AND now()+interval '24 hours'
     )
     SELECT usage.*,quota.allowance,
            (SELECT count(*)::int FROM scheduled WHERE due_at<=now()+interval '1 minute') AS "minuteDue",
            (SELECT count(*)::int FROM scheduled) AS "dayDue",
            (SELECT count(*)::int FROM scheduled WHERE due_at<=quota.reset_at) AS "quotaDue",
            quota.remaining-(SELECT count(*)::int FROM calls
              WHERE completed_at IS NULL OR started_at>quota.started_at) AS "left",
            ceil(extract(epoch FROM quota.reset_at-now()))::int AS "resetWait"
     FROM usage LEFT JOIN quota ON true`,
    [route, key, cooldown, reminder],
  );
  const q = rows[0];
  let hold = Math.max(0, q.retryWait ?? 0);
  // When reminders have already spent some reserved capacity, the first
  // expiry may still leave ordinary traffic above its ceiling. A delivery
  // has just one deferral, so wait for enough slots to actually reopen.
  for (const [used, ceiling, seconds, first] of [
    [q.minute, minuteLimit - reserve(minuteLimit, q.minuteDue, reminder), 60, q.minuteWait],
    [q.day, dayLimit - reserve(dayLimit, q.dayDue, reminder), 86400, q.dayWait],
  ]) {
    if (used < ceiling || hold >= seconds) continue;
    if (!ceiling || used === ceiling) {
      hold = Math.max(hold, ceiling ? (first ?? seconds) : seconds);
      continue;
    }
    const next = await c.query<{ wait: number }>(
      `SELECT ceil(extract(epoch FROM started_at-now())+$3::int)::int AS wait
       FROM bot_provider_calls WHERE route=$1 AND account_key=$2 AND NOT held AND NOT cached
       ORDER BY started_at DESC OFFSET $4 LIMIT 1`,
      [route, key, seconds, ceiling - 1],
    );
    hold = Math.max(hold, next.rows[0]?.wait ?? seconds);
  }
  for (const window of rows) {
    if (
      window.allowance &&
      window.left != null &&
      window.left <= reserve(window.allowance, window.quotaDue, reminder)
    )
      hold = Math.max(hold, window.resetWait ?? 1);
  }
  return hold;
}

async function admit(endpoint: ProviderRoute, accountId?: string, chatId?: string) {
  if (chatId && isMetaChat(chatId)) throw new ProviderError();
  const route = providerRoutes[endpoint];
  const key = accountId && mac('provider-quota', accountId);
  const reminder = priority.getStore() === 'reminder';
  const review = endpoint === 'account' && priority.getStore() === 'review';
  // Account deletion is a separate, explicit operator action.
  const management = endpoint === 'remove' || review;
  const { id, hold } = await transaction(async (c) => {
    const hold =
      key && accountId && endpoint !== 'remove'
        ? await holdSeconds(
            c,
            route,
            key,
            reminder || review || !deliveryRoutes.has(endpoint),
            cooldownKey(accountId),
          )
        : 0;
    // Check the persistent pause at the last admission step, after waiting
    // for any concurrent reservation, without holding a lock during HTTP.
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO bot_provider_calls(route,account_key,reminder,held)
       SELECT $1,$2,$3,$4 WHERE ($5 OR NOT EXISTS(SELECT 1 FROM bot_enforcement))
       AND (NOT $6::boolean OR NOT EXISTS (SELECT 1 FROM organizer WHERE meta_dm_key IS NOT NULL)
         OR EXISTS (SELECT 1 FROM organizer o JOIN threads t ON t.id=$7
           WHERE o.account_id=$8 AND o.active AND NOT o.paused AND NOT o.interrupted AND NOT o.all_chats
             AND t.is_group AND t.bot_approved AND t.selected AND NOT t.muted AND NOT t.stopped))
       RETURNING id`,
      [route, key, reminder, hold > 0, management, protectedRoutes.has(endpoint), chatId, accountId],
    );
    if (!rows.length) throw new ProviderError();
    return { id: rows[0].id, hold };
  }, controlDb());
  if (hold) throw new CapacityHeld(hold);
  return id;
}

async function finish(id: string, accountId?: string, response?: Response, errorType?: unknown) {
  const cached = response?.headers.get('x-cache')?.toUpperCase() === 'HIT';
  const rateLimited = response?.status === 429 && errorType === 'api/too_many_requests';
  const quota = response && (response.ok || rateLimited) ? quotaHeaders(response.headers) : undefined;
  // Unipile does not identify which window rejected a request. Respect the
  // longest reported wait across this account's methods, even across workers.
  // A provider restriction instead requires explicit review, regardless of headers.
  const limited = response?.status === 429 && !restriction(errorType);
  const retry = limited
    ? Math.max(retrySeconds(response.headers) ?? 0, quota?.seconds ?? 0, rateLimited ? 0 : 3600) || 3600
    : undefined;
  if (retry && accountId) {
    await controlDb().query(
      `INSERT INTO bot_history_limits(account_key,retry_at)
       VALUES ($1,clock_timestamp()+$2*interval '1 second')
       ON CONFLICT (account_key) DO UPDATE
       SET retry_at=greatest(bot_history_limits.retry_at,EXCLUDED.retry_at)`,
      [cooldownKey(accountId), retry],
    );
  }
  // A lost diagnostic update must never turn an accepted send into a retry.
  await controlDb()
    .query(
      `UPDATE bot_provider_calls SET completed_at=clock_timestamp(),status=$2,cached=$3,
      allowance=$4,remaining=$5,reset_at=clock_timestamp()+$6*interval '1 second',
      retry_at=clock_timestamp()+$7*interval '1 second' WHERE id=$1`,
      [
        id,
        response?.status ?? 0,
        cached,
        quota?.allowance,
        quota?.remaining,
        quota?.seconds,
        rateLimited ? retry : undefined,
      ],
    )
    .catch(() => console.warn('Hugo request ledger completion failed'));
  return retry;
}

export async function trackProviderRequest(
  endpoint: ProviderRoute,
  accountId: string | undefined,
  dispatch: () => Promise<Response>,
  chatId?: string,
) {
  const id = await admit(endpoint, accountId, chatId);
  let response: Response | undefined;
  let type: unknown;
  let retryAfter: number | undefined;
  try {
    response = await dispatch();
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      if (body && typeof body === 'object' && 'type' in body) type = body.type;
      const reason = restriction(type);
      if (accountId && reason) {
        await enforcePause(accountId, reason);
        // An Instagram restriction has no reliable Unipile retry window.
        throw new ProviderRestriction(response.status);
      }
    }
  } finally {
    retryAfter = await finish(id, accountId, response, type);
  }
  if (retryAfter && deliveryRoutes.has(endpoint)) {
    // Unipile guarantees only api/too_many_requests is rejected before
    // reaching Instagram. Never replay an ambiguous POST. History reads
    // have their own durable cooldown and use the same longest wait.
    if (endpoint === 'messages') throw new ProviderError(429, retryAfter);
    if (type === 'api/too_many_requests') throw new CapacityHeld(retryAfter);
  }
  return response;
}

type Counts = {
  route: string;
  minute: number;
  day: number;
  failures: number;
  throttled: number;
  cached: number;
  held: number;
  reminders: number;
  allowance: number | null;
  remaining: number | null;
  resetAt: Date | null;
  checkedAt: Date | null;
};

export async function providerUsage() {
  const { rows } = await controlDb().query<Counts>(
    `WITH calls AS (
       SELECT * FROM bot_provider_calls WHERE started_at>now()-interval '24 hours'
     ), usage AS (
       SELECT route,
         count(*) FILTER(WHERE NOT held AND started_at>now()-interval '1 minute')::int AS minute,
         count(*) FILTER(WHERE NOT held)::int AS day,
         count(*) FILTER(WHERE status=0 OR status>=400)::int AS failures,
         count(*) FILTER(WHERE status=429)::int AS throttled,
         count(*) FILTER(WHERE cached)::int AS cached,
         count(*) FILTER(WHERE held)::int AS held,
         count(*) FILTER(WHERE reminder AND NOT held)::int AS reminders
       FROM calls GROUP BY route
     ), quota AS (
       SELECT DISTINCT ON(route) route,allowance,remaining,reset_at AS "resetAt",completed_at AS "checkedAt"
       FROM calls WHERE reset_at>now() ORDER BY route,completed_at DESC
     )
     SELECT * FROM usage LEFT JOIN quota USING(route)`,
  );
  // Use fixed method templates only. Keep the recent Meta rows visible
  // after disabling the integration, until their reporting window expires.
  const routes: string[] = Object.values(providerRoutes);
  const meta = Object.values(metaRoutes).map(metaRouteName);
  if (metaMode() !== 'off' || rows.some((row) => meta.includes(row.route))) routes.push(...meta);
  return routes.map((route) => {
    const q = rows.find((row) => row.route === route);
    return {
      route,
      minute: q?.minute ?? 0,
      day: q?.day ?? 0,
      failures: q?.failures ?? 0,
      throttled: q?.throttled ?? 0,
      cached: q?.cached ?? 0,
      held: q?.held ?? 0,
      reminders: q?.reminders ?? 0,
      allowance: q?.allowance ?? null,
      remaining: q?.remaining ?? null,
      resetAt: q?.resetAt?.toISOString() ?? null,
      checkedAt: q?.checkedAt?.toISOString() ?? null,
    };
  });
}
