import { cloudActive, inCloud } from './cloud-control';
import { mac, ready, scope } from './config';
import { db, type Owner } from './db';
import { channelOwner, metaReady } from './meta-config';

type Health = {
  ready: boolean;
  alerts: string[];
  workerAgeSeconds: number | null;
  linked: boolean;
  paused: boolean;
};
type Activity = {
  alerts: string[];
  history?: { allowance: number; remaining: number; resetAt: string; checkedAt: string };
  historyRetryAt?: string;
  callsToday?: number;
  searchesToday?: number;
  usdToday: number | null;
  unknownPriceCalls: number | null;
  deliveries: { sent: number; failed: number; overdue: number } | null;
  replyP95Ms: number | null;
  expiredLastHour?: { beforeProcessing: number; duringInference: number };
};
export type MonitorSnapshot = Health & Activity;
type Service = { health: Health; accountId?: string; dmReady?: boolean };
function inaccessible(code: string): Service {
  return { health: { ready: false, alerts: [code], workerAgeSeconds: null, linked: false, paused: false } };
}

export function workerFresh(ageSeconds: number | null) {
  const maxAge = scope() === 'bot' && process.env.HUGO_CLOUD === '1' ? 180 : 60;
  return ageSeconds !== null && ageSeconds >= 0 && ageSeconds < maxAge;
}

// PostgreSQL validates these columns even though the empty CTE reads no rows.
// No chat history, credentials or message contents are queried by a probe.
const healthQuery = {
  query_timeout: 1500,
  text: `WITH schema_probe AS (
    SELECT t.bot_approved, t.support_paused, r.resolved_at, e.stop_candidate, e.ai_claim, d.defer_until, a.slow_status, a.status_due_at,
      h.remaining, l.retry_at, u.estimated_usd, m.last_logged, pc.route, wl.slot, ai.usd, ai.ceiling, ai.blocked_until
    FROM threads t, bot_support_requests r, events e, deliveries d, bot_actions a, bot_history_usage h,
      bot_history_limits l, bot_model_usage u, bot_monitor_alerts m, bot_provider_calls pc, bot_worker_leases wl, bot_ai_capacity ai LIMIT 0
  )
  SELECT account_id,self_id,bot_handle,bot_direct_since,all_chats,meta_dm_key,meta_dm_since,
    meta_checked_at,meta_credential,meta_issue,unipile_offline,interrupted,
    EXISTS(SELECT 1 FROM bot_meta_invalid WHERE credential=organizer.meta_credential) AS invalid,
    active AND NOT interrupted AS active, paused OR EXISTS(SELECT 1 FROM bot_enforcement) AS paused,
    coalesce(account_id<>'' AND self_id<>'' AND enabled_at IS NOT NULL AND NOT all_chats
     AND self_id IS DISTINCT FROM $1::text,false) AS linked,
    floor(extract(epoch FROM now()-worker_at))::int AS age
  FROM organizer WHERE singleton`,
};
async function service(): Promise<Service> {
  if (scope() !== 'bot' || !ready() || !process.env.OPENAI_API_KEY?.trim())
    return inaccessible('configuration');
  try {
    if (inCloud() && !(await cloudActive())) return inaccessible('configuration');
    const {
      rows: [row],
    } = await db().query<
      Owner & {
        invalid: boolean;
        active: boolean;
        paused: boolean;
        linked: boolean;
        age: number | null;
      }
    >({ ...healthQuery, values: [process.env.BOT_EXCLUDED_USER ?? null] });
    if (!row) return inaccessible('database_or_schema');
    const alerts: string[] = [];
    const dmReady =
      row.linked &&
      workerFresh(row.age) &&
      !row.paused &&
      !row.all_chats &&
      !!row.bot_direct_since &&
      !!row.meta_dm_since &&
      !row.meta_issue &&
      !row.invalid &&
      metaReady(row) &&
      !row.interrupted &&
      row.active;
    const isolatedReady =
      !row.active &&
      row.unipile_offline &&
      !row.invalid &&
      !row.meta_issue &&
      row.linked &&
      workerFresh(row.age) &&
      channelOwner(row, 'meta:health').active;
    if (!workerFresh(row.age)) alerts.push('worker_stale');
    if (!row.linked) alerts.push('bot_unlinked');
    else if (!row.active) alerts.push(isolatedReady ? 'unipile_disconnected' : 'bot_disconnected');
    if (row.meta_dm_key && !row.paused && (!metaReady(row) || row.invalid || row.meta_issue))
      alerts.push('meta_unavailable');
    if (row.paused) alerts.push('bot_paused');
    return {
      health: {
        ready: alerts.length === 0,
        alerts,
        workerAgeSeconds: row.age,
        linked: row.linked,
        paused: row.paused,
      },
      dmReady: dmReady || isolatedReady,
      accountId: row.linked && row.account_id ? row.account_id : undefined,
    };
  } catch {
    return inaccessible('database_or_schema');
  }
}

// Share concurrent probes so public polling can't consume the whole app pool.
let checking: Promise<Service> | undefined;
export async function hugoReady(privateOnly = false) {
  const result = await (checking ??= service().finally(() => {
    checking = undefined;
  }));
  return privateOnly ? result.dmReady === true : result.health.ready;
}

function threshold(name: string, fallback: number, max: number) {
  const n = Number(process.env[name]);
  return n > 0 && n <= max ? n : fallback;
}

// Internal reporting only. These are thresholds for alerting, not spending
// limits. The ledger uses Vancouver calendar days and USD estimates.
export function monitorWarnings(s: Activity) {
  const warnings = [...s.alerts];
  if (s.expiredLastHour?.beforeProcessing) warnings.push('inbox_expired');
  if (s.expiredLastHour?.duringInference) warnings.push('inference_expired');
  if (s.historyRetryAt || s.history?.remaining === 0) warnings.push('history_blocked');
  else if (
    s.history &&
    100 * s.history.remaining <= s.history.allowance * threshold('HUGO_HISTORY_WARN_PERCENT', 10, 100)
  )
    warnings.push('history_low');
  if (process.env.IGBOT_RECORD_USAGE !== '1' || s.unknownPriceCalls) warnings.push('spend_incomplete');
  if (s.usdToday !== null && s.usdToday >= threshold('HUGO_AI_WARN_USD', 5, 1_000_000))
    warnings.push('spend_high');
  if (s.deliveries) {
    const { sent, failed, overdue } = s.deliveries;
    if (failed >= 2 && 100 * failed >= (sent + failed) * threshold('HUGO_FAILURE_WARN_PERCENT', 20, 100))
      warnings.push('delivery_failures');
    if (overdue > 0) warnings.push('delivery_backlog');
  }
  if (s.replyP95Ms !== null && s.replyP95Ms >= threshold('HUGO_REPLY_WARN_MS', 8000, 600000))
    warnings.push('slow_replies');
  return [...new Set(warnings)];
}

type Totals = {
  ai_high: boolean;
  ai_cooldown: boolean;
  failed_event: boolean;
  task_failure: boolean;
  support_pending: boolean;
  stale_event: boolean;
  allowance: number | null;
  remaining: number;
  reset_at: Date;
  checked_at: Date;
  retry_at: Date | null;
  calls: number;
  searches: number;
  usd: number;
  unpriced: number;
  failed: number;
  sent: number;
  overdue: number;
  latency: boolean;
};
const totalsQuery = {
  query_timeout: 3000,
  text: `SELECT h.allowance,h.remaining,h.reset_at,h.checked_at,l.retry_at,
    EXISTS(SELECT 1 FROM events WHERE retries>=4 AND body IS NULL AND received_at>now()-interval '1 hour') AS failed_event,
    EXISTS(SELECT 1 FROM bot_monitor_alerts WHERE code LIKE 'task.v1.%' AND last_logged>now()-interval '1 hour') AS task_failure,
    EXISTS(SELECT 1 FROM bot_support_requests WHERE resolved_at IS NULL) AS support_pending,
    EXISTS(SELECT 1 FROM events WHERE body IS NOT NULL AND run_at<now()-interval '30 seconds') AS stale_event,
    EXISTS(SELECT 1 FROM bot_ai_capacity WHERE month=date_trunc('month',now() AT TIME ZONE 'UTC')::date AND usd>=ceiling*0.8) AS ai_high,
    EXISTS(SELECT 1 FROM bot_ai_capacity WHERE blocked_until>now()) AS ai_cooldown,
    u.calls,u.searches,u.usd,u.unpriced,d.sent,d.failed,d.overdue,to_regclass('bot_latency') IS NOT NULL AS latency
  FROM (
    SELECT coalesce(sum(calls),0)::int AS calls,coalesce(sum(searches),0)::int AS searches,
      coalesce(sum(estimated_usd),0)::float AS usd,coalesce(sum(unpriced),0)::int AS unpriced
    FROM bot_model_usage WHERE day=(now() AT TIME ZONE 'America/Vancouver')::date
  ) u CROSS JOIN (
    SELECT count(*) FILTER(WHERE d.status='sent')::int AS sent,
      count(*) FILTER(WHERE d.status='unavailable')::int AS failed,
      count(*) FILTER(WHERE d.status IN ('pending','sending'))::int AS overdue
    FROM deliveries d JOIN threads t ON t.id=d.chat_id
    WHERE t.bot_approved AND t.selected AND NOT t.muted AND NOT t.stopped AND
    ((d.status IN ('sent','unavailable') AND d.attempted_at>now()-interval '1 hour' AND d.attempted_at>=t.started_at)
    OR (d.status IN ('pending','sending') AND greatest(d.due_at,d.defer_until)<now()-interval '90 seconds' AND d.due_at>=t.started_at))
  ) d
  LEFT JOIN bot_history_usage h ON h.account_key=$1 AND h.reset_at>now()
  LEFT JOIN bot_history_limits l ON l.account_key=$1 AND l.retry_at>now()`,
};

function unavailable(): Activity {
  return { alerts: [], usdToday: null, unknownPriceCalls: null, deliveries: null, replyP95Ms: null };
}

// Shared by the authenticated operator dashboard and scheduled checks. No
// provider calls, writes or alerts when the dashboard refreshes.
export async function botActivity(accountId?: string): Promise<Activity> {
  const state = unavailable();
  if (scope() !== 'bot') return state;
  try {
    const historyKey = accountId ? mac('history-limit', accountId) : null;
    const {
      rows: [r],
    } = await db().query<Totals>({ ...totalsQuery, values: [historyKey] });
    if (r.allowance !== null)
      state.history = {
        allowance: r.allowance,
        remaining: r.remaining,
        resetAt: r.reset_at.toISOString(),
        checkedAt: r.checked_at.toISOString(),
      };
    if (r.retry_at) state.historyRetryAt = r.retry_at.toISOString();
    if (r.ai_high) state.alerts.push('spend_high');
    if (r.ai_cooldown) state.alerts.push('ai_cooldown');
    state.callsToday = r.calls;
    if (r.stale_event) state.alerts.push('inbox_backlog');
    if (r.failed_event) state.alerts.push('inbox_failed');
    if (r.task_failure) state.alerts.push('task_failures');
    if (r.support_pending) state.alerts.push('support_pending');
    state.searchesToday = r.searches;
    state.usdToday = r.usd;
    state.unknownPriceCalls = r.unpriced;
    state.deliveries = { sent: r.sent, failed: r.failed, overdue: r.overdue };
    if (r.latency) {
      const latencyQuery = {
        query_timeout: 2000,
        text: `SELECT CASE WHEN count(*) FILTER (WHERE stage='reply')>=5 THEN percentile_disc(0.95)
          WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE stage='reply') END AS ms,
          count(*) FILTER (WHERE stage='inbox_expired')::int AS inbox,
          count(*) FILTER (WHERE stage='inference_expired')::int AS inference
        FROM bot_latency
        WHERE (stage='reply' AND recorded_at>now()-interval '15 minutes')
           OR (stage IN ('inbox_expired','inference_expired') AND recorded_at>now()-interval '1 hour')`,
      };
      const {
        rows: [latency],
      } = await db().query<{ ms: number | null; inbox: number; inference: number }>(latencyQuery);
      state.replyP95Ms = latency.ms;
      state.expiredLastHour = { beforeProcessing: latency.inbox, duringInference: latency.inference };
    }
  } catch {
    state.alerts.push('metrics_unavailable');
  }
  state.alerts = monitorWarnings(state);
  return state;
}

export async function monitorSnapshot(): Promise<MonitorSnapshot> {
  const { health, accountId } = await service();
  if (health.alerts.includes('configuration') || health.alerts.includes('database_or_schema'))
    return { ...unavailable(), ...health };
  const activity = await botActivity(accountId);
  return { ...health, ...activity, alerts: [...health.alerts, ...activity.alerts] };
}

// No user data or arbitrary exception text reaches the log. The atomic claim
// is shared by the worker and scheduled invocations, even across restarts.
const lastLocal = new Map<string, number>();

// Optional server-only destination. Never forward the token across a redirect
// or include payloads, URLs, provider responses or error messages in the log.
async function notify(codes: string[]) {
  const target = process.env.HUGO_ALERT_WEBHOOK_URL;
  if (!target || !codes.length) return;
  try {
    const url = new URL(target);
    const token = process.env.HUGO_ALERT_WEBHOOK_TOKEN?.trim();
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.hash ||
      url.search ||
      !token ||
      token.length < 32
    )
      throw Error();
    const response = await fetch(url, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ service: 'hugo', level: 'warn', codes }),
    });
    await response.body?.cancel();
    if (!response.ok) throw Error();
  } catch {
    console.warn(JSON.stringify({ service: 'hugo', level: 'warn', code: 'notification_failed' }));
  }
}

export async function runMonitor(): Promise<MonitorSnapshot> {
  const state = await monitorSnapshot();
  if (!state.alerts.length) return state;
  const minutes = threshold('HUGO_ALERT_REPEAT_MINUTES', 60, 1440);
  let codes: string[];
  try {
    if (state.alerts.includes('configuration') || state.alerts.includes('database_or_schema')) throw Error();
    const claim = {
      query_timeout: 2000,
      text: `INSERT INTO bot_monitor_alerts(code,last_logged)
      SELECT code,now() FROM unnest($1::text[]) AS code ORDER BY code
      ON CONFLICT (code) DO UPDATE SET last_logged=EXCLUDED.last_logged
      WHERE bot_monitor_alerts.last_logged<=now()-$2*interval '1 minute' RETURNING code`,
      values: [state.alerts, minutes],
    };
    const { rows } = await db().query<{ code: string }>(claim);
    codes = rows.map((r) => r.code).filter((code) => state.alerts.includes(code));
  } catch {
    // A failed database cannot coordinate instances. Rate-limit locally.
    codes = state.alerts.filter((code) => (lastLocal.get(code) ?? 0) + minutes * 60_000 <= Date.now());
  }
  for (const code of codes) {
    lastLocal.set(code, Date.now());
    console.warn(JSON.stringify({ service: 'hugo', level: 'warn', code }));
  }
  await notify(codes);
  return state;
}
