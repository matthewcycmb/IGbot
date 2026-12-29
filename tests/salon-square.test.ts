import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { bookSquareSlot, findSquareSlots, squareSalonReady } from '../src/server/salon-square';
import type { SalonVenue } from '../src/server/salon-types';

const venue: SalonVenue = {
  id: 'shop',
  name: 'Example Cuts',
  area: 'Downtown',
  url: 'https://square.site/book/SHOP/example-cuts',
  currency: 'CAD',
  durationMinutes: 30,
  timeZone: 'America/Vancouver',
  square: { locationId: 'SHOP', serviceVariationId: 'CUT', teamMemberId: 'SAM', noDeposit: true },
};
const contact = { name: 'Ava', phone: '+16045550100' };
const window = { from: '2099-04-06T12:00:00-07:00', until: '2099-04-06T17:00:00-07:00' };
const start = '2099-04-06T22:00:00.000Z';
const segment = {
  duration_minutes: 30,
  service_variation_id: 'CUT',
  team_member_id: 'SAM',
  service_variation_version: 42,
};
const appointment = { start_at: start, location_id: 'SHOP', appointment_segments: [segment] };
const discover = () => findSquareSlots(venue, window);
const accept = async () => true;

function setup(t: TestContext) {
  const before = process.env;
  process.env = {
    NODE_ENV: 'test',
    HUGO_WEB_ENABLED: '1',
    HUGO_SALON_SQUARE_TOKEN: 'test-token',
    HUGO_SALON_SQUARE_ENV: 'sandbox',
    HUGO_SALON_VENUES: JSON.stringify([venue]),
  };
  t.after(() => {
    process.env = before;
  });
  const settings = {
    location_types: ['BUSINESS_LOCATION'],
    cancellation_policy: 'CUSTOM_POLICY',
    cancellation_policy_text: '',
    cancellation_fee_money: { amount: 0, currency: 'CAD' },
  };
  const seller = {
    seller_id: 'SELLER',
    support_seller_level_writes: true,
    booking_enabled: true,
    booking_policy: 'ACCEPT_ALL',
    business_appointment_settings: settings,
  };
  const location = {
    id: 'SHOP',
    status: 'ACTIVE',
    timezone: venue.timeZone,
    currency: venue.currency,
    merchant_id: 'SELLER',
  };
  const branch = { location_id: 'SHOP', booking_site_url: venue.url, online_booking_enabled: true };
  const details = {
    item_id: 'HAIR',
    name: 'Regular',
    available_for_booking: true,
    pricing_type: 'FIXED_PRICING',
    price_money: { amount: 3500, currency: 'CAD' },
    team_member_ids: ['SAM'],
    service_duration: 1800000,
  };
  const parent = {
    id: 'HAIR',
    type: 'ITEM',
    item_data: { name: 'Haircut', product_type: 'APPOINTMENTS_SERVICE' },
  };
  const service = { id: 'CUT', type: 'ITEM_VARIATION', version: 42, item_variation_data: details };
  const slots = [
    appointment,
    { ...appointment, start_at: window.until },
    { ...appointment, location_id: 'ELSEWHERE' },
    { ...appointment, appointment_segments: [{ ...segment, team_member_id: 'PAT' }] },
    appointment,
  ];
  const customer = { id: 'CUSTOMER', given_name: 'Ava', phone_number: '+1 (604) 555-0100' };
  const booking = { ...appointment, customer_id: customer.id, id: 'REF', status: 'ACCEPTED' };
  const replies: Record<string, unknown> = {
    '/oauth2/token/status': {
      merchant_id: seller.seller_id,
      scopes: ['APPOINTMENTS_WRITE', 'APPOINTMENTS_ALL_WRITE', 'CUSTOMERS_WRITE'],
    },
    '/bookings/business-booking-profile': { business_booking_profile: seller },
    '/bookings/location-booking-profiles/SHOP': { location_booking_profile: branch },
    '/locations/SHOP': { location },
    '/catalog/object/CUT?include_related_objects=true': { object: service, related_objects: [parent] },
    '/bookings/availability/search': { availabilities: slots },
    '/customers': { customer },
    '/bookings': { booking, errors: [] },
  };
  const calls: { url: string; init: RequestInit; body: ReturnType<typeof JSON.parse> }[] = [];
  const tokenChecks: typeof calls = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path =
      new URL(url).pathname === '/oauth2/token/status' ? 'oauth2/token/status' : url.split('/v2/')[1];
    const log = path === 'oauth2/token/status' ? tokenChecks : calls;
    log.push({ url, init, body: init.body && JSON.parse(String(init.body)) });
    const reply = replies['/' + path];
    if (reply instanceof Error) throw reply;
    if (reply instanceof Response) return reply;
    return Response.json(reply);
  });
  return {
    calls,
    tokenChecks,
    replies,
    settings,
    seller,
    location,
    branch,
    details,
    parent,
    service,
    slots,
    customer,
    booking,
  };
}

test('Square uses an explicit token and allowlisted environment, never a cloud sandbox or substituted shop', async (t) => {
  const { calls } = setup(t);
  assert(squareSalonReady(venue));
  assert(!squareSalonReady({ ...venue, name: 'Other' }));
  assert(!squareSalonReady({ ...venue, square: undefined }));
  process.env.HUGO_CLOUD = '1';
  await assert.rejects(discover(), /could not be verified/);
  process.env.HUGO_SALON_SQUARE_ENV = 'production';
  assert(squareSalonReady(venue));
  delete process.env.HUGO_SALON_SQUARE_TOKEN;
  assert(!squareSalonReady(venue));
  assert.equal(calls.length, 0);
});

test('independent Square checks start together before the first network response', async (t) => {
  const { calls } = setup(t);
  const pending = discover();
  // No await yet. A serialized implementation would have dispatched only its first read.
  assert.equal(new Set(calls.map((c) => c.url)).size, 5);
  const [offer] = await pending;
  const submit = bookSquareSlot(venue, offer, contact, async () => false);
  assert.equal(calls.length, 10);
  assert.equal((await submit).status, 'failed');
  assert.equal(calls.length, 10);
});

test('Square confirms only the offered price, team member, time and matching customer after authorization', async (t) => {
  const { calls } = setup(t);
  const slots = await discover();
  assert.equal(slots.length, 1);
  assert.equal(slots[0].priceCents, 3500);
  assert.equal(slots[0].start, start);
  assert.equal(calls.length, 5);
  const filter = calls[4].body.query.filter;
  assert.deepEqual(filter.segment_filters, [
    { service_variation_id: 'CUT', team_member_id_filter: { any: ['SAM'] } },
  ]);
  assert.equal(
    Date.parse(filter.start_at_range.end_at) - Date.parse(filter.start_at_range.start_at),
    86400000,
  );
  let gate = 0;
  const receipt = await bookSquareSlot(venue, slots[0], contact, async () => {
    gate = calls.length;
    return true;
  });
  assert.deepEqual(receipt, { status: 'confirmed', reference: 'REF' });
  assert.equal(gate, 10);
  assert.equal(calls.length, 12);
  for (const { url, init } of calls) {
    assert(url.startsWith('https://connect.squareupsandbox.com/v2/'));
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert(init.signal);
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer test-token');
  }
  assert(!JSON.stringify(calls.slice(0, gate)).includes(contact.phone));
  assert.deepEqual(calls[10].body, {
    idempotency_key: calls[10].body.idempotency_key,
    given_name: 'Ava',
    phone_number: contact.phone,
  });
  assert.deepEqual(calls[11].body.booking, {
    location_id: 'SHOP',
    customer_id: 'CUSTOMER',
    start_at: start,
    appointment_segments: [
      { service_variation_id: 'CUT', team_member_id: 'SAM', service_variation_version: 42 },
    ],
  });
  assert.match(calls[11].body.idempotency_key, /^[\w-]{43}$/);
  assert.notEqual(calls[10].body.idempotency_key, calls[11].body.idempotency_key);
  await bookSquareSlot(venue, slots[0], contact, accept);
  assert.deepEqual(calls[17].body, calls[10].body);
  assert.deepEqual(calls[18].body, calls[11].body);
});

test('unsupported services, custom terms, ambiguous prices and unavailable appointments never become offers', async (t) => {
  const { settings, seller, branch, location, details, parent, service, calls } = setup(t);
  const invalid: [object, string, unknown][] = [
    [settings, 'cancellation_policy', 'CANCELLATION_TREATED_AS_NO_SHOW'],
    [settings, 'cancellation_policy_text', 'Deposit required'],
    [settings.cancellation_fee_money, 'amount', 900],
    [seller, 'booking_policy', 'REQUIRES_ACCEPTANCE'],
    [branch, 'booking_site_url', 'https://other.example/'],
    [location, 'merchant_id', 'other'],
    [location, 'timezone', 'America/Toronto'],
    [branch, 'online_booking_enabled', false],
    [details, 'pricing_type', 'VARIABLE_PRICING'],
    [details, 'available_for_booking', false],
    [details, 'no_show_fee', { amount: 2500, currency: 'CAD' }],
    [details, 'location_overrides', [{ location_id: 'SHOP' }]],
    [details, 'team_member_ids', ['OTHER']],
    [details, 'service_duration', 300000],
    [details.price_money, 'currency', 'USD'],
    [parent.item_data, 'name', 'Color'],
    [details, 'name', 'With wash'],
    [service, 'is_deleted', true],
  ];
  for (const [obj, key, value] of invalid) {
    const previous = Reflect.get(obj, key);
    Reflect.set(obj, key, value);
    await assert.rejects(discover(), /could not be verified/, key);
    if (previous === undefined) Reflect.deleteProperty(obj, key);
    else Reflect.set(obj, key, previous);
  }
  service.version++;
  assert.deepEqual(await discover(), []);
  assert(calls.every((c) => c.init.method === 'GET' || c.url.endsWith('/availability/search')));
});

test('rechecks the price and slot before taking contact details and honors stop and configuration changes', async (t) => {
  const { details, calls, slots } = setup(t);
  const [offer] = await discover();
  details.price_money.amount++;
  assert.equal((await bookSquareSlot(venue, offer, contact, accept)).status, 'unavailable');
  details.price_money.amount--;
  assert.equal((await bookSquareSlot(venue, offer, contact, async () => false)).status, 'failed');
  assert.equal(
    (
      await bookSquareSlot(venue, offer, contact, async () => {
        delete process.env.HUGO_SALON_SQUARE_TOKEN;
        return true;
      })
    ).status,
    'failed',
  );
  process.env.HUGO_SALON_SQUARE_TOKEN = 'test-token';
  slots.length = 0;
  assert.equal((await bookSquareSlot(venue, offer, contact, accept)).status, 'unavailable');
  assert(calls.every((c) => c.init.method === 'GET' || c.url.endsWith('/availability/search')));
});

test('no false success or second booking on mismatched customer, pending receipt, different slot or lost response', async (t) => {
  const { calls, customer, replies, booking } = setup(t);
  const [offer] = await discover();
  customer.phone_number = '+16045550101';
  assert.equal((await bookSquareSlot(venue, offer, contact, accept)).status, 'uncertain');
  assert(!calls.some((c) => c.url.endsWith('/bookings')));
  customer.phone_number = contact.phone;
  const invalid = [
    { booking: { ...booking, id: 'TBD' } },
    { booking: { ...booking, id: 'PENDING' } },
    { booking: { ...booking, id: '---' } },
    { booking: { ...booking, status: 'PENDING' } },
    { booking: { ...booking, customer_id: 'OTHER' } },
    { booking: { ...booking, start_at: window.from } },
    { booking, errors: [{ code: 'BAD_REQUEST' }] },
    new Error('timeout'),
  ];
  for (const reply of invalid) {
    replies['/bookings'] = reply;
    assert.equal((await bookSquareSlot(venue, offer, contact, accept)).status, 'uncertain');
  }
  assert.equal(calls.filter((c) => c.url.endsWith('/bookings')).length, invalid.length);
});

test('Square honors a revocation between customer creation and the booking mutation', async (t) => {
  const { calls } = setup(t);
  const [offer] = await discover();
  let checked = false;
  const result = await bookSquareSlot(venue, offer, contact, accept, async () => {
    checked = calls.at(-1)!.url.endsWith('/customers');
    return false;
  });
  assert.equal(checked, true);
  assert.equal(result.status, 'uncertain');
  assert.equal(calls.filter((c) => c.url.endsWith('/customers')).length, 1);
  assert.equal(calls.filter((c) => c.url.endsWith('/bookings')).length, 0);
});

test('a seller without seller-level writes can book using buyer-only OAuth', async (t) => {
  const { seller, replies, calls, tokenChecks } = setup(t);
  seller.support_seller_level_writes = false;
  replies['/oauth2/token/status'] = {
    merchant_id: seller.seller_id,
    scopes: ['APPOINTMENTS_WRITE', 'APPOINTMENTS_ALL_READ', 'CUSTOMERS_WRITE'],
  };
  const [offer] = await discover();
  assert.equal(calls.length, 5);
  assert.equal(tokenChecks.length, 1);
  const result = await bookSquareSlot(venue, offer, contact, async () => {
    assert.equal(calls.length, 10);
    assert.equal(tokenChecks.length, 2);
    return true;
  });
  assert.deepEqual(result, { status: 'confirmed', reference: 'REF' });
  for (const check of tokenChecks) {
    assert.equal(check.url, 'https://connect.squareupsandbox.com/oauth2/token/status');
    assert.equal(check.init.method, 'POST');
    assert.equal(check.body, undefined);
    assert.equal(check.init.redirect, 'error');
    assert.equal(check.init.cache, 'no-store');
    assert.equal(new Headers(check.init.headers).get('Authorization'), 'Bearer test-token');
  }
  assert(!JSON.stringify(calls.slice(0, 10)).includes(contact.phone));
  assert.equal(calls.length, 12);
});

test('nonempty Square quotes require compatible write scopes, with no claims or token disclosure', async (t) => {
  const { seller, replies, slots, calls, tokenChecks } = setup(t);
  const warn = t.mock.method(console, 'warn', () => {});
  process.env.HUGO_SALON_SQUARE_ENV = 'production';
  const denied = /^Error: Square availability could not be verified$/;
  seller.support_seller_level_writes = false;
  await assert.rejects(discover(), denied);
  seller.support_seller_level_writes = true;
  replies['/oauth2/token/status'] = { merchant_id: seller.seller_id, scopes: ['CUSTOMERS_WRITE'] };
  await assert.rejects(discover(), denied);
  replies['/oauth2/token/status'] = new Error('test-token ' + contact.phone);
  await assert.rejects(discover(), denied);
  slots.length = 0;
  assert.deepEqual(await discover(), []);
  assert.equal(tokenChecks.length, 3);
  assert(tokenChecks.every((c) => c.url === 'https://connect.squareup.com/oauth2/token/status'));
  assert(calls.every((c) => c.init.method === 'GET' || c.url.endsWith('/availability/search')));
  const diagnostics = JSON.stringify(warn.mock.calls.map((c) => c.arguments));
  assert.equal(warn.mock.calls.length, 2);
  assert(!diagnostics.includes('test-token') && !diagnostics.includes(contact.phone));
});

test('Square stops before the claim and customer creation on an incompatible or unverified token', async (t) => {
  const { seller, replies, calls, tokenChecks } = setup(t);
  const warn = t.mock.method(console, 'warn', () => {});
  const [offer] = await discover();
  seller.support_seller_level_writes = false;
  const scopes = ['APPOINTMENTS_WRITE', 'CUSTOMERS_WRITE'];
  let claims = 0;
  for (const reply of [
    { merchant_id: 'SELLER', scopes: [...scopes, 'APPOINTMENTS_ALL_WRITE'] },
    { merchant_id: 'SELLER', scopes: ['APPOINTMENTS_WRITE'] },
    { merchant_id: 'SELLER', scopes: ['CUSTOMERS_WRITE'] },
    { merchant_id: 'OTHER', scopes },
    { merchant_id: 'SELLER', scopes: 'invalid' },
    new Error('timeout'),
    Response.json({ errors: [{ code: 'UNAUTHORIZED' }] }, { status: 401 }),
  ]) {
    replies['/oauth2/token/status'] = reply;
    const result = await bookSquareSlot(venue, offer, contact, async () => {
      claims++;
      return true;
    });
    assert.deepEqual(result, { status: 'failed' });
  }
  assert.equal(claims, 0);
  assert.equal(tokenChecks.length, 8);
  assert(!calls.some((c) => /\/(?:customers|bookings)$/.test(c.url)));
  assert(!JSON.stringify(calls).includes(contact.phone));
  assert.match(String(warn.mock.calls[0].arguments[0]), /omit APPOINTMENTS_ALL_WRITE/);
});

test('only explicit permission refusals yield static diagnostics and writes are never retried', async (t) => {
  const { replies, calls, booking } = setup(t);
  const warn = t.mock.method(console, 'warn', () => {});
  const [offer] = await discover();
  const detail = contact.phone + ' test-token';
  const errors = [{ category: 'AUTHENTICATION_ERROR', code: 'FORBIDDEN', detail }];
  for (const [response, status] of [
    [Response.json({ errors }, { status: 403 }), 'failed'],
    [Response.json({ errors, booking }, { status: 403 }), 'uncertain'],
    [Response.json({ errors }, { status: 500 }), 'uncertain'],
    [Response.json({ errors: [{ code: 'FORBIDDEN' }] }, { status: 403 }), 'uncertain'],
    [Response.json({ errors: [{ ...errors[0], category: 'API_ERROR' }] }, { status: 403 }), 'uncertain'],
    [new Response('Forbidden', { status: 403 }), 'uncertain'],
  ] as const) {
    const n = calls.length;
    replies['/bookings'] = response;
    assert.equal((await bookSquareSlot(venue, offer, contact, accept)).status, status);
    assert.equal(calls.length, n + 7);
  }
  const n = calls.length;
  replies['/customers'] = Response.json({ errors }, { status: 403 });
  assert.deepEqual(await bookSquareSlot(venue, offer, contact, accept), { status: 'failed' });
  assert.equal(calls.length, n + 6);
  assert(calls.at(-1)!.url.endsWith('/customers'));
  const messages = warn.mock.calls.map((call) => String(call.arguments[0]));
  assert.equal(messages.length, 2);
  assert.match(messages[0], /APPOINTMENTS_WRITE/);
  assert.match(messages[1], /CUSTOMERS_WRITE/);
  assert(!messages.some((m) => m.includes('test-token') || m.includes(contact.phone)));
});

test('Square availability honors even a non-JSON 429 before another lookup or checkout', async (t) => {
  const { replies, calls, tokenChecks } = setup(t);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const slots = replies['/bookings/availability/search'];
  replies['/bookings/availability/search'] = new Response('slow down', {
    status: 429,
    headers: { 'Retry-After': '74' },
  });
  await assert.rejects(discover(), /could not be verified/);
  replies['/bookings/availability/search'] = slots;
  t.mock.method(Date, 'now', () => now + 73000);
  await assert.rejects(discover(), /could not be verified/);
  assert.equal(calls.length, 5);
  assert.equal(tokenChecks.length, 0);
  t.mock.method(Date, 'now', () => now + 75000);
  assert.equal((await discover()).length, 1);
});
