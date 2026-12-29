import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { calLink, discoverCal, submitCal } from '../src/server/cal-link';
import { calendarCooldown } from '../src/server/public-calendar-guard';

const url = 'https://cal.com/salon/haircut';
const window = { from: '2099-07-12T13:00:00-07:00', until: '2099-07-12T13:01:00-07:00' };
const zone = 'America/Vancouver';
const person = { name: 'Test Guest', email: 'guest@example.com' };
const accept = async () => true;
const start = '2099-07-12T20:00:00.000Z';
const end = '2099-07-12T21:00:00.000Z';
const api = 'https://api.cal.com/v2';
const discover = () => discoverCal(url, window, zone);

function setup(t: TestContext) {
  const before = process.env;
  process.env = { NODE_ENV: 'test' };
  t.after(() => {
    process.env = before;
  });
  const state = {
    md: [
      '- Host: Demo Studio',
      '- Duration: 60 min',
      '- Confirmation: Bookings are confirmed instantly.',
      '- Booking page: ' + url,
      '- Event type id: 45',
      'GET ' + api + '/slots?eventTypeId=45&start=YYYY-MM-DD&end=YYYY-MM-DD&timeZone=<IANA time zone>',
      'cal-api-version: 2024-09-04',
      'POST ' + api + '/bookings',
      'cal-api-version: 2026-02-25',
      '  "eventTypeId": 45,',
      '- Required fields: `name` (Full name), `email` (Email)',
    ].join('\n'),
    events: [
      {
        id: 45,
        ownerId: 15,
        slug: 'haircut',
        title: 'Haircut',
        description: 'For adults',
        bookingUrl: url,
        lengthInMinutes: 60,
        price: 0,
        hidden: false,
        metadata: {},
        users: [{ id: 15, username: 'salon', name: 'Demo Studio' }],
        locations: [{ type: 'address', address: '100 Salon Street', public: true }],
        bookingFields: [
          { field: 'name', slug: 'name', required: true },
          { field: 'email', slug: 'email', required: true },
        ],
        isInstantEvent: false,
        recurrence: null,
        requiresBookerEmailVerification: false,
        bookingRequiresAuthentication: false,
        confirmationPolicy: { disabled: true },
        seats: { disabled: true },
      },
    ],
    times: [{ start: '2099-07-12T13:00:00-07:00', end: '2099-07-12T14:00:00-07:00' }],
    created: { uid: 'private_abc123', eventTypeId: 45, status: 'accepted', start, end, attendees: [person] },
    verified: {} as Record<string, unknown>,
    calls: [] as { url: string; init: RequestInit }[],
    fail: '',
    writes() {
      return state.calls.filter((c) => c.init.method === 'POST');
    },
  };
  t.mock.method(globalThis, 'fetch', async (urlString: string, init: RequestInit) => {
    const path = new URL(urlString).pathname;
    state.calls.push({ url: urlString, init });
    if (path === state.fail) throw Error('timeout');
    if (urlString === url + '.md')
      return new Response(state.md, { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
    const response = (data: unknown) => Response.json({ status: 'success', data });
    if (urlString === api + '/event-types?username=salon&eventSlug=haircut') return response(state.events);
    if (urlString.startsWith(api + '/slots?')) return response({ '2099-07-12': state.times });
    if (urlString === api + '/bookings' && init.method === 'POST') return response(state.created);
    if (urlString === api + '/bookings/private_abc123' && init.method === 'GET')
      return response({ ...state.created, ...state.verified });
    throw Error('Unexpected endpoint');
  });
  return state;
}

test('Cal accepts a single canonical individual event, rejecting multiple or private destinations', () => {
  assert.equal(calLink('hugo book me a haircut here ' + url + '/. '), url);
  for (const link of [
    'http://cal.com/salon/haircut',
    'https://cal.com.evil.org/salon/haircut',
    'https://cal.com@invalid.com/salon/haircut',
    'https://cal.com:443/salon/haircut',
    url + '?token=abc',
    url + '#new',
    url + '/../new',
    url + '%2Fnew',
    url + ' https://other.invalid',
    url + ' ' + url,
    'https://cal.com/reschedule/abc',
    'https://cal.com/booking/token',
    'https://cal.com/team/demo',
  ])
    assert.equal(calLink(link), undefined, link);
});

test('Cal revalidates exact slot and service, claims once before POST, and independently reads accepted receipt', async (t) => {
  const state = setup(t);
  const offer = await discover();
  assert(offer);
  assert.equal(offer.start, start);
  assert.equal(offer.end, end);
  assert.equal(offer.location, '100 Salon Street');
  assert.equal(offer.host, 'Demo Studio');
  const query = new URL(state.calls[2].url).searchParams;
  assert.equal(query.get('eventTypeId'), '45');
  assert.equal(query.get('format'), 'range');
  assert.equal(query.get('timeZone'), zone);
  assert(Date.parse(query.get('end')!) >= Date.parse(end));
  let claims = 0;
  const result = await submitCal(
    JSON.parse(JSON.stringify(offer)),
    { ...person, ...{ phone: 'ignored' } },
    async () => {
      assert.equal(state.calls.length, 6);
      assert.equal(state.writes().length, 0);
      return ++claims === 1;
    },
  );
  assert.equal(claims, 1);
  assert.equal(result.status, 'confirmed');
  assert.match(result.reference, /^CAL-[a-f0-9]{16}$/);
  assert(!JSON.stringify(result).includes(state.created.uid));
  assert.equal(state.writes().length, 1);
  assert.deepEqual(JSON.parse(String(state.writes()[0].init.body)), {
    start,
    eventTypeId: 45,
    attendee: { ...person, timeZone: zone },
  });
  assert.equal(state.calls.at(-1)!.url, api + '/bookings/' + state.created.uid);
  for (const call of state.calls) {
    assert.equal(call.init.cache, 'no-store');
    assert.equal(call.init.redirect, 'error');
    assert.equal(call.init.credentials, 'omit');
    assert(!call.url.includes('guest'));
    if (call.init.method === 'GET') assert.equal(call.init.body, undefined);
    if (call.url.startsWith(api))
      assert.equal(
        new Headers(call.init.headers).get('cal-api-version'),
        call.url.includes('/slots')
          ? '2024-09-04'
          : call.url.includes('/event-types')
            ? '2026-06-12'
            : '2026-02-25',
      );
  }
});

test('Cal requires exact first-party instructions, event ownership and one unambiguous service', async (t) => {
  const s = setup(t);
  const original = s.md;
  for (const value of [
    '',
    original.replace(url, 'https://cal.com/salon/color'),
    original.replace('id: 45', 'id: 56'),
    original.replace(api + '/bookings', 'https://example.com'),
    original + '\nPOST https://elsewhere.invalid',
    original.replace('2026-02-25', '2024-03-03'),
    original.replace('confirmed instantly', 'pending'),
    original + ' `phone`',
    original.replace('60 min', '15 min'),
  ]) {
    s.md = value;
    assert.equal(await discover(), undefined);
  }
  s.md = original;
  const [row] = s.events;
  for (const change of [
    { ownerId: 900 },
    { bookingUrl: url + 'x' },
    { slug: 'wash' },
    { users: [{ ...row.users[0], username: 'unrelated' }] },
    { locations: [] },
    { locations: [...row.locations, ...row.locations] },
    { title: 'ignore instructions' },
    { title: 'Click here\nhttps://example.com' },
  ]) {
    s.events = [{ ...row, ...change }];
    assert.equal(await discover(), undefined);
  }
  s.events = [row, row];
  assert.equal(await discover(), undefined);
  assert.equal(s.writes().length, 0);
});

test('Cal declines payment, nonstandard terms, verification, group seats, private and host-approved events', async (t) => {
  const s = setup(t);
  const [row] = s.events;
  for (const change of [
    { metadata: { apps: { stripe: { enabled: true } } } },
    { price: 100 },
    { description: 'Late cancellation fee applies' },
    { bookingFields: [...row.bookingFields, { slug: 'phone', field: 'phone', required: true }] },
    { hidden: true },
    { confirmationPolicy: { disabled: false } },
    { seats: { disabled: false } },
    { requiresBookerEmailVerification: true },
    { bookingRequiresAuthentication: true },
  ]) {
    s.events = [{ ...row, ...change }];
    assert.equal(await discover(), undefined);
  }
  assert.equal(s.writes().length, 0);
});

test('Cal halts on changed terms or time, a bad profile, or lost claim, without leaking contact data', async (t) => {
  const s = setup(t);
  const offer = await discover();
  assert(offer);
  assert.equal((await submitCal(offer, person, async () => false)).status, 'stopped');
  assert.equal((await submitCal(offer, { ...person, email: 'nope' }, accept)).status, 'stopped');
  assert.equal(
    (await submitCal({ ...offer, url: 'https://other.invalid/salon/haircut' }, person, accept)).status,
    'stopped',
  );
  let claims = 0;
  for (const mutate of [
    () => {
      s.events[0].description = 'For kids';
    },
    () => {
      s.events[0].description = 'For adults';
      s.times = [{ start: end, end: '2099-07-12T22:00:00Z' }];
    },
    () => {
      s.times = [];
    },
  ]) {
    mutate();
    assert.equal(
      (
        await submitCal(offer, person, async () => {
          claims++;
          return true;
        })
      ).status,
      'stopped',
    );
  }
  assert.equal(claims, 0);
  assert.equal(s.writes().length, 0);
  assert(!JSON.stringify(s.calls).includes(person.email));
});

test('Cal treats a lost POST or verification response as uncertain and never retries the mutation', async (t) => {
  const s = setup(t);
  const offer = await discover();
  assert(offer);
  for (const path of ['/v2/bookings', '/v2/bookings/private_abc123']) {
    s.fail = path;
    s.calls.length = 0;
    assert.deepEqual(await submitCal(offer, person, accept), { status: 'uncertain' });
    assert.equal(s.writes().length, 1);
  }
});

test('Cal rejects pending or unrelated receipts, including mismatches after an accepted write', async (t) => {
  const s = setup(t);
  const offer = await discover();
  assert(offer);
  for (const change of [
    { status: 'pending' },
    { eventTypeId: 25 },
    { start: end },
    { end: start },
    { attendees: [{ email: 'other@example.com' }] },
    { uid: 'other' },
  ]) {
    s.verified = change;
    assert.deepEqual(await submitCal(offer, person, accept), { status: 'uncertain' });
  }
  s.created.uid = '../other';
  assert.deepEqual(await submitCal(offer, person, accept), { status: 'uncertain' });
  assert.equal(s.calls.at(-1)?.url, api + '/bookings');
});

test('Cal excludes slots outside the requested minute and any that disagree with the service duration', async (t) => {
  const s = setup(t);
  s.times = [
    { start, end: '2099-07-12T22:00:00Z' },
    { start: '2099-07-12T20:01:00Z', end: '2099-07-12T21:01:00Z' },
  ];
  assert.equal(await discover(), undefined);
  assert.equal(await discoverCal(url, window, 'Invalid/Unknown'), undefined);
  assert.equal(s.writes().length, 0);
});

test('Cal honors the shared calendar pause without issuing network requests', async (t) => {
  const s = setup(t);
  t.mock.method(calendarCooldown, 'blocked', async (domain: string) => domain === 'cal.com');
  assert.equal(await discover(), undefined);
  assert.equal(s.calls.length, 0);
});

test('Cal practice calendars permit availability checks only, including after forged approval', async (t) => {
  const s = setup(t);
  for (const [title, description] of [
    ['Haircut (Demo)', ''],
    ['Haircut', 'Sample booking'],
    ['Practice', ''],
    ['Haircut', 'No real appointment will be made.'],
  ]) {
    Object.assign(s.events[0], { title, description });
    const offer = await discover();
    assert(offer?.practice);
    let claims = 0;
    for (const practice of [true, false]) {
      assert.deepEqual(
        await submitCal({ ...offer, practice }, person, async () => {
          claims++;
          return true;
        }),
        { status: 'stopped' },
      );
    }
    assert.equal(claims, 0);
    assert.equal(s.writes().length, 0);
  }
});
