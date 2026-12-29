// OpenTable Consumer API v2. Restrict the pilot to Canadian restaurants,
// regular indoor tables and bookings without cards, fees or experiences.
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import type { bind as bindQuote, ActionProvider, ActionRequest } from './action-provider';

const diner = z.strictObject({
  first_name: z.string().trim().min(1).max(64),
  last_name: z.string().trim().min(1).max(64),
  email_address: z.email(),
  phone: z.strictObject({
    country_code: z.enum(['CA', 'US']),
    number: z.string().regex(/^\d{10}$/),
    phone_type: z.literal('mobile'),
  }),
});
const restaurantId = z.number().int().positive();
const places = z.record(z.string().trim().min(1), restaurantId);
const policies = z.object({
  Policies: z.array(z.object({ Type: z.literal('General'), Message: z.string().trim().min(1) })).nonempty(),
});
const area = z.object({
  id: restaurantId,
  environment: z.literal('Indoor'),
  attributes: z.array(z.string()),
});
const availability = z.object({
  rid: restaurantId,
  party_size: z.number(),
  times_available: z.array(
    z.object({
      time: z.string(),
      availability_types: z.array(
        z.object({
          type: z.string(),
          cancellationPolicy: z.unknown().optional(),
          cancellation_policy: z.unknown().optional(),
          diningArea: z.unknown().optional(),
          dining_area: z.unknown().optional(),
        }),
      ),
    }),
  ),
});

async function json(
  url: string,
  auth: string,
  body?: object,
  requestId?: string,
  method = body ? 'POST' : 'GET',
) {
  const res = await fetch(url, {
    method,
    headers: {
      Accept: 'application/json',
      Authorization: auth,
      'Content-Type': 'application/json',
      ...(requestId ? { 'X-Request-Id': requestId } : {}),
    },
    body: body && JSON.stringify(body),
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) throw Error();
  if (method === 'DELETE') return;
  return (await res.json()) as unknown;
}

// Keep read-only availability independent of the operator's diner data.
function provider() {
  const {
    OPENTABLE_CLIENT_ID: client,
    OPENTABLE_CLIENT_SECRET: secret,
    IGBOT_OPENTABLE_LIVE,
    IGBOT_OPENTABLE_RESTAURANTS,
  } = process.env;
  if (!client || !secret || !IGBOT_OPENTABLE_RESTAURANTS) return;
  let restaurants: z.infer<typeof places>;
  try {
    restaurants = places.parse(JSON.parse(IGBOT_OPENTABLE_RESTAURANTS));
    if (!Object.keys(restaurants).length) return;
  } catch {
    return;
  }
  const test = IGBOT_OPENTABLE_LIVE !== '1';
  const base = test ? 'https://platform.otqa.com/v2' : 'https://platform.opentable.com/v2';
  const oauth = test ? 'https://oauth-pp.opentable.com' : 'https://oauth.opentable.com';
  const basic = 'Basic ' + Buffer.from(client + ':' + secret).toString('base64');

  async function search(rid: number, count: string, at: string) {
    const token = await json(oauth + '/api/v2/oauth/token?grant_type=client_credentials', basic);
    const auth = 'Bearer ' + z.object({ access_token: z.string().min(1) }).parse(token).access_token;
    const params = new URLSearchParams({
      start_date_time: at,
      party_size: count,
      require_attributes: 'default',
      include_credit_card_results: 'false',
      include_experiences: 'false',
    });
    const slots = json(base + '/availability/' + rid + '?' + params, auth).then((v) => availability.parse(v));
    return { auth, slots };
  }
  return { base, client, secret, restaurants, test, search };
}

function indoorTable(slots: z.infer<typeof availability>, rid: number, n: number, at: string) {
  if (slots.rid !== rid || slots.party_size !== n) throw Error();
  const standard = slots.times_available
    .find((v) => v.time === at)
    ?.availability_types.find((v) => v.type === 'Standard');
  if (!standard) throw Error();
  // The docs use snake_case and the sample response uses camelCase.
  const cancellation = [standard.cancellation_policy, standard.cancellationPolicy].filter(
    (v) => v !== undefined,
  );
  if (cancellation.length !== 1 || !z.strictObject({}).safeParse(cancellation[0]).success) throw Error();
  const room = z
    .array(z.unknown())
    .parse(standard.diningArea ?? standard.dining_area)
    .map((v) => area.safeParse(v).data)
    .find((v) => v?.attributes.includes('default'));
  if (!room) throw Error();
  return room;
}

export function liveOpenTableSearch() {
  const source = provider();
  if (!source || source.test) return;
  return {
    venues: Object.keys(source.restaurants),
    async available(name: string, party: number, at: string) {
      if (
        !Object.hasOwn(source.restaurants, name) ||
        !Number.isInteger(party) ||
        party < 1 ||
        party > 20 ||
        !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):(?:00|15|30|45)$/.test(at)
      )
        return false;
      const rid = source.restaurants[name];
      const { slots } = await source.search(rid, String(party), at);
      return !!indoorTable(await slots, rid, party, at);
    },
  };
}

export function createOpenTable(bind: typeof bindQuote, request?: string): ActionProvider | undefined {
  const source = provider();
  if (!source || !process.env.IGBOT_OPENTABLE_DINER) return;
  const { base, client, secret, restaurants, test, search } = source;
  let guest: z.infer<typeof diner>;
  try {
    guest = diner.parse(JSON.parse(process.env.IGBOT_OPENTABLE_DINER));
  } catch {
    return;
  }
  const exact =
    /^([^·]+?) · ([1-9]\d?) (?:person|people|guests) · (\d{4}-\d{2}-\d{2}) at ((?:[01]\d|2[0-3]):(?:00|15|30|45))$/;
  if (request && (!exact.test(request) || !Object.hasOwn(restaurants, request.split(' · ')[0]))) return;
  async function check(input: ActionRequest) {
    const match = exact.exec(input.request);
    if (input.kind !== 'restaurant' || !match) throw Error();
    const [, name, count, day, time] = match;
    if (!Object.hasOwn(restaurants, name) || !z.iso.date().safeParse(day).success) throw Error();
    const rid = restaurants[name],
      n = Number(count),
      at = day + 'T' + time;
    const session = await search(rid, count, at);
    const { auth } = session;
    const [slots, rules] = await Promise.all([
      session.slots,
      json(
        base + '/booking-policies/' + [rid, day, time, count].join('/') + '?dinerContext=details',
        auth,
      ).then((v) => policies.parse(v)),
    ]);
    const room = indoorTable(slots, rid, n, at);
    const terms = rules.Policies.map((v) => v.Message)
      .join(' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!terms || /[<>$]|\b(?:fee|fees|deposit|charge|prepay\w*|credit card|minimum spend)\b/i.test(terms))
      throw Error();
    return { auth, rid, at, n, room: room.id, terms, id: 'ot-' + rid + '-' + room.id };
  }

  return bind(secret, JSON.stringify([base, client, guest, restaurants]), {
    async quote(input) {
      const { id, terms } = await check(input);
      return {
        id,
        terms,
        provider: 'opentable',
        test,
        summary: input.request + ' · standard indoor table · restaurant local time · pay at restaurant',
        total: '0.00',
        currency: 'CAD',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      };
    },
    async commit(input, quote) {
      if (quote.provider !== 'opentable') return { status: 'failed', test };
      let booking;
      try {
        booking = await check(input);
      } catch {
        return { status: 'failed', test };
      }
      const { auth, rid, at, n, room, terms, id } = booking;
      const expired = () => Date.parse(quote.expiresAt) <= Date.now();
      if (id !== quote.id || terms !== quote.terms || expired()) return { status: 'failed', test };
      const url = base + '/booking/' + rid;
      const table = { reservation_attribute: 'default', dining_area_id: room, environment: 'Indoor' };
      let token: string | undefined,
        submitted = false;
      try {
        const hold = z
          .object({
            reservation_token: z.string().regex(/^[\w.-]{3,4096}$/),
            payment_method: z.unknown().optional(),
            paymentMethod: z.unknown().optional(),
          })
          .parse(
            await json(url + '/slot_locks', auth, { ...table, party_size: n, date_time: at }, randomUUID()),
          );
        token = hold.reservation_token;
        if (hold.payment_method != null || hold.paymentMethod != null || expired())
          return { status: 'failed', test };
        // Preserve the same request ID across restarts for this action.
        const requestId = createHash('sha256')
          .update('igbot-ot:' + input.id)
          .digest('hex')
          .slice(0, 32)
          .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-4$3-8$4-$5');
        submitted = true;
        const result = await json(
          url + '/reservations',
          auth,
          { ...guest, ...table, dining_area_id: String(room), reservation_token: token },
          requestId,
        );
        const receipt = z
          .object({
            confirmation_number: restaurantId,
            date_time: z.literal(at),
            party_size: z.literal(n),
            post_booking_required_action: z.literal('None'),
            payment: z.nullish(z.never()),
          })
          .parse(result);
        return { status: 'confirmed', reference: rid + '-' + receipt.confirmation_number, test };
      } catch {
        return { status: submitted ? 'unknown' : 'failed', test };
      } finally {
        if (!submitted && token)
          await json(url + '/slot_locks/' + token, auth, undefined, undefined, 'DELETE').catch(() => {});
      }
    },
    // OpenTable lookup requires a confirmation number. If the response is
    // lost, the operator must check with the restaurant before doing anything.
    async status() {
      return { status: 'unknown', test };
    },
  });
}
