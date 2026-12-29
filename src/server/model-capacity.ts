import { estimateUsage, kimiUsage } from './ai-usage';
import { controlDb } from './db';

type Provider = 'kimi' | 'openai';

function estimate(provider: Provider, body: BodyInit | null | undefined) {
  if (provider === 'kimi') return 0.001;
  // Hold a deliberately high estimate while the work is outstanding.
  // Tool context, image processing and lost receipts cannot be priced exactly
  // before dispatch. The provider's own key cap remains authoritative.
  const request = typeof body === 'string' ? JSON.parse(body) : undefined;
  if (request?.tools?.length) return 0.35;
  if (request?.model === 'gpt-6-luna') return 0.003;
  return Math.max(0.08, (typeof body === 'string' ? Buffer.byteLength(body) : 0) / 100000 + 0.05);
}

function cooldown(response?: Response) {
  if (!response || ![402, 429, 503].includes(response.status)) return 0;
  const header = response.headers.get('retry-after')?.trim();
  const seconds =
    header && /^\d+$/.test(header) ? Number(header) : header ? (Date.parse(header) - Date.now()) / 1000 : NaN;
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(Math.ceil(seconds), 86400);
  return response.status === 402 ? 300 : response.status === 429 ? 60 : 5;
}

// A short autocommitted statement on each side of fetch. No locks are held
// during the network call. There is no retry after a timeout or uncertain send.
export function guardedModelFetch(provider: Provider, dispatch: typeof fetch, ceiling: number): typeof fetch {
  if (!(ceiling > 0 && Number.isFinite(ceiling))) throw Error('Invalid AI spend ceiling');
  return async (url, init) => {
    init?.signal?.throwIfAborted();
    const hold = estimate(provider, init?.body);
    const reservation = await controlDb().query<{ month: string }>(
      `
      INSERT INTO bot_ai_capacity AS a(provider,month,usd,ceiling)
      SELECT $1,date_trunc('month',now() AT TIME ZONE 'UTC')::date,$2::numeric,$3::numeric
      WHERE $2::numeric<=$3::numeric AND NOT EXISTS (
        SELECT 1 FROM bot_ai_capacity WHERE provider=$1 AND blocked_until>now())
      ON CONFLICT(provider,month) DO UPDATE SET usd=a.usd+excluded.usd,ceiling=least(a.ceiling,excluded.ceiling)
      WHERE a.usd+excluded.usd<=least(a.ceiling,excluded.ceiling) AND a.blocked_until<=now()
      RETURNING month::text`,
      [provider, hold, ceiling],
    );
    const month = reservation.rows[0]?.month;
    if (!month)
      return Response.json(
        { error: { message: 'Model capacity reserved', code: 'capacity_reserved' } },
        { status: 429 },
      );
    let response: Response | undefined;
    let cost = hold;
    let dispatched = false;
    try {
      init?.signal?.throwIfAborted();
      dispatched = true;
      response = await dispatch(url, init);
      if (response.ok) {
        // Audio and incomplete receipts may lack prices. A successful
        // response must still reach its caller even if accounting is unavailable.
        const data = await response
          .clone()
          .json()
          .catch(() => undefined);
        if (provider === 'kimi') cost = kimiUsage(data?.usage).usd ?? hold;
        else if (Array.isArray(data?.output) && data?.usage) {
          try {
            cost = estimateUsage(data).usd ?? hold;
          } catch {
            /* keep the hold */
          }
        }
      } else if ([400, 401, 402, 403, 404, 429].includes(response.status)) cost = 0;
      return response;
    } finally {
      // Uncertain charges retain the hold. A settlement failure must never
      // turn a successful completion into a second billable request.
      if (!dispatched) cost = 0;
      const failed = dispatched && (!response || response.status >= 500);
      await controlDb()
        .query(
          `
        UPDATE bot_ai_capacity SET usd=usd-$3::numeric+$4::numeric,
          failures=CASE WHEN NOT $6 THEN 0 WHEN last_failure>now()-interval '10 seconds' THEN failures+1 ELSE 1 END,
          last_failure=CASE WHEN $6 THEN now() ELSE last_failure END,
          blocked_until=greatest(blocked_until,
            CASE WHEN $5::int>0 THEN now()+make_interval(secs=>$5::int)
                 WHEN $6 AND failures>=2 AND last_failure>now()-interval '10 seconds' THEN now()+interval '10 seconds'
                 ELSE '-infinity' END)
        WHERE provider=$1 AND month=$2::date`,
          [provider, month, hold, cost, cooldown(response), failed],
        )
        .catch(() => console.warn('AI settlement unavailable, retained reserve'));
    }
  };
}

export function modelFetch(provider: Provider): typeof fetch {
  if (
    process.env.APPROVED_SCOPE !== 'bot' ||
    process.env.HUGO_CLOUD !== '1' ||
    process.env.IGBOT_BENCHMARK === '1'
  )
    return fetch;
  const configured =
    provider === 'kimi' ? process.env.HUGO_KIMI_MONTH_USD : process.env.HUGO_OPENAI_MONTH_USD;
  if (configured === undefined || configured === '') return fetch;
  return guardedModelFetch(provider, fetch, Number(configured));
}
