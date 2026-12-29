import { bookingReference } from './salon-types';

export const snappyJoin = 'https://gosnappy.io/v1/la/lineup';
type Rejection = 'rejected' | 'invalid_mobile' | 'challenge' | 'limited' | 'duplicate' | 'closed' | 'denied';
type Result = 'confirmed' | 'unknown' | Rejection;
type Reply = Record<string, unknown>;

// Do not coerce booleans, objects or arrays into store IDs or party sizes.
export const matchesNumber = (value: unknown, expected: string) =>
  value === expected || value === Number(expected);

function object(value: unknown): value is Reply {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Both IDs must originate in this submission. Only missing evidence can be
// reconciled. A conflict must never be overwritten by a later lookup.
export function acknowledgment(
  value: unknown,
  store: string,
  party: string,
): value is Reply & {
  myUuId: string;
  myLineupCode: string;
} {
  return (
    object(value) &&
    (value.status === undefined || value.status === 'ACTIVE') &&
    (value.success === undefined || value.success === true) &&
    value.error == null &&
    !value.errorMsg &&
    !value.errorCode &&
    bookingReference(value.myLineupCode) &&
    bookingReference(value.myUuId) &&
    (!Object.hasOwn(value, 'numberOfGuests') || matchesNumber(value.numberOfGuests, party)) &&
    (!Object.hasOwn(value, 'storeId') || matchesNumber(value.storeId, store))
  );
}

export function confirmedSnappyReceipt(value: unknown, store: string, party: string) {
  return (
    acknowledgment(value, store, party) &&
    value.status === 'ACTIVE' &&
    matchesNumber(value.numberOfGuests, party)
  );
}

// The merchant's errorMsg can contain contact data. Reduce it to a local
// category only. Never put the body, identifiers or lookup URL in a log or DM.
function rejection(status: number, body: unknown): Rejection | 'unknown' {
  if (status >= 500 || status === 408) return 'unknown';
  if (object(body) && (body.myLineupCode || body.myUuId || body.success === true || body.status === 'ACTIVE'))
    return 'unknown';
  if (status === 429) return 'limited';
  // An authorization failure alone is not an invitation to verify or retry.
  if (status === 401 || status === 403) return 'denied';
  if (![400, 409, 422].includes(status)) return 'unknown';
  const message =
    object(body) && typeof body.errorMsg === 'string' ? body.errorMsg.slice(0, 512).toLowerCase() : '';
  if (/already (?:on|in|joined|registered|exists|have|has)|duplicate|existing (?:line|wait)/.test(message))
    return 'duplicate';
  if (/too many|rate limit/.test(message)) return 'limited';
  if (/closed|no longer accepting|waitlist is full/.test(message)) return 'closed';
  if (status === 409) return 'unknown';
  if (/captcha|verification|verify (?:you|that)|security check/.test(message)) return 'challenge';
  if (
    /(?:phone|mobile|telephone)/.test(message) &&
    /invalid|not valid|incorrect|valid (?:mobile|phone)/.test(message)
  )
    return 'invalid_mobile';
  return 'rejected';
}

async function readReply(response: Response) {
  if (
    response.redirected ||
    response.headers.has('content-disposition') ||
    !response.body ||
    !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')
  ) {
    await response.body?.cancel();
    return;
  }
  const chunks: Uint8Array[] = [];
  let remaining = 64 * 1024;
  for await (const chunk of response.body) {
    remaining -= chunk.length;
    if (remaining < 0) return;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
  } catch {
    return;
  }
}

// One write, and at most one read using the same store and the ID that
// Snappy handed back. Never follow a URL supplied in a response.
export async function submitLineup(
  store: string,
  party: string,
  headers: Record<string, string>,
  body: Uint8Array<ArrayBuffer>,
): Promise<Result> {
  const options = { cache: 'no-store', credentials: 'omit', redirect: 'error' } as const;
  let stage = 'submit';
  let status: number | undefined;
  const started = Date.now();
  function incomplete(outcome: Exclude<Result, 'confirmed'>, data?: unknown) {
    const code =
      object(data) && typeof data.errorCode === 'string' && /^WT_ERR_\d{4}$/.test(data.errorCode)
        ? data.errorCode
        : undefined;
    console.warn('Snappy waitlist incomplete', {
      stage,
      status,
      outcome,
      ...(code && { code }),
      elapsedMs: Date.now() - started,
    });
    return outcome;
  }
  try {
    const response = await fetch(snappyJoin, {
      ...options,
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(5500),
    });
    status = response.status;
    const initial = await readReply(response);
    if (!response.ok) return incomplete(rejection(status, initial), initial);
    if (!acknowledgment(initial, store, party)) return incomplete('unknown', initial);
    if (status !== 202 && confirmedSnappyReceipt(initial, store, party)) return 'confirmed';

    stage = 'lookup';
    status = undefined;
    const lookup = await fetch(snappyJoin + '?uuid=' + encodeURIComponent(initial.myUuId), {
      ...options,
      method: 'GET',
      headers: { 'app-name': 'LA', storeid: store, accept: 'application/json' },
      signal: AbortSignal.timeout(3500),
    });
    status = lookup.status;
    const receipt = await readReply(lookup);
    if (
      status === 200 &&
      object(receipt) &&
      receipt.myLineupCode === initial.myLineupCode &&
      receipt.myUuId === initial.myUuId &&
      confirmedSnappyReceipt(receipt, store, party)
    )
      return 'confirmed';
    return incomplete('unknown', receipt);
  } catch (error) {
    stage += error instanceof Error && error.name === 'TimeoutError' ? '_timeout' : '_network';
    return incomplete('unknown');
  }
}
