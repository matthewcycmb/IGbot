import { controlDb, transaction, type Owner } from './db';
import { mac } from './config';
import { enforcePause } from './enforcement';
import { MetaClient, MetaError, graphFailure, metaRoutes, type MetaRoute } from './meta-client';

// Count physical requests, including failures. Conversations uses a shared
// two-call bucket across lookup and field expansion. Writes are never retried
// after dispatch, even on a timeout. No IDs or body data appear in metrics.
export const metaRouteName = (route: MetaRoute) => 'Meta ' + route;
// The Messenger API for Instagram documents 300 text sends/s. The Instagram
// API also has a 100/s table. Keep 100 unless the higher route is configured.
export function metaTextLimit(reminder: boolean) {
  const requested = Number(process.env.META_TEXT_SEND_RPS);
  const total =
    Number.isSafeInteger(requested) &&
    requested >= 2 &&
    requested <= 300 &&
    (requested <= 100 || process.env.META_LOGIN === 'unified')
      ? requested
      : 100;
  return reminder ? total : Math.floor(total * 0.9);
}
export function graph(o: Owner, reminder = false, onSend?: () => void) {
  if (!o.account_id) throw new MetaError('configuration');
  return new MetaClient(async (route, dispatch) => {
    const lookup = route === metaRoutes.conversations || route === metaRoutes.conversation;
    const typing = route === metaRoutes.typing;
    // Both operations hit /messages. Shed cosmetic traffic first and leave
    // at least half of the ordinary budget and all reminder capacity free.
    const bucket = lookup ? 'conversations' : typing ? metaRoutes.send : route;
    const key = mac('meta-api', JSON.stringify([process.env.META_IG_ACCOUNT_ID, bucket]));
    const limit = lookup
      ? 2
      : typing
        ? Math.floor(metaTextLimit(false) / 2)
        : route === metaRoutes.send
          ? metaTextLimit(reminder)
          : null;
    if (limit === 0) throw new MetaAdmissionHold(1);
    const result = await transaction(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key]);
      const {
        rows: [counts],
      } = await c.query(
        `SELECT count(*)::int AS used,
        ceil(extract(epoch FROM (CASE WHEN $2 THEN max(started_at) ELSE min(started_at) END)+interval '1 second'-clock_timestamp())*1000)::int AS refill_ms,
        (SELECT ceil(extract(epoch FROM max(retry_at)-clock_timestamp()))::int
           FROM bot_provider_calls WHERE account_key=$1 AND retry_at IS NOT NULL) AS wait
        FROM bot_provider_calls WHERE account_key=$1 AND started_at>statement_timestamp()-interval '1 second' AND NOT held`,
        [key, lookup],
      );
      const wait = Math.max(counts.wait ?? 0, limit && counts.used >= limit ? 1 : 0);
      const {
        rows: [row],
      } = await c.query(
        `INSERT INTO bot_provider_calls(account_key,route,reminder,held)
        SELECT $1,$2,$3,$4 WHERE NOT EXISTS(SELECT 1 FROM bot_enforcement) RETURNING id`,
        [key, metaRouteName(route), reminder, wait > 0],
      );
      if (!row) throw new MetaError('unavailable');
      return {
        id: row.id,
        wait,
        // Only local contention may retry at the next slot. An upstream
        // Retry-After must follow the normal cooldown and revalidation path.
        refillMs:
          (lookup || route === metaRoutes.send) && !(counts.wait > 0) && wait
            ? Math.max(20, Math.min(1005, counts.refill_ms + 5))
            : undefined,
      };
    }, controlDb());
    if (result.wait) throw new MetaAdmissionHold(result.wait, result.refillMs);
    let response: Response | undefined;
    try {
      const request = dispatch();
      if (route === metaRoutes.send) onSend?.();
      response = await request;
      return response;
    } finally {
      // Graph can signal application throttling with an HTTP 400.
      // Preserve the original body for the client's error classification.
      let retry: number | null = null;
      if (response && !response.ok) {
        const payload = await response
          .clone()
          .json()
          .catch(() => undefined);
        const failure = graphFailure(response, payload?.error);
        // Only enum values and numeric Graph codes. Never log response text,
        // credentials, URLs, message content or Instagram identifiers.
        if (route === metaRoutes.send)
          console.warn('Hugo Meta send rejected', {
            status: failure.status,
            kind: failure.kind,
            code: failure.code,
            subcode: failure.subcode,
          });
        if (failure.kind === 'rate_limit') retry = Math.min(86400, failure.retryAfter ?? 60);
      }
      await controlDb()
        .query(
          `UPDATE bot_provider_calls SET status=$2, completed_at=clock_timestamp(),
        retry_at=clock_timestamp()+$3*interval '1 second' WHERE id=$1`,
          [result.id, response?.status ?? 0, retry],
        )
        .catch(() => console.warn('Hugo Graph usage update failed'));
    }
  });
}
export class MetaAdmissionHold extends MetaError {
  constructor(
    seconds: number,
    readonly refillMs?: number,
  ) {
    super('rate_limit', 429, undefined, seconds);
  }
}
export async function recordGraphFailure(o: Owner, error: unknown) {
  if (!(error instanceof MetaError) || !o.account_id) return;
  if (error.kind === 'restriction') await enforcePause(o.account_id, 'restriction');
  if (error.kind === 'auth' || error.kind === 'configuration') {
    // Invalidate only this token, even if the worker holding the chat rolls
    // back. Never retry through Unipile. A fresh identity check must succeed.
    const key = mac('meta-credential', process.env.META_IG_ACCESS_TOKEN ?? '');
    await controlDb().query(
      'INSERT INTO bot_meta_invalid(credential) VALUES($1) ON CONFLICT(credential) DO UPDATE SET invalid_at=clock_timestamp()',
      [key],
    );
  }
}
