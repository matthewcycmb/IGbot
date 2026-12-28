// An approval authorizes one fixed message to one directory-listed restaurant.
// A Gmail receipt proves dispatch only. Checking that thread requires a
// separate operator opt-in stored on the server for this action.
import { createHash, randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { localZone } from '../zone';
import type { ActionProvider, ActionRequest, bind as bindQuote } from './action-provider';
import { connectorEnv } from './connector-config';
import { emailAllowed, resolveRestaurant } from './reservation-directory';
import { toolBinding } from './tool-connectors';

const exact =
  /^([^·\p{Cc}\p{Cf}]{1,180}) · ([1-8]) people · (\d{4}-\d\d-\d\d) at ([01]\d:[0-5]\d|2[0-3]:[0-5]\d)$/u;
const terms =
  'Sends one reservation request from your connected Gmail. The restaurant will see your sender address and display name. No payment is authorized. The restaurant must confirm the table. Only if you tick the separate monitoring checkbox will Hugo check for a reply in this email thread.';
const base = 'https://backend.composio.dev/api/v3';
const sendEndpoint = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const receipt = z.object({
  status: z.union([z.literal(200), z.literal(201)]),
  successful: z.literal(true).optional(),
  error: z.null().optional(),
  data: z.object({
    id: z.string().regex(/^[0-9a-f]{1,64}$/),
    error: z.null().optional(),
    labelIds: z
      .array(z.string())
      .refine((labels) => labels.includes('SENT') && !labels.includes('DRAFT'))
      .optional(),
  }),
});

function details(request: string) {
  const match = exact.exec(request);
  if (!match || match[1].trim() !== match[1] || !z.iso.date().safeParse(match[3]).success) return;
  const [, place, count, day, time] = match;
  return { place, count, day, time };
}

// Stable even after the venue's booking window closes, so the private review
// can match a subsequent reply without re-opening the submission window.
export function reservationSubject(input: ActionRequest): string {
  const slot = details(input.request);
  if (!slot || input.kind !== 'restaurant') throw Error('Invalid table request');
  const code = createHash('sha256')
    .update('hugo-table-email:' + input.id)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();
  return 'Table for ' + slot.count + ' on ' + slot.day + ' at ' + slot.time + ' [Hugo ' + code + ']';
}

function message(input: ActionRequest, forReply = false) {
  const slot = details(input.request);
  if (!slot || input.kind !== 'restaurant') return;
  const { place, count, day, time } = slot;
  const venue = resolveRestaurant(place);
  if (
    !venue?.email ||
    !z.email().max(254).safeParse(venue.email).success ||
    (!forReply && !emailAllowed(place, day, time))
  )
    return;
  const zone = localZone('America/Vancouver', day + 'T12:00:00Z');
  const at = Temporal.ZonedDateTime.from(day + 'T' + time + '[' + zone + ']', {
    disambiguation: 'reject',
  }).epochMilliseconds;
  if (at <= Date.now()) return;
  const subject = reservationSubject(input);
  const body =
    'Hi, could you reserve a table for ' +
    count +
    ' at ' +
    venue.name +
    ' (' +
    venue.address +
    ') on ' +
    day +
    ' at ' +
    time +
    ' Vancouver time? Please only book that exact time if no deposit, booking fee, minimum spend, cancellation fee or other charge applies. If unavailable, please let me know. If booked, please reply in plain text without a signature or quoted text. Your entire reply should be Confirmed ' +
    day +
    ' ' +
    time +
    ' for ' +
    count;
  return {
    to: venue.email,
    subject,
    body,
    at,
    summary: 'To: ' + venue.email + ' · Subject: ' + subject + ' · Message: ' + body,
  };
}

function rawMessage(mail: NonNullable<ReturnType<typeof message>>) {
  // Fixed ASCII subject and single validated recipient. Only Gmail supplies
  // the sender identity, and no reply-to, attachments or extra headers apply.
  const mime = [
    'To: ' + mail.to,
    'Subject: ' + mail.subject,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(mail.body)
      .toString('base64')
      .match(/.{1,76}/g)!
      .join('\r\n'),
  ].join('\r\n');
  return Buffer.from(mime).toString('base64url');
}

// https://docs.composio.dev/reference/v3/api-reference/tools/postToolsExecuteProxy
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send
async function call(key: string, path: string, body?: object): Promise<unknown> {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok || !res.headers.get('content-type')?.match(/^application\/json\b/i)) throw Error();
  return res.json();
}

export function createEmailTables(bind: typeof bindQuote, request?: string): ActionProvider | undefined {
  if (process.env.IGBOT_TABLE_EMAIL !== '1') return;
  const binding = toolBinding('email');
  const {
    COMPOSIO_API_KEY: key,
    IGBOT_COMPOSIO_USER_ID: owner,
    IGBOT_GMAIL_ACCOUNT_ID: account,
  } = connectorEnv();
  if (!binding || !key || !owner || !account || toolBinding('email') !== binding) return;
  const current = () => process.env.IGBOT_TABLE_EMAIL === '1' && toolBinding('email') === binding;
  if (request !== undefined && !message({ id: 'preview', kind: 'restaurant', request })) return;
  const live = z.object({
    id: z.literal(account),
    user_id: z.literal(owner),
    toolkit: z.object({ slug: z.literal('gmail') }),
    status: z.literal('ACTIVE'),
    is_disabled: z.literal(false),
    auth_config: z.object({ is_disabled: z.literal(false).optional() }).optional(),
    experimental: z.object({ account_type: z.literal('PRIVATE').optional() }).optional(),
  });
  // reviewAction durably claims the action before dispatch. Also reject
  // duplicate calls on this instance without issuing a second HTTP request.
  const attempted = new Set<string>();
  return bind(key, 'venue-email:v1:' + binding, {
    async quote(input) {
      const mail = message(input);
      if (!current() || !mail) throw Error('No eligible venue');
      return {
        id: randomUUID(),
        provider: 'venue-email',
        summary: mail.summary,
        terms,
        total: '0.00',
        currency: 'CAD',
        expiresAt: new Date(Math.min(mail.at, Date.now() + 300_000)).toISOString(),
      };
    },
    async commit(input, quote) {
      if (attempted.has(input.id)) return { status: 'unknown' };
      let dispatched = false;
      try {
        const valid = () => current() && Date.parse(quote.expiresAt) > Date.now();
        if (
          !valid() ||
          quote.provider !== 'venue-email' ||
          quote.test ||
          quote.terms !== terms ||
          message(input)?.summary !== quote.summary
        )
          return { status: 'failed' };
        attempted.add(input.id);
        live.parse(await call(key, '/connected_accounts/' + account));
        const mail = message(input);
        if (!valid() || !mail || mail.summary !== quote.summary) return { status: 'failed' };
        const body = {
          connected_account_id: account,
          user_id: owner,
          method: 'POST',
          endpoint: sendEndpoint,
          body: { raw: rawMessage(mail) },
        };
        dispatched = true;
        const result = receipt.parse(await call(key, '/tools/execute/proxy', body));
        return { status: 'pending', reference: 'gmail-' + result.data.id };
      } catch {
        return { status: dispatched ? 'unknown' : 'failed' };
      }
    },
    async status(input, quote, reference, watchAfterMs) {
      if (
        input.kind !== 'restaurant' ||
        quote?.provider !== 'venue-email' ||
        !reference ||
        !/^gmail-[0-9a-f]{1,64}$/.test(reference)
      )
        return { status: 'unknown' };
      const pending = { status: 'pending' as const, reference };
      if (
        !watchAfterMs ||
        !Number.isSafeInteger(watchAfterMs) ||
        watchAfterMs < Date.now() - 86400000 ||
        watchAfterMs > Date.now() ||
        watchAfterMs > Date.parse(quote.expiresAt) ||
        !current() ||
        quote.test ||
        quote.terms !== terms ||
        message(input, true)?.summary !== quote.summary
      )
        return pending;
      try {
        live.parse(await call(key, '/connected_accounts/' + account));
        const { checkVenueReply } = await import('./venue-reply');
        if (!current()) return pending;
        return await checkVenueReply(input, reference, watchAfterMs);
      } catch {
        return pending;
      }
    },
  });
}
