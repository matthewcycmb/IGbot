import { createHash, createHmac } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { salonVenues } from './salon-venues';
import { calendarCooldown, CalendarLimited } from './public-calendar-guard';
import { bookingReference } from './salon-types';
import type { SalonContact, SalonReceipt, SalonSlot, SalonVenue, SalonWindow } from './salon-types';

const instant = z.iso.datetime({ offset: true });
const id = z.string().regex(/^[\w-]{1,64}$/);
const tokenStatus = z.object({ merchant_id: id, scopes: z.array(z.string()) });
const denied = z.strictObject({
  errors: z
    .array(
      z.object({
        category: z.literal('AUTHENTICATION_ERROR'),
        code: z.enum(['FORBIDDEN', 'INSUFFICIENT_SCOPES']),
      }),
    )
    .nonempty(),
});
class SquarePermissionDenied extends Error {}
const segment = z.object({
  duration_minutes: z.int(),
  team_member_id: id,
  service_variation_id: id,
  service_variation_version: z.int().positive(),
  any_team_member: z.literal(false).optional(),
});
const appointment = z.object({
  start_at: instant,
  location_id: id,
  appointment_segments: z.array(segment).length(1),
  location_type: z.literal('BUSINESS_LOCATION').optional(),
});
const accepted = appointment.extend({
  id: id.refine(bookingReference),
  status: z.literal('ACCEPTED'),
  customer_id: id,
});
const zeroFee = z.object({ currency: z.string(), amount: z.literal(0).optional() });
const feePolicy = z.object({
  cancellation_policy: z.literal('CUSTOM_POLICY'),
  cancellation_policy_text: z
    .enum(['', 'No cancellation fee.', 'No cancellation or no-show fee.'])
    .optional(),
  cancellation_fee_money: zeroFee.optional(),
});
const object = z.object({
  id,
  type: z.string(),
  is_deleted: z.literal(false).optional(),
  present_at_all_locations: z.boolean().optional(),
  present_at_location_ids: z.array(id).optional(),
  absent_at_location_ids: z.array(id).optional(),
});
const item = object.extend({
  type: z.literal('ITEM'),
  item_data: z.object({
    name: z.string().regex(/^(?:standard )?hair ?cut$/i),
    product_type: z.literal('APPOINTMENTS_SERVICE'),
    is_archived: z.literal(false).optional(),
  }),
});
const variation = object.extend({
  type: z.literal('ITEM_VARIATION'),
  version: z.int().positive(),
  item_variation_data: z.object({
    item_id: id,
    name: z.string().regex(/^(?:regular|standard|(?:standard )?hair ?cut)$/i),
    pricing_type: z.literal('FIXED_PRICING'),
    price_money: z.object({ currency: z.string(), amount: z.int().min(100).max(100000) }),
    no_show_fee: zeroFee.optional(),
    available_for_booking: z.literal(true),
    service_duration: z.int().positive(),
    location_overrides: z.array(z.object({ location_id: id })).optional(),
    team_member_ids: z.array(id).optional(),
  }),
});
function present(o: z.infer<typeof object>, location: string) {
  return (
    !o.absent_at_location_ids?.includes(location) &&
    (o.present_at_all_locations !== false || o.present_at_location_ids?.includes(location))
  );
}

function configuration(venue: SalonVenue) {
  const env = process.env.HUGO_SALON_SQUARE_ENV;
  const token = process.env.HUGO_SALON_SQUARE_TOKEN;
  if (
    (env !== 'production' && env !== 'sandbox') ||
    (env === 'sandbox' && process.env.HUGO_CLOUD === '1') ||
    !token ||
    !/^[!-~]{1,512}$/.test(token) ||
    venue.square?.noDeposit !== true ||
    !salonVenues().some((v) => isDeepStrictEqual(v, venue))
  )
    return;
  const base =
    env === 'sandbox' ? 'https://connect.squareupsandbox.com/v2' : 'https://connect.squareup.com/v2';
  return { base, token, ...venue.square };
}
export function squareSalonReady(venue: SalonVenue) {
  return !!configuration(venue);
}

// The only Square mutations are the new booking customer's profile and their appointment.
// Read the live service, terms and slots concurrently, including at submission time.
async function inspect(venue: SalonVenue, window: SalonWindow) {
  const config = configuration(venue);
  if (!config) return;
  const { base, token, locationId, serviceVariationId, teamMemberId } = config;
  const from = Date.parse(instant.parse(window.from)),
    until = Date.parse(instant.parse(window.until));
  if (!(from < until && until > Date.now() && until - from <= 31 * 86400000)) return;
  const provider = new URL(base).hostname;
  const shared = process.env.DATABASE_URL || process.env.HUGO_CLOUD === '1';
  if (shared ? await calendarCooldown.blocked(provider) : calendarCooldown.paused(provider))
    throw new CalendarLimited();
  const signal = AbortSignal.timeout(15000);
  function authorized() {
    return (
      !signal.aborted && !calendarCooldown.paused(provider) && isDeepStrictEqual(config, configuration(venue))
    );
  }
  async function request(path: string, body?: object) {
    const introspect = path === '/oauth2/token/status';
    const res = await fetch(introspect ? new URL(path, base).href : base + path, {
      method: body || introspect ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      cache: 'no-store',
      signal,
      headers: {
        'Square-Version': '2026-12-16',
        Authorization: 'Bearer ' + token,
        'content-type': 'application/json',
      },
    });
    if (res.status === 429) {
      await res.body?.cancel().catch(() => {});
      await calendarCooldown.limit(provider, res.headers.get('retry-after') ?? undefined);
      throw new CalendarLimited();
    }
    if (!/^application\/json\b/i.test(res.headers.get('content-type') ?? '')) throw Error();
    if (!res.ok) {
      if (
        res.status === 403 &&
        (path === '/bookings' || path === '/customers') &&
        denied.safeParse(await res.json()).success
      )
        throw new SquarePermissionDenied(
          path === '/customers'
            ? 'Square denied customer creation. Check CUSTOMERS_WRITE.'
            : 'Square denied booking creation. Check APPOINTMENTS_WRITE and seller-level booking access.',
        );
      throw Error();
    }
    const data = await res.json();
    if (data.errors !== undefined && (!Array.isArray(data.errors) || data.errors.length)) throw Error();
    return data;
  }
  const [business, branch, locationData, catalog, availability] = await Promise.all([
    request('/bookings/business-booking-profile'),
    request('/bookings/location-booking-profiles/' + locationId),
    request('/locations/' + locationId),
    request('/catalog/object/' + serviceVariationId + '?include_related_objects=true'),
    request('/bookings/availability/search', {
      query: {
        filter: {
          location_id: locationId,
          segment_filters: [
            { service_variation_id: serviceVariationId, team_member_id_filter: { any: [teamMemberId] } },
          ],
          // Square's minimum search span is 24 hours. Filter to the user's exact interval below.
          start_at_range: {
            start_at: new Date(from).toISOString(),
            end_at: new Date(Math.max(until, from + 86400000)).toISOString(),
          },
        },
      },
    }),
  ]);
  const place = locationData.location,
    online = branch.location_booking_profile,
    seller = business.business_booking_profile;
  const settings = seller.business_appointment_settings;
  const terms = feePolicy.parse(settings);
  // Square exposes no universal guarantee about deposits. Also require the merchant's
  // explicit noDeposit declaration and reject fee-bearing or unreviewed custom terms.
  if (
    place.id !== locationId ||
    place.status !== 'ACTIVE' ||
    place.timezone !== venue.timeZone ||
    place.currency !== venue.currency ||
    !place.merchant_id ||
    place.merchant_id !== seller.seller_id ||
    online.location_id !== locationId ||
    online.online_booking_enabled !== true ||
    online.booking_site_url !== venue.url ||
    seller.booking_enabled !== true ||
    seller.booking_policy !== 'ACCEPT_ALL' ||
    !Array.isArray(settings.location_types) ||
    !settings.location_types.includes('BUSINESS_LOCATION') ||
    (terms.cancellation_fee_money && terms.cancellation_fee_money.currency !== venue.currency)
  )
    return;

  const service = variation.parse(catalog.object),
    details = service.item_variation_data;
  const parent = item.parse(
    z
      .array(z.unknown())
      .parse(catalog.related_objects)
      .find((row) => typeof row === 'object' && row && 'id' in row && row.id === details.item_id),
  );
  if (
    service.id !== serviceVariationId ||
    !present(parent, locationId) ||
    !present(service, locationId) ||
    details.price_money.currency !== venue.currency ||
    (details.no_show_fee && details.no_show_fee.currency !== venue.currency) ||
    details.service_duration !== venue.durationMinutes * 60000 ||
    details.location_overrides?.some((x) => x.location_id === locationId) ||
    (details.team_member_ids && !details.team_member_ids.includes(teamMemberId))
  )
    return;
  const priceCents = details.price_money.amount;
  const expected = {
    service_variation_id: serviceVariationId,
    team_member_id: teamMemberId,
    service_variation_version: service.version,
  };
  function matches(row: z.infer<typeof appointment>) {
    const s = row.appointment_segments[0];
    return (
      row.location_id === locationId &&
      s.service_variation_id === serviceVariationId &&
      s.team_member_id === teamMemberId &&
      s.service_variation_version === service.version &&
      s.duration_minutes === venue.durationMinutes
    );
  }
  const slots: SalonSlot[] = [];
  for (const raw of z.array(z.unknown()).parse(availability.availabilities ?? [])) {
    const row = appointment.safeParse(raw);
    if (!row.success || !matches(row.data)) continue;
    const at = Date.parse(row.data.start_at);
    if (!(at >= from && at < until && at > Date.now())) continue;
    const start = new Date(at).toISOString();
    const id = createHash('sha256')
      .update(JSON.stringify([base, locationId, expected, start, priceCents]))
      .digest('hex');
    if (!slots.some((s) => s.id === id)) slots.push({ id, start, priceCents });
  }
  slots.sort((a, b) => a.start.localeCompare(b.start));
  if (!authorized()) return;
  // Check a nonempty result before both quoting and claiming. Subscription
  // support alone cannot establish that this token has write access.
  if (slots.length) {
    const status = tokenStatus.safeParse(await request('/oauth2/token/status'));
    if (!status.success || status.data.merchant_id !== seller.seller_id)
      throw new SquarePermissionDenied('Square could not verify the booking token for this seller.');
    const { scopes } = status.data;
    // Square selects the write level from scopes, even for customer bookings.
    if (scopes.includes('APPOINTMENTS_ALL_WRITE') && seller.support_seller_level_writes !== true)
      throw new SquarePermissionDenied(
        'Square seller-level writes are not verified. Use buyer OAuth with APPOINTMENTS_WRITE and omit APPOINTMENTS_ALL_WRITE.',
      );
    if (!scopes.includes('APPOINTMENTS_WRITE') || !scopes.includes('CUSTOMERS_WRITE'))
      throw new SquarePermissionDenied('Square booking requires APPOINTMENTS_WRITE and CUSTOMERS_WRITE.');
    if (!authorized()) return;
  }
  return { slots, authorized, request, matches, expected, config };
}

export async function findSquareSlots(venue: SalonVenue, window: SalonWindow): Promise<SalonSlot[]> {
  try {
    const result = await inspect(venue, window);
    if (result) return result.slots;
  } catch (error) {
    // Keep Square payloads and network errors out of the conversation and logs.
    if (error instanceof SquarePermissionDenied) console.warn(error.message);
  }
  throw Error('Square availability could not be verified');
}

export async function bookSquareSlot(
  venue: SalonVenue,
  slot: SalonSlot,
  contact: SalonContact,
  beforeSubmit: () => Promise<boolean>,
  current?: () => Promise<boolean>,
): Promise<SalonReceipt> {
  let dispatched = false;
  try {
    const { name, phone } = contact;
    const at = Date.parse(instant.parse(slot.start));
    if (!(at > Date.now()) || !/^[\p{L}][\p{L}\p{M} ’'.-]{0,79}$/u.test(name) || !/^\+1\d{10}$/.test(phone))
      return { status: 'failed' };
    const live = await inspect(venue, { from: slot.start, until: new Date(at + 1000).toISOString() });
    const offer = live?.slots.find((candidate) => isDeepStrictEqual(candidate, slot));
    if (!live || !offer) return { status: 'unavailable' };
    const { authorized, request, config, matches, expected } = live;
    const key = (operation: string) =>
      createHmac('sha256', config.token)
        .update(JSON.stringify(['salon-v1', operation, offer.id, name, phone]))
        .digest('base64url');
    if (!authorized() || !(await beforeSubmit()) || !authorized() || at <= Date.now())
      return { status: 'failed' };
    dispatched = true;
    const { customer } = await request('/customers', {
      idempotency_key: key('customer'),
      given_name: name,
      phone_number: phone,
    });
    if (
      !bookingReference(customer?.id) ||
      customer.given_name !== name ||
      typeof customer.phone_number !== 'string' ||
      customer.phone_number.replace(/[ ()-]/g, '') !== phone ||
      !authorized() ||
      (current && !(await current())) ||
      !authorized() ||
      at <= Date.now()
    )
      return { status: 'uncertain' };
    const result = await request('/bookings', {
      idempotency_key: key('book'),
      booking: {
        customer_id: customer.id,
        location_id: config.locationId,
        start_at: offer.start,
        appointment_segments: [expected],
      },
    });
    const saved = accepted.parse(result.booking);
    if (!matches(saved) || saved.customer_id !== customer.id || Date.parse(saved.start_at) !== at)
      return { status: 'uncertain' };
    return { status: 'confirmed', reference: saved.id };
  } catch (error) {
    if (error instanceof SquarePermissionDenied) {
      // Only static diagnostics. Never log headers, contact details or Square's error payload.
      console.warn(error.message);
      return { status: 'failed' };
    }
    return { status: dispatched ? 'uncertain' : 'failed' };
  }
}
