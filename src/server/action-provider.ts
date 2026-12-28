import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { createEmailTables } from './email-tables';
import { createPhoneTables } from './phone-tables';
import { createOpenTable } from './opentable';
import { createBrowserTables } from './browser-tables';

// Only the private dashboard may authorize a commit. The caller must durably
// claim the action ID before calling commit once. An ambiguous result is a
// reason to check status, never to resubmit a booking or charge.
const kind = z.enum(['restaurant', 'flight', 'stay', 'purchase']);
const key = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/);
const text = (limit: number) =>
  z
    .string()
    .min(1)
    .max(limit)
    .refine((s) => !!s.trim() && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(s));
const money = z.string().regex(/^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const request = z.object({ id: key, kind, request: text(1200) });
const price = z.strictObject({
  id: key,
  summary: text(640),
  total: money,
  currency,
  expiresAt: z.iso.datetime({ offset: true }),
  terms: text(960),
  provider: z.enum(['opentable', 'venue-email', 'phone']).optional(),
  test: z.boolean().optional(),
});
const result = z.object({
  status: z.enum(['confirmed', 'pending', 'failed', 'unknown']),
  reference: key.optional(),
  test: z.boolean().optional(),
});

export type ActionKind = z.infer<typeof kind>;
export type ActionRequest = z.infer<typeof request>;
export type ActionQuote = z.infer<typeof price>;
export type ActionResult = z.infer<typeof result>;
export type ContactChannel = 'venue-email' | 'phone';
export type ActionProvider = {
  channel?: ContactChannel;
  quote(input: ActionRequest): Promise<ActionQuote>;
  commit(input: ActionRequest, quote: ActionQuote): Promise<ActionResult>;
  status(
    input: ActionRequest,
    quote?: ActionQuote,
    reference?: string,
    watchAfterMs?: number,
  ): Promise<ActionResult>;
};

// Apply the same receipt rules to every connector, including status lookups.
// A live claim must carry a valid reference for a live quote.
export function verifiedResult(quote: ActionQuote | undefined, raw: unknown): ActionResult {
  const parsed = result.safeParse(raw);
  if (
    !quote ||
    !parsed.success ||
    !!parsed.data.test !== !!quote.test ||
    (parsed.data.status === 'confirmed' && !parsed.data.reference)
  )
    return { status: 'unknown' };
  return parsed.data;
}

function sign(secret: string, ...parts: string[]) {
  return createHmac('sha256', secret).update(parts.join('.')).digest('hex');
}

function matches(actual: string, expected: string) {
  const data = Buffer.from(actual);
  return data.length === Buffer.byteLength(expected) && timingSafeEqual(data, Buffer.from(expected));
}

// Bind every displayed field to its original request, account and provider.
// PostgreSQL jsonb can reorder keys, so parse to the fixed schema first.
export function bind(secret: string, context: string, api: ActionProvider): ActionProvider {
  function seal(input: ActionRequest, quote: ActionQuote) {
    const proof = sign(secret, 'igbot-quote-v1', JSON.stringify([context, input, quote]));
    return { ...quote, id: Buffer.from(quote.id).toString('base64url') + '.' + proof };
  }
  function unpack(input: ActionRequest, held: ActionQuote) {
    if (!/^[\w-]{1,171}\.[0-9a-f]{64}$/.test(held.id)) throw Error();
    const id = Buffer.from(held.id.split('.')[0], 'base64url').toString();
    const original = price.parse({ ...held, id });
    if (!matches(held.id, seal(input, original).id)) throw Error();
    return original;
  }
  return {
    async quote(raw) {
      try {
        const input = request.parse(raw);
        const quote = price.parse(await api.quote(input));
        if (Date.parse(quote.expiresAt) <= Date.now()) throw Error();
        return seal(input, quote);
      } catch {
        // Never expose vendor errors, credentials or passenger details.
        throw Error('No verified quote available.');
      }
    },
    async commit(raw, held) {
      const input = request.safeParse(raw);
      if (!input.success) return { status: 'failed' };
      let quote;
      try {
        quote = unpack(input.data, held);
        if (Date.parse(quote.expiresAt) <= Date.now()) return { status: 'failed' };
      } catch {
        return { status: 'failed' };
      }
      try {
        return await api.commit(input.data, quote);
      } catch {
        return { status: 'unknown' };
      }
    },
    async status(raw, held, reference, watchAfterMs) {
      try {
        const input = request.parse(raw);
        return await api.status(input, held && unpack(input, held), reference, watchAfterMs);
      } catch {
        return { status: 'unknown' };
      }
    },
  };
}

async function read(response: Response, limit: number) {
  if (!response.ok || !response.body || !response.headers.get('content-type')?.match(/^application\/json\b/i))
    throw Error();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    limit -= value.byteLength;
    if (limit < 0) {
      await reader.cancel();
      throw Error();
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

// Merchant contract. The authenticated merchant owns the buyer profile,
// stock, pricing, expiry and durable deduplication by action ID. A quote is
// read-only. The merchant must never substitute an item or change the terms.
function merchant(url: URL, secret: string): ActionProvider {
  const base = url.href.replace(/\/$/, '');
  async function call(op: 'quote' | 'commit' | 'status', input: ActionRequest, quote?: ActionQuote) {
    const { id, kind } = input;
    const body = JSON.stringify({
      id,
      kind,
      ...(op === 'quote' ? { request: input.request } : op === 'commit' ? { quote } : { quoteId: quote?.id }),
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomUUID();
    const response = await fetch(base + '/' + op, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Idempotency-Key': 'igbot-' + op + '-' + id,
        'X-IGbot-Timestamp': timestamp,
        'X-IGbot-Nonce': nonce,
        'X-IGbot-Signature': 'v1=' + sign(secret, op, timestamp, nonce, body),
      },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(op === 'commit' ? 30000 : 12000),
      body,
    });
    const raw = await read(response, 16384);
    const signature = response.headers.get('X-IGbot-Signature') ?? '';
    if (!matches(signature, 'v1=' + sign(secret, 'response', op, timestamp, nonce, raw))) throw Error();
    const data = JSON.parse(raw);
    if (data?.id !== id || data.kind !== kind) throw Error();
    return data;
  }
  async function outcome(op: 'status' | 'commit', input: ActionRequest, quote?: ActionQuote) {
    const response = result.parse(await call(op, input, quote));
    if (response.status === 'confirmed' && !response.reference) throw Error();
    if (quote && !!response.test !== !!quote.test) throw Error();
    return response;
  }
  return bind(secret, base, {
    async quote(input) {
      const quote = (await call('quote', input)).quote;
      if (quote?.provider !== undefined) throw Error();
      return quote;
    },
    commit: (input, quote) => outcome('commit', input, quote),
    status: (input, quote) => outcome('status', input, quote),
  });
}

// A single preconfigured adult. Passenger details are never collected in
// chat, sent to the language model or included in a merchant quote request.
const traveller = z.strictObject({
  given_name: text(80),
  family_name: text(80),
  born_on: z.iso.date(),
  title: z.enum(['mr', 'ms', 'mrs', 'miss', 'dr']),
  gender: z.enum(['m', 'f']),
  email: z.email(),
  phone_number: z.string().regex(/^\+[1-9]\d{6,14}$/),
});
const condition = z
  .object({
    allowed: z.boolean(),
    penalty_amount: money.nullish(),
    penalty_currency: currency.nullish(),
  })
  .nullish();
const airport = z.object({ iata_code: z.string().regex(/^[A-Z]{3}$/) });
const point = z.iso.datetime({ local: true });
const segment = z.object({
  origin: airport,
  destination: airport,
  departing_at: point,
  arriving_at: point,
  operating_carrier: z.object({ name: text(100) }),
  marketing_carrier: z.object({ iata_code: key }),
  marketing_carrier_flight_number: key,
  stops: z.array(z.unknown()).max(0),
  passengers: z.tuple([
    z.object({
      cabin_class: z.literal('economy'),
      cabin_class_marketing_name: text(80).nullish(),
      baggages: z.array(z.object({ type: key, quantity: z.number().int().nonnegative() })).nullish(),
    }),
  ]),
});
const offerId = z.string().regex(/^off_[a-zA-Z0-9_-]{1,100}$/);
const offer = z.object({
  id: offerId,
  live_mode: z.boolean(),
  expires_at: z.iso.datetime({ offset: true }),
  total_amount: money,
  total_currency: currency,
  partial: z.literal(false).optional(),
  passenger_identity_documents_required: z.literal(false),
  slices: z
    .array(z.object({ segments: z.tuple([segment]) }))
    .min(1)
    .max(2),
  passengers: z.tuple([z.object({ id: key })]),
  conditions: z.object({ refund_before_departure: condition, change_before_departure: condition }),
});

// Exact format from prepareAction. A budget, preferred departure time or
// other constraint must never be silently stripped during a flight search.
const itineraryPattern =
  /^([A-Z]{3}) to ([A-Z]{3}) on (\d{4}-\d{2}-\d{2})(?: return (\d{4}-\d{2}-\d{2}))? · 1 adult$/;
function route(input: ActionRequest) {
  const match = itineraryPattern.exec(input.request);
  if (input.kind !== 'flight' || !match) throw Error();
  const [, origin, destination, departure_date, back] = match;
  if (
    origin === destination ||
    !z.iso.date().safeParse(departure_date).success ||
    (back && (!z.iso.date().safeParse(back).success || back <= departure_date))
  )
    throw Error();
  const slices = [{ origin, destination, departure_date }];
  if (back) slices.push({ origin: destination, destination: origin, departure_date: back });
  return slices;
}

function policy(c: z.infer<typeof condition>) {
  if (!c) return 'check with airline';
  if (!c.allowed) return 'not allowed';
  return c.penalty_amount && c.penalty_currency
    ? 'fee ' + c.penalty_currency + ' ' + c.penalty_amount
    : 'check fees';
}

// https://duffel.com/docs/guides/getting-started-with-flights
// https://duffel.com/docs/api/overview/response-handling
function flights(token: string, passenger: z.infer<typeof traveller>, live: boolean): ActionProvider {
  const mode = live ? {} : { test: true };
  async function call(path: string, data?: object) {
    return fetch('https://api.duffel.com/air/' + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        'Duffel-Version': 'v2',
        Accept: 'application/json',
        'Accept-Encoding': 'gzip',
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: data && JSON.stringify({ data }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(path === 'orders' ? 130000 : 15000),
    });
  }
  async function get(path: string, data?: object): Promise<unknown> {
    return JSON.parse(await read(await call(path, data), 2_000_000)).data;
  }
  async function refresh(input: ActionRequest, id: string) {
    const itinerary = route(input);
    const current = offer.parse(await get('offers/' + offerId.parse(id)));
    if (current.id !== id || current.live_mode !== live || current.slices.length !== itinerary.length)
      throw Error();
    const legs = current.slices.map(({ segments: [s] }, index) => {
      const leg = itinerary[index];
      if (
        leg.origin !== s.origin.iata_code ||
        leg.destination !== s.destination.iata_code ||
        leg.departure_date !== s.departing_at.slice(0, 10)
      )
        throw Error();
      const seat = s.passengers[0];
      const bags = seat.baggages?.map((b) => b.quantity + ' ' + b.type).join(', ');
      return [
        s.marketing_carrier.iata_code + s.marketing_carrier_flight_number,
        'operated by ' + s.operating_carrier.name,
        leg.origin +
          ' ' +
          s.departing_at.replace('T', ' ') +
          ' → ' +
          leg.destination +
          ' ' +
          s.arriving_at.replace('T', ' '),
        seat.cabin_class_marketing_name || 'Economy',
        bags || 'check bag allowance',
      ].join(' · ');
    });
    const quote = price.parse({
      id,
      summary: (live ? '' : 'TEST · ') + legs.join(' / '),
      total: current.total_amount,
      currency: current.total_currency,
      expiresAt: current.expires_at,
      terms: [
        'One saved adult. Local airport times. Pay now from Duffel balance.',
        'Refund before departure: ' + policy(current.conditions.refund_before_departure) + '.',
        'Changes before departure: ' + policy(current.conditions.change_before_departure) + '.',
      ].join(' '),
      ...mode,
    });
    return { quote, passengerId: current.passengers[0].id };
  }
  function outcome(input: ActionRequest, quote: ActionQuote, data: unknown): ActionResult {
    const order = z
      .object({
        live_mode: z.literal(live),
        offer_id: z.literal(quote.id),
        total_amount: z.literal(quote.total),
        total_currency: z.literal(quote.currency),
        metadata: z.object({ igbot_action: z.literal(input.id) }),
        payment_status: z.object({ awaiting_payment: z.boolean(), paid_at: z.string().nullish() }),
        booking_reference: key.nullish(),
        cancelled_at: z.null().optional(),
      })
      .parse(data);
    if (!order.booking_reference || order.payment_status.awaiting_payment || !order.payment_status.paid_at)
      return { status: 'pending', ...mode };
    return { status: 'confirmed', reference: order.booking_reference, ...mode };
  }
  async function existing(input: ActionRequest, quote: ActionQuote) {
    const orders = z
      .array(z.unknown())
      .max(1)
      .parse(await get('orders?offer_id=' + offerId.parse(quote.id)));
    return orders.length ? outcome(input, quote, orders[0]) : undefined;
  }
  return bind(token, 'duffel:' + JSON.stringify(passenger), {
    async quote(input) {
      const search = z.object({ id: key, live_mode: z.literal(live) }).parse(
        await get('offer_requests?return_offers=false&supplier_timeout=7500', {
          slices: route(input),
          passengers: [{ type: 'adult' }],
          max_connections: 0,
          include_split_ticket: false,
          cabin_class: 'economy',
        }),
      );
      const offers = z
        .array(z.object({ id: offerId }))
        .min(1)
        .parse(
          await get('offers?offer_request_id=' + search.id + '&max_connections=0&sort=total_amount&limit=1'),
        );
      return (await refresh(input, offers[0].id)).quote;
    },
    async commit(input, quote) {
      // Duffel order creation cannot safely be retried. Look for a previous
      // order and then reprice the exact offer before the one permitted POST.
      const found = await existing(input, quote);
      if (found) return found;
      const current = await refresh(input, quote.id);
      if (
        Date.parse(quote.expiresAt) <= Date.now() ||
        JSON.stringify(quote) !== JSON.stringify(current.quote)
      )
        return { status: 'failed', ...mode };
      const response = await call('orders', {
        type: 'instant',
        metadata: { igbot_action: input.id },
        selected_offers: [quote.id],
        payments: [{ type: 'balance', amount: quote.total, currency: quote.currency }],
        passengers: [{ id: current.passengerId, ...passenger }],
      });
      if (response.status === 202) return { status: 'pending', ...mode };
      if ([400, 401, 403, 422].includes(response.status)) return { status: 'failed', ...mode };
      if (response.status !== 201) return { status: 'unknown', ...mode };
      return outcome(input, quote, JSON.parse(await read(response, 2_000_000)).data);
    },
    async status(input, quote) {
      if (!quote) return { status: 'unknown', ...mode };
      return (await existing(input, quote)) ?? { status: 'unknown', ...mode };
    },
  });
}

// Configuration is read on the server only. The URL and passenger profile
// never come from an AI response, chat message, or browser request.
function contactProvider(channel: ContactChannel, details?: string) {
  const api = channel === 'venue-email' ? createEmailTables(bind, details) : createPhoneTables(bind, details);
  return api && { ...api, channel };
}

export function createActionProvider(
  forKind?: ActionKind,
  details?: string,
  selected?: ContactChannel,
): ActionProvider | undefined {
  // A request is bound to one channel before approval. On later status checks
  // the original deadline may have passed, but we still need the same adapter.
  if (selected) return forKind === 'restaurant' ? contactProvider(selected) : undefined;
  const {
    IGBOT_ACTION_URL,
    IGBOT_ACTION_SECRET,
    DUFFEL_ACCESS_TOKEN: token,
    IGBOT_DUFFEL_TRAVELLER,
    IGBOT_DUFFEL_LIVE,
  } = process.env;
  const url = IGBOT_ACTION_URL && URL.parse(IGBOT_ACTION_URL);
  const general =
    url &&
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    IGBOT_ACTION_SECRET &&
    IGBOT_ACTION_SECRET.trim().length >= 32
      ? merchant(url, IGBOT_ACTION_SECRET)
      : undefined;
  let air: ActionProvider | undefined;
  const live = IGBOT_DUFFEL_LIVE === '1';
  if (token?.startsWith(live ? 'duffel_live_' : 'duffel_test_') && IGBOT_DUFFEL_TRAVELLER) {
    try {
      const person = traveller.parse(JSON.parse(IGBOT_DUFFEL_TRAVELLER));
      const today = new Date();
      today.setUTCFullYear(today.getUTCFullYear() - 18);
      if (person.born_on <= today.toISOString().slice(0, 10) && (!details || itineraryPattern.test(details)))
        air = flights(token, person, live);
    } catch {
      // Invalid private settings disable this connector.
    }
  }
  const table =
    (!forKind || forKind === 'restaurant') &&
    (createOpenTable(bind, details) ?? createBrowserTables(bind, details));
  const select = (kind: ActionKind) =>
    (kind === 'flight' && air) || (kind === 'restaurant' && table) || general;
  const outreach = () => contactProvider('venue-email', details) ?? contactProvider('phone', details);
  if (forKind) return select(forKind) ?? (forKind === 'restaurant' ? outreach() : undefined);
  if (!air && !table) return general ?? outreach();
  if (!general && !table) return air;
  return {
    quote: (input) => select(input.kind)!.quote(input),
    commit: (input, quote) => select(input.kind)!.commit(input, quote),
    status: (input, quote, reference, since) => select(input.kind)!.status(input, quote, reference, since),
  };
}
