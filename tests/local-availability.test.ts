import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Page, Request } from 'playwright';
import { localAvailability, readPublicSchedule, structuredOpenings } from '../src/server/local-availability';
import { localBookingPlaces, type LocalBookingPlace } from '../src/server/local-booking-places';
import { getSlots } from '../src/server/salon-setmore';
const venue: LocalBookingPlace = {
  id: 'demo',
  name: 'Studio Downtown',
  area: 'Port Moody',
  address: '100 Sample St, Port Moody',
  website: 'https://studio.ca/',
  bookingUrl: 'https://studio.ca/appointments',
  service: 'Hair Cut',
  priceCents: 2500,
  sources: [],
};
const window = { from: '2098-06-01T12:00:00-07:00', until: '2098-06-01T17:00:00-07:00' };
const start = '2098-06-01T22:00:00.000Z';
const event = {
  '@context': 'https://schema.org',
  '@type': 'Event',
  eventStatus: 'https://schema.org/EventScheduled',
  name: venue.service,
  startDate: start,
  remainingAttendeeCapacity: 1,
  location: { name: venue.name, address: venue.address },
  offers: {
    '@type': 'Offer',
    availability: 'https://schema.org/InStock',
    price: '25.00',
    priceCurrency: 'CAD',
    url: venue.bookingUrl,
  },
};
const data = (value: unknown) => '<script type="application/ld+json">' + JSON.stringify(value) + '</script>';

test('first-party public inventory requires an exact bookable event, positive capacity and verified price', () => {
  assert.equal(structuredOpenings(venue, window, data(event))[0]?.start, start);
  for (const patch of [
    { '@type': 'OpeningHoursSpecification' },
    { eventStatus: 'https://schema.org/EventCancelled' },
    { name: 'Skin Fade' },
    { location: { ...event.location, address: 'Elsewhere' } },
    { remainingAttendeeCapacity: 0 },
    { startDate: '2098-06-01T12:00:00Z' },
    { startDate: '2098-06-01T15:00:00' },
    ...[
      { price: 26 },
      { priceCurrency: 'USD' },
      { availability: 'https://schema.org/SoldOut' },
      { url: 'https://another.ca/' },
      { price: 'from 25' },
    ].map((offer) => ({ offers: { ...event.offers, ...offer } })),
  ]) {
    assert.deepEqual(structuredOpenings(venue, window, data({ ...event, ...patch })), []);
  }
  assert.deepEqual(structuredOpenings(venue, window, data([event, event])), []);
  assert.deepEqual(structuredOpenings(venue, window, 'Open Monday 9 to 5pm'), []);
});
const origin = 'https://demo.setmore.com';
const provider = { ...venue, bookingUrl: origin + '/' };
const service = origin + '/book?step=staff&products=product123&type=service';
const clock =
  origin + '/book?step=time-slot&products=product123&type=service&staff=barber1&staffSelected=true';
const slot =
  origin +
  '/book?step=user-details&products=product123&type=service&staff=barber1&slot=' +
  Date.parse(start) +
  '&staffSelected=true&customer=';
function fixture(
  options: {
    service?: string;
    label?: string;
    staff?: string;
    slot?: string;
    summary?: string;
    time?: string;
  } = {},
) {
  const visits: string[] = [],
    clicks: string[] = [];
  let allowed: (r: Request) => boolean;
  let current = '';
  const page = {
    context: () => ({
      routeWebSocket: async () => {},
      route: async (_pattern: string, route: (r: unknown) => boolean) => {
        allowed = (request: Request) =>
          route({ request: () => request, continue: () => true, abort: () => false });
      },
    }),
    goto: async (url: string) => {
      assert(allowed({ url: () => url, method: () => 'GET', isNavigationRequest: () => true } as Request));
      visits.push(url);
      current = url;
      return { ok: () => true, request: () => ({ redirectedFrom: () => undefined }) };
    },
    url: () => current,
    getByText: () => ({ first: () => ({ waitFor: async () => {} }) }),
    locator: (s: string) => ({
      first: () => ({ waitFor: async () => {}, evaluate: async () => options.staff ?? clock }),
      waitFor: async () => {},
      isEnabled: async () => true,
      click: async () => {
        clicks.push(s);
      },
      evaluateAll: async () =>
        s.includes('products=')
          ? [{ href: options.service ?? service, label: options.label ?? provider.service }]
          : [{ url: options.slot ?? slot, time: options.time ?? '3:00 PM' }],
      innerText: async () =>
        options.summary ??
        'Studio Downtown Port Moody Summary Summary Hair Cut With Lee $25 Total to pay $25',
    }),
  } as unknown as Page;
  return { page, visits, clicks, allows: (req: Request) => allowed(req) };
}
test('calendar only clicks a day, keeps checkout unreachable, validates the exact public query', async () => {
  const f = fixture();
  const rows = await readPublicSchedule(f.page, provider, window);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].start, start);
  assert.equal(rows[0].priceCents, 2500);
  assert.equal(rows[0].staff, 'Lee');
  assert.equal(rows[0].bookingUrl, clock);
  assert.deepEqual(f.visits, [provider.bookingUrl, service, clock]);
  assert.deepEqual(f.clicks, ['td[data-day="2098-06-01"] > button[type="button"]']);
  const payload = {
    query: getSlots,
    variables: {
      companyId: 'shop123',
      staffId: 'barber1',
      allStaff: false,
      timeZone: 'America/Vancouver',
      serviceIds: ['product123'],
      durationMins: 30,
    },
  };
  const request = (
    body: unknown,
    url = 'https://cbphandlers.setmore.com/handlers/graphql?operation=GetSlots',
  ) => ({ url: () => url, method: () => 'POST', postDataJSON: () => body }) as Request;
  assert(f.allows(request(payload)));
  for (const body of [
    { ...payload, query: 'mutation Submit {}' },
    { ...payload, variables: { ...payload.variables, staffId: 'other' } },
    { ...payload, variables: { ...payload.variables, serviceIds: ['different'] } },
  ])
    assert(!f.allows(request(body)));
  assert(!f.allows(request(payload, slot)));
});
test('calendar rejects changed prices, provider, origin, day or contradictory timestamps', async () => {
  for (const patch of [
    { service: service.replace('demo.', 'other.') },
    { staff: clock.replace('product123', 'product000') },
    { slot: slot.replace('barber1', 'barber2') },
    { slot: slot.replace('customer=', 'customer=test') },
    { time: '3:01 PM' },
    { summary: 'Studio Downtown Port Moody Summary Hair Cut With Lee $29 Total to pay $29' },
  ])
    assert.deepEqual(await readPublicSchedule(fixture(patch).page, provider, window), []);
});
test('unreviewed or modified listing cannot initiate a lookup even with the flag on', async (t) => {
  const previous = process.env;
  t.after(() => {
    process.env = previous;
  });
  process.env = { NODE_ENV: 'test', HUGO_WEB_ENABLED: '1', HUGO_LOCAL_AVAILABILITY: '1' };
  const group = localBookingPlaces[0];
  assert.deepEqual(await localAvailability({ ...group, bookingUrl: 'https://local.invalid/' }, window), []);
  assert.deepEqual(await localAvailability(group, window, AbortSignal.abort()), []);
  process.env.HUGO_LOCAL_AVAILABILITY = '0';
  assert.deepEqual(await localAvailability(group, window), []);
});

test('calendar summary supports service duration before the staff name and keeps the exact price', async () => {
  const f = fixture({
    summary: 'Studio Downtown Port Moody Summary Summary Hair Cut 30 mins · with Lee $25 Total to pay $25',
  });
  const [slot] = await readPublicSchedule(f.page, provider, window);
  assert.equal(slot.staff, 'Lee');
  assert.equal(slot.priceCents, 2500);
});

test('named services require the same provider and omit the social handle from the offer', async () => {
  const label = 'Haircut by Lee@cutsbylee';
  const summary =
    'Studio Downtown Port Moody Summary ' + label + ' 1 hr · with Lee@cutsbylee $25 Total to pay $25';
  const f = fixture({ service: clock, label, summary });
  const [opening] = await readPublicSchedule(f.page, provider, window);
  assert.equal(opening.staff, 'Lee');
  assert.equal(opening.service, 'Hair Cut');
  assert.deepEqual(f.visits, [provider.bookingUrl, clock]);
  for (const invalid of [
    { label: 'Kids ' + label },
    { summary: summary.replace('with Lee@cutsbylee', 'with Jim@cutsbyjim') },
    { summary: summary.replace('with Lee@cutsbylee', 'with Lee@other') },
    { summary: summary.replace('with Lee@cutsbylee', 'with Jim') },
  ])
    assert.deepEqual(
      await readPublicSchedule(
        fixture({ service: clock, label, summary, ...invalid }).page,
        provider,
        window,
      ),
      [],
    );
});

test('calendar omits business names as staff and removes known staff role suffixes', async () => {
  for (const [label, staff] of [
    ['Studio Downtown', undefined],
    ['Lee (Senior Stylist)', 'Lee'],
  ]) {
    const f = fixture({
      summary: 'Studio Downtown Port Moody Summary Hair Cut With ' + label + ' $25 Total to pay $25',
    });
    const [opening] = await readPublicSchedule(f.page, provider, window);
    assert.equal(opening.staff, staff);
  }
});
