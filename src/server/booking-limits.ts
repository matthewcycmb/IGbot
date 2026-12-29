import type { PoolClient } from 'pg';
import { mac, open, PublicError, seal } from './config';
import type { ActionRequest } from './action-provider';

// The pilot has one operator and a single configured diner. A visitor may
// ask for a link or a draft, never consume a provider write without review.
const hour = 3600;
const day = 24 * hour;
type Identity = { action_id: string; actor_key: string; chat_key: string; source_key: string };
type Attempt = Identity & {
  phase: 'request' | 'quote' | 'submit';
  age: number;
  manual: boolean;
  slot: Buffer | null;
  state: string | null;
};

export function tableIdentity(id: string, actorKey: string, chat: string, source: string): Identity {
  return {
    action_id: id,
    actor_key: actorKey,
    chat_key: mac('reservation-chat', chat),
    source_key: mac('reservation-source', JSON.stringify([chat, source])),
  };
}

export function likelyTable(text: string) {
  return (
    /\b(?:reservations?|table|restaurants?|book(?:ing)?|reserve)\b/i.test(text) &&
    !/\b(?:flights?|tickets?|hotel|airbnb|room|stay|car|ride|train|purchase|trip|travel)\b/i.test(text)
  );
}

// Always acquire this lock before reading the window in a separate statement.
// Normal workers and dashboard reviews already hold it. Standalone callers
// must use a transaction too. Each limit check and claim commit together.
async function recent(c: PoolClient) {
  const locked = await c.query('SELECT singleton FROM organizer WHERE singleton FOR SHARE');
  await c.query('SELECT pg_advisory_xact_lock(723340,3)');
  if (!locked.rowCount) throw new PublicError('Booking is unavailable.', 503);
  const rows = await c.query<Attempt>(
    `SELECT b.*, a.state, extract(epoch from statement_timestamp()-b.attempted_at)::float AS age
     FROM bot_booking_attempts b LEFT JOIN bot_actions a ON a.id=b.action_id
     WHERE b.source_key NOT LIKE 'salon:%'
       AND b.source_key NOT LIKE 'sandbox:%'
       AND b.source_key NOT LIKE 'payment:%'
       AND (b.attempted_at>statement_timestamp()-interval '24 hours'
         OR (b.phase='submit' AND a.state IN ('pending','unknown','submitting')))`,
  );
  return rows.rows;
}

function atLimit(events: Attempt[], key: Identity, person: number, chat: number, operator: number) {
  return (
    events.length >= operator ||
    events.filter((r) => r.actor_key === key.actor_key).length >= person ||
    events.filter((r) => r.chat_key === key.chat_key).length >= chat
  );
}

async function charge(c: PoolClient, key: Identity, phase: Attempt['phase'], time?: number) {
  await c.query(
    'INSERT INTO bot_booking_attempts(action_id,actor_key,chat_key,source_key,phase,slot) VALUES ($1,$2,$3,$4,$5,$6)',
    [
      key.action_id,
      key.actor_key,
      key.chat_key,
      key.source_key,
      phase,
      time === undefined ? null : seal('booking-time:' + key.action_id, time),
    ],
  );
}

// Charge a clear booking request before inference, and always check again
// for a restaurant decision reached through less obvious phrasing. A valid
// reply to one existing draft has the same server-created ID and source.
export async function beginTable(c: PoolClient, key: Identity, followUp: boolean) {
  const requests = (await recent(c)).filter((r) => r.phase === 'request');
  const existing = requests.find((r) => r.source_key === key.source_key || r.action_id === key.action_id);
  if (existing) {
    if (
      followUp &&
      existing.action_id === key.action_id &&
      existing.source_key === key.source_key &&
      existing.actor_key === key.actor_key &&
      existing.state === 'draft' &&
      existing.age < 1200
    )
      return;
    return 'I already handled that table request. Check the original reply.';
  }
  if (
    atLimit(
      requests.filter((r) => r.age < hour),
      key,
      5,
      8,
      12,
    )
  )
    return 'Too many table requests this hour. Try again later.';
  await charge(c, key, 'request');
  const active = requests.filter(
    (r) =>
      !r.manual &&
      (r.state === 'ready' ||
        r.state === 'quoted' ||
        r.state === 'submitting' ||
        r.state === 'pending' ||
        r.state === 'unknown' ||
        (r.state === 'draft' && r.age < 1200)),
  );
  if (atLimit(active, key, 1, 1, 3))
    return 'There’s already an open table request. Finish it or cancel your draft before starting another.';
}

export async function manualTable(c: PoolClient, id: string) {
  await c.query("UPDATE bot_booking_attempts SET manual=true WHERE phase='request' AND action_id=$1", [id]);
}

// Parse the canonical server-built request a second time before provider
// access. Malformed, oversized or ambiguous requests never leave the app.
function tableTime(request: string) {
  const match =
    /^[^·]+ · [1-8] people · (\d{4}-\d\d-\d\d) at ([01]\d:[0-5]\d|2[0-3]:[0-5]\d)(?: · [^·]+)?$/.exec(
      request,
    );
  const value = match ? Date.parse(match[1] + 'T' + match[2] + ':00Z') : NaN;
  if (!Number.isFinite(value))
    throw new PublicError('Check the table request. The party limit is eight.', 409);
  // Compare venue-local wall times in the same clock domain, without
  // converting booking dates to this Mac's timezone.
  return value;
}

export async function claimTable(c: PoolClient, input: ActionRequest, phase: 'quote' | 'submit') {
  if (input.kind !== 'restaurant') return;
  const time = tableTime(input.request);
  const rows = await recent(c);
  const key = rows.find((r) => r.phase === 'request' && r.action_id === input.id && !r.manual);
  if (!key) throw new PublicError('Start a fresh table request in the chat.', 409);
  if (phase === 'quote') {
    const quotes = rows.filter((r) => r.phase === 'quote' && r.age < hour);
    if (quotes.some((r) => r.action_id === key.action_id && r.age < 60) || atLimit(quotes, key, 5, 8, 10))
      throw new PublicError('Table checks are limited. Wait at least a minute before trying again.', 429);
    await charge(c, key, phase);
    return;
  }
  const submitted = rows.filter((r) => r.phase === 'submit' && r.age < day);
  if (
    rows.some(
      (r) =>
        r.phase === 'submit' && (r.state === 'submitting' || r.state === 'unknown' || r.state === 'pending'),
    )
  )
    throw new PublicError('An earlier table request still needs verification. Check its status first.', 409);
  if (atLimit(submitted, key, 1, 1, 3) || submitted.some((r) => r.age < hour))
    throw new PublicError(
      'Table booking limit reached. One attempt per person and chat in 24 hours. The account allows one per hour and three per day.',
      429,
    );
  if (
    submitted.some(
      (r) =>
        !r.slot || Math.abs(time - open<number>('booking-time:' + r.action_id, r.slot)) < 2 * hour * 1000,
    )
  )
    throw new PublicError(
      'Another table request falls within two hours of this time. Check the existing booking first.',
      409,
    );
  await charge(c, key, phase, time);
}
