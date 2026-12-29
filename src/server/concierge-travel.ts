// Search only. The existing operator's stored passenger, quotes and order
// endpoints do not belong to DM users and never enter this path.
// https://duffel.com/docs/api/v2/offer-requests
// https://duffel.com/docs/api/v2/search
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { localZone } from '../zone';
import { privateDetails } from './action-intent';
import { unsafeReply } from './hugo-links';
import { suspicious } from './hugo-safety';

type City = { name: string; code: string; latitude: number; longitude: number };
// Only coarse, named city centres are sent for stays. Never infer the
// traveller's location from the time zone, an address or saved contact data.
const cities: City[] = [
  { name: 'Vancouver', code: 'YVR', latitude: 49.2827, longitude: -123.1207 },
  { name: 'Toronto', code: 'YYZ', latitude: 43.6532, longitude: -79.3832 },
  { name: 'Calgary', code: 'YYC', latitude: 51.0447, longitude: -114.0719 },
  { name: 'Montreal', code: 'YUL', latitude: 45.5017, longitude: -73.5673 },
  { name: 'Edmonton', code: 'YEG', latitude: 53.5461, longitude: -113.4938 },
  { name: 'Victoria', code: 'YYJ', latitude: 48.4284, longitude: -123.3656 },
  { name: 'Kelowna', code: 'YLW', latitude: 49.888, longitude: -119.496 },
  { name: 'Ottawa', code: 'YOW', latitude: 45.4215, longitude: -75.6972 },
  { name: 'Whistler', code: '', latitude: 50.1163, longitude: -122.9574 },
  { name: 'Seattle', code: 'SEA', latitude: 47.6062, longitude: -122.3321 },
  { name: 'San Francisco', code: 'SFO', latitude: 37.7749, longitude: -122.4194 },
  { name: 'Los Angeles', code: 'LAX', latitude: 34.0522, longitude: -118.2437 },
  { name: 'Las Vegas', code: 'LAS', latitude: 36.1699, longitude: -115.1398 },
  { name: 'New York', code: 'JFK', latitude: 40.758, longitude: -73.9855 },
  { name: 'London', code: 'LHR', latitude: 51.5072, longitude: -0.1276 },
  { name: 'Paris', code: 'CDG', latitude: 48.8566, longitude: 2.3522 },
  { name: 'Tokyo', code: 'HND', latitude: 35.6812, longitude: 139.7671 },
];
function city(value: string) {
  const where = value
    .toLowerCase()
    .replace(/^sf$/, 'san francisco')
    .replace(/^nyc$/, 'new york')
    .replace(/^la$/, 'los angeles');
  return cities.find((c) => c.name.toLowerCase() === where || (c.code && c.code.toLowerCase() === where));
}

type Trip = { origin?: City; destination: City; start: string; end?: string; adults: number };
const months = 'january february march april may june july august september october november december'.split(
  ' ',
);
function day(raw: string, today: Temporal.PlainDate) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return Temporal.PlainDate.from(raw);
  if (/^(?:tomorrow|tmr|tmrw)$/.test(raw)) return today.add({ days: 1 });
  const match = /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/.exec(raw);
  if (!match) return;
  const month = 1 + months.findIndex((m) => m === match[1] || m.slice(0, 3) === match[1]);
  if (!month) return;
  const date = Temporal.PlainDate.from(
    { year: Number(match[3] ?? today.year), month, day: Number(match[2]) },
    { overflow: 'reject' },
  );
  return !match[3] && Temporal.PlainDate.compare(date, today) < 0
    ? date.add({ years: 1 }, { overflow: 'reject' })
    : date;
}

// An unsupported qualifier, ambiguous route or missing date belongs to the
// existing conversational flow. Never discard a budget or other constraint.
function parse(text: string, now: string): Trip | undefined {
  const q = text
    .toLowerCase()
    .trim()
    .replace(/[.?!]+$/, '')
    .replace(/ +/g, ' ')
    .replace(
      /^(?:(?:can|could) (?:u|you) )?(?:please )?(?:(?:find|show|get|book|search|check|look up)(?: me| us)?(?: for)? )?/,
      '',
    );
  const count = / for ([1-4]|one|two|three|four)(?: adults?| guests?| people| passengers?)?$/.exec(q);
  if (!count && /\b(?:us|we|our)\b/i.test(text)) return;
  const adults = count ? Number(count[1]) || ['', 'one', 'two', 'three', 'four'].indexOf(count[1]) : 1;
  const core = count ? q.slice(0, count.index) : q;
  const flight =
    /^(?:a )?(?:(round[- ]trip|one[- ]way) )?(?:nonstop )?(?:economy )?flights? (?:from )?([a-z ]{2,20}?) to ([a-z]+(?: (?:francisco|angeles|york|vegas))?) (?:on |from |leaving )?(.+)$/.exec(
      core,
    );
  const stay =
    /^(?:a )?(?:hotels?|stay|room) in ([a-z]+(?: (?:francisco|angeles|york|vegas))?) (?:from |for |on )?(.+)$/.exec(
      core,
    );
  if (!flight && !stay) return;
  const origin = flight && city(flight[2]);
  const destination = city(flight ? flight[3] : stay![1]);
  if (!destination || (flight && (!origin?.code || !destination.code || destination === origin))) return;
  const dates = (flight ? flight[4] : stay![2]).split(/ (?:to|until|through|return(?:ing)?(?: on)?|-) /);
  if (
    dates.length > 2 ||
    (!dates[1] && (stay || flight?.[1]?.startsWith('round'))) ||
    (dates[1] && flight?.[1]?.startsWith('one'))
  )
    return;
  const today = Temporal.Instant.from(now)
    .toZonedDateTimeISO(localZone('America/Vancouver', now))
    .toPlainDate();
  const start = day(dates[0], today);
  if (!start || Temporal.PlainDate.compare(start, today) <= 0) return;
  const end = dates[1] ? day(dates[1], start) : undefined;
  if (
    (dates[1] && (!end || Temporal.PlainDate.compare(end, start) <= 0)) ||
    today.until(end ?? start).days > 365 ||
    (stay && end && start.until(end).days > 30)
  )
    return;
  return { origin: origin || undefined, destination, start: start.toString(), end: end?.toString(), adults };
}

function key() {
  const token = process.env.DUFFEL_ACCESS_TOKEN;
  return process.env.HUGO_DUFFEL_TRAVEL === '1' && token && /^duffel_live_[\w-]+$/.test(token)
    ? token
    : undefined;
}

function provider(token: string) {
  const signal = AbortSignal.timeout(9500);
  return async (path: string, data?: object): Promise<unknown> => {
    if (key() !== token) throw Error('Travel search disabled');
    const response = await fetch('https://api.duffel.com/' + path, {
      method: data ? 'POST' : 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers: {
        'Duffel-Version': 'v2',
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Accept-Encoding': 'gzip',
        Authorization: 'Bearer ' + token,
      },
      body: data && JSON.stringify({ data }),
    });
    if (
      !response.ok ||
      !response.body ||
      !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')
    )
      throw Error('Search unavailable');
    const chunks: Uint8Array[] = [];
    let left = 5_000_000;
    for await (const chunk of response.body) {
      if ((left -= chunk.byteLength) < 0) throw Error('Search too large');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')).data;
  };
}
type API = ReturnType<typeof provider>;
const amount = z
  .string()
  .regex(/^\d{1,7}(?:\.\d{1,3})?$/)
  .refine((v) => Number(v) > 0);
const currency = z.string().regex(/^[A-Z]{3}$/);
const expiry = z.iso.datetime({ offset: true }).refine((s) => Date.parse(s) > Date.now() + 30000);
const party = (t: Trip) => t.adults + ' adult' + (t.adults === 1 ? '' : 's');
const guests = (t: Trip) => Array.from({ length: t.adults }, () => ({ type: 'adult' }));
const offerId = z.string().regex(/^off_[\w-]{1,100}$/);
const code = z.object({ iata_code: z.string().regex(/^[A-Z]{3}$/) });
const flightOffer = z.object({
  id: offerId,
  live_mode: z.literal(true),
  expires_at: expiry,
  partial: z.literal(false).optional(),
  total_amount: amount,
  total_currency: currency,
  passengers: z.array(z.object({ id: z.string().min(1) })),
  slices: z.array(
    z.object({
      segments: z.tuple([
        z.object({
          origin: code,
          destination: code,
          departing_at: z.iso.datetime({ local: true }),
          marketing_carrier: z.object({ iata_code: z.string().regex(/^[A-Z0-9]{2}$/) }),
          marketing_carrier_flight_number: z.string().regex(/^\d{1,4}[A-Z]?$/),
          stops: z.array(z.unknown()).length(0),
          passengers: z.array(z.object({ cabin_class: z.literal('economy') })),
        }),
      ]),
    }),
  ),
});

async function flightPrice(t: Trip, api: API) {
  const from = t.origin!.code,
    to = t.destination.code;
  const slices = [{ origin: from, destination: to, departure_date: t.start }];
  if (t.end) slices.push({ origin: to, destination: from, departure_date: t.end });
  const search = z.object({ id: z.string().regex(/^orq_[\w-]{1,100}$/), live_mode: z.literal(true) }).parse(
    await api('air/offer_requests?return_offers=false&supplier_timeout=5000', {
      slices,
      passengers: guests(t),
      max_connections: 0,
      include_split_ticket: false,
      cabin_class: 'economy',
    }),
  );
  const first = z
    .array(z.object({ id: offerId }))
    .min(1)
    .parse(
      await api('air/offers?offer_request_id=' + search.id + '&max_connections=0&sort=total_amount&limit=1'),
    )[0];
  const offer = flightOffer.parse(await api('air/offers/' + first.id));
  if (offer.id !== first.id || offer.slices.length !== slices.length || offer.passengers.length !== t.adults)
    return;
  const lines = offer.slices.map(({ segments: [s] }, i) => {
    const expected = slices[i];
    if (
      s.origin.iata_code !== expected.origin ||
      s.destination.iata_code !== expected.destination ||
      s.departing_at.slice(0, 10) !== expected.departure_date ||
      s.passengers.length !== t.adults
    )
      throw Error('Itinerary changed');
    return `${s.marketing_carrier.iata_code}${s.marketing_carrier_flight_number} ${expected.origin}–${expected.destination} on ${expected.departure_date} at ${s.departing_at.slice(11, 16)} local`;
  });
  return `${lines.join(', ')}. Nonstop economy for ${party(t)} comes to ${offer.total_currency} ${offer.total_amount} total.`;
}

const hotel = z.object({
  id: z.string().regex(/^srr_[\w-]{1,100}$/),
  expires_at: expiry,
  live_mode: z.literal(true).optional(),
  check_in_date: z.iso.date(),
  check_out_date: z.iso.date(),
  rooms: z.literal(1),
  guests: z.array(z.object({ type: z.literal('adult') })),
  cheapest_rate_total_amount: amount,
  cheapest_rate_currency: currency,
  accommodation: z.object({
    type: z.literal('hotel'),
    name: z
      .string()
      .trim()
      .max(80)
      .regex(/^[\p{L}\d][\p{L}\d &'.’–-]+$/u)
      .refine((s) => !unsafeReply(s) && !suspicious(s)),
    location: z.object({ geographic_coordinates: z.object({ latitude: z.number(), longitude: z.number() }) }),
  }),
});
async function stayPrice(t: Trip, api: API) {
  const { latitude, longitude, name } = t.destination;
  const raw = z.object({ results: z.array(z.unknown()), live_mode: z.literal(true).optional() }).parse(
    await api('stays/search', {
      location: { geographic_coordinates: { latitude, longitude }, radius: 5 },
      check_in_date: t.start,
      check_out_date: t.end,
      guests: guests(t),
      rooms: 1,
      accommodation_type_includes: ['hotel'],
    }),
  );
  for (const item of raw.results) {
    const stay = hotel.safeParse(item).data;
    if (
      !stay ||
      stay.guests.length !== t.adults ||
      stay.check_in_date !== t.start ||
      stay.check_out_date !== t.end
    )
      continue;
    const point = stay.accommodation.location.geographic_coordinates;
    if (
      Math.hypot(
        point.latitude - latitude,
        (point.longitude - longitude) * Math.cos((latitude * Math.PI) / 180),
      ) *
        111.2 >
      5.1
    )
      continue;
    return `${stay.accommodation.name} in ${name} starts at ${stay.cheapest_rate_currency} ${stay.cheapest_rate_total_amount} total for ${party(t)}, one room from ${t.start} to ${t.end}.`;
  }
}

// Duffel Links is closed to new integrations. Never present a separate
// search as the listed offer's checkout, or use an arbitrary vendor URL.
function searchLink(t: Trip) {
  if (t.origin)
    return (
      'https://www.ca.kayak.com/flights/' +
      t.origin.code +
      '-' +
      t.destination.code +
      '/' +
      t.start +
      (t.end ? '/' + t.end : '') +
      (t.adults > 1 ? '/' + t.adults + 'adults' : '')
    );
  const url = new URL('https://www.booking.com/searchresults.html');
  url.searchParams.set('ss', t.destination.name);
  url.searchParams.set('checkin', t.start);
  url.searchParams.set('checkout', t.end!);
  url.searchParams.set('group_adults', String(t.adults));
  url.searchParams.set('no_rooms', '1');
  url.searchParams.set('group_children', '0');
  return url.href;
}

export function travelRequest(text: string, now: string): { search: () => Promise<string> } | undefined {
  const token = key();
  if (!token || text.length > 350 || !/\b(?:flights?|hotels?|stay)\b/i.test(text)) return;
  if (
    privateDetails(text) ||
    /\b(?:passport|social security|card number|payment details|travell?er id|date of birth|dob)\b/i.test(text)
  )
    return {
      search: async () =>
        'Keep ID, contact and payment details private. Send just the route or city, dates and number of adults.',
    };
  if (suspicious(text) || /[\p{Cc}\p{Cf}]/u.test(text)) return;
  let trip: Trip | undefined;
  try {
    trip = parse(text, now);
  } catch {
    return;
  }
  if (!trip) return;
  const t = trip;
  return {
    search: async () => {
      const api = provider(token);
      const price = await (t.origin ? flightPrice(t, api) : stayPrice(t, api)).catch(() => undefined);
      const where = t.origin ? 'KAYAK' : 'Booking.com';
      return (
        (price
          ? `${price} Prices can change. Nothing booked. Compare separately on ${where}.`
          : `I couldn’t verify a price. Nothing booked. Check ${where} for options.`) +
        '\n' +
        searchLink(t)
      );
    },
  };
}
