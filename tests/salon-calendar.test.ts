import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { linkSalonCalendar } from '../scripts/link-salon-calendar.mjs';
import { addPhoneEvent, addSalonEvent, salonBusy, salonCalendarOwner } from '../src/server/salon-calendar';
import type { SalonVenue } from '../src/server/salon-types';

const actor = 'A'.repeat(43),
  other = 'B'.repeat(43);
const owner = salonCalendarOwner(actor);
const window = { from: '2099-07-07T12:00:00-07:00', until: '2099-07-07T17:00:00-07:00' };
const venue: SalonVenue = {
  id: 'salon',
  name: 'Example Cuts',
  area: 'Downtown',
  url: 'https://salon.example',
  timeZone: 'America/Vancouver',
  currency: 'CAD',
  durationMinutes: 45,
};
const slot = { id: 'reserved', start: '2099-07-07T15:00:00-07:00', priceCents: 3500 };
const account = {
  id: 'ca_customer',
  user_id: owner,
  status: 'ACTIVE',
  is_disabled: false,
  auth_config: { id: 'ac_calendar', auth_scheme: 'OAUTH2', is_disabled: false },
  toolkit: { slug: 'googlecalendar' },
  experimental: { account_type: 'PRIVATE' },
};
const list = { items: [account], total_items: 1, next_cursor: null };
const free = {
  kind: 'calendar#freeBusy',
  timeMin: window.from,
  timeMax: window.until,
  calendars: { primary: { busy: [] } },
};
const api = 'https://backend.composio.dev/api/v3/';
const events = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const book = () => addSalonEvent(actor, venue, slot, 'booking-token');
type Call = { url: URL; init: RequestInit; body: ReturnType<typeof JSON.parse> };
function setup(t: TestContext, reply: (call: Call) => unknown) {
  const before = process.env;
  process.env = {
    NODE_ENV: 'test',
    HUGO_SALON_COMPOSIO_API_KEY: 'runtime',
    HUGO_SALON_COMPOSIO_SETUP_KEY: 'setup',
    HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID: 'ac_calendar',
    COMPOSIO_API_KEY: 'operator',
    IGBOT_COMPOSIO_USER_ID: 'operator',
    IGBOT_GOOGLECALENDAR_ACCOUNT_ID: 'ca_operator',
  };
  t.after(() => {
    process.env = before;
  });
  const calls: Call[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const call = { url: new URL(url), init, body: init.body && JSON.parse(String(init.body)) };
    calls.push(call);
    const result = reply(call);
    return result instanceof Response ? result : Response.json(result);
  });
  return calls;
}

test('calendar requires the dedicated project and an authenticated actor even with operator tools configured', async (t) => {
  const calls = setup(t, () => list);
  assert.equal(await salonBusy('user-entered-handle', window), undefined);
  assert.equal(await salonBusy(actor, { ...window, until: window.from }), undefined);
  assert.equal(await addSalonEvent(actor, venue, slot, ''), false);
  delete process.env.HUGO_SALON_COMPOSIO_API_KEY;
  assert.equal(await salonBusy(actor, window), undefined);
  assert.equal(await book(), false);
  assert.equal(calls.length, 0);
});

test('a single active private OAuth connection must belong to this requester and approved configuration', async (t) => {
  const options = [
    { items: [] },
    { items: [account, account] },
    { ...list, next_cursor: 'more' },
    ...[
      { user_id: salonCalendarOwner(other) },
      { user_id: 'operator' },
      { status: 'EXPIRED' },
      { is_disabled: true },
      { experimental: { account_type: 'SHARED' } },
      { toolkit: { slug: 'gmail' } },
      { auth_config: { ...account.auth_config, id: 'ac_other' } },
      { auth_config: { ...account.auth_config, is_disabled: true } },
    ].map((change) => ({ items: [{ ...account, ...change }] })),
  ];
  let current: unknown;
  const calls = setup(t, () => current);
  for (current of options) {
    assert.equal(await salonBusy(actor, window), undefined);
    assert.equal(await book(), false);
  }
  assert.equal(calls.length, options.length * 2);
  assert(calls.every((c) => c.init.method === 'GET'));
});

test('checks only primary free/busy, preserves actual busy intervals and accepts verified empty calendars', async (t) => {
  const busy = { start: '2099-07-07T15:30:00-07:00', end: '2099-07-07T16:30:00-07:00' };
  const responses = [
    list,
    { status: 200, data: { ...free, calendars: { primary: { busy: [busy] } } } },
    list,
    { status: 200, data: free },
  ];
  const calls = setup(t, () => responses.shift());
  assert.deepEqual(await salonBusy(actor, window), [
    { from: '2099-07-07T22:30:00.000Z', until: '2099-07-07T23:30:00.000Z' },
  ]);
  assert.deepEqual(await salonBusy(actor, window), []);
  assert.equal(calls[0].url.pathname, '/api/v3/connected_accounts');
  assert.equal(calls[0].url.searchParams.get('user_ids'), owner);
  assert.equal(calls[0].url.searchParams.get('account_type'), 'PRIVATE');
  assert.equal(calls[0].url.searchParams.get('auth_config_ids'), 'ac_calendar');
  assert.equal(calls[1].url.href, api + 'tools/execute/proxy');
  assert.deepEqual(calls[1].body, {
    connected_account_id: account.id,
    user_id: owner,
    method: 'POST',
    endpoint: 'https://www.googleapis.com/calendar/v3/freeBusy',
    body: {
      timeMin: '2099-07-07T19:00:00.000Z',
      timeMax: '2099-07-08T00:00:00.000Z',
      items: [{ id: 'primary' }],
    },
  });
  for (const { url, init } of calls) {
    assert.equal(url.origin, 'https://backend.composio.dev');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert(init.signal);
    assert.equal(new Headers(init.headers).get('x-api-key'), 'runtime');
    assert(!url.href.includes(actor));
  }
});

test('partial results, provider errors and malformed intervals cannot pass as free time', async (t) => {
  const failures = [
    { status: 403, data: free },
    { status: 200, successful: false, data: free },
    { status: 200, data: { ...free, timeMax: slot.start } },
    {
      status: 200,
      data: { ...free, calendars: { primary: { errors: [{ reason: 'internalError' }], busy: [] } } },
    },
    {
      status: 200,
      data: { ...free, calendars: { primary: { busy: [{ start: slot.start, end: window.from }] } } },
    },
    Response.json({}, { status: 429 }),
  ];
  let failure: unknown;
  setup(t, ({ init }) => (init.method === 'GET' ? list : failure));
  for (failure of failures) assert.equal(await salonBusy(actor, window), undefined);
});

test('event receipt matches the verified slot, duplicate ID replays read the original event', async (t) => {
  let saved: Record<string, unknown> | undefined;
  const calls = setup(t, ({ init, body }) => {
    if (init.method === 'GET') return list;
    if (body.method === 'GET') return { status: 200, data: saved };
    if (saved) return { status: 409, data: { error: { code: 409 } } };
    saved = { ...body.body, kind: 'calendar#event', status: 'confirmed' };
    return { status: 201, data: saved };
  });
  assert(await book());
  assert(await book());
  assert.equal(calls.length, 5);
  const write = calls[1].body;
  assert.match(write.body.id, /^[0-9a-f]{64}$/);
  assert.deepEqual(write, {
    user_id: owner,
    connected_account_id: account.id,
    endpoint: events,
    method: 'POST',
    body: {
      id: write.body.id,
      summary: 'Haircut at Example Cuts',
      visibility: 'private',
      start: { dateTime: '2099-07-07T22:00:00.000Z', timeZone: venue.timeZone },
      end: { dateTime: '2099-07-07T22:45:00.000Z', timeZone: venue.timeZone },
    },
  });
  assert.deepEqual(calls[3].body, write);
  assert.deepEqual(calls[4].body, {
    user_id: owner,
    connected_account_id: account.id,
    method: 'GET',
    endpoint: events + '/' + write.body.id,
  });
  assert.equal(await addSalonEvent(actor, venue, { ...slot, start: window.from }, 'booking-token'), false);
});

test('uncertain or mismatched writes never claim success or repeat a write', async (t) => {
  let mode = 'timeout';
  const calls = setup(t, ({ init, body }) => {
    if (init.method === 'GET') return list;
    if (mode === 'timeout') throw Error();
    return {
      status: 200,
      data: { ...body.body, kind: 'calendar#event', status: 'confirmed', [mode]: 'wrong' },
    };
  });
  for (mode of ['timeout', 'id', 'summary', 'status', 'start', 'end', 'visibility'])
    assert.equal(await book(), false);
  assert.equal(calls.length, 14);
});

test('a phone booking marks only the confirmed minute and rechecks authorization before each write', async (t) => {
  const request = {
    place: 'Cedar Bistro, Vancouver',
    service: 'restaurant',
    party: 3,
    date: '2099-07-07',
    time: '15:00',
  };
  let altered: object = {};
  const calls = setup(t, ({ init, body }) => {
    if (init.method === 'GET') return list;
    return {
      status: 201,
      data: { ...body.body, kind: 'calendar#event', status: 'confirmed', ...altered },
    };
  });
  const mark = (allowed: boolean) => addPhoneEvent(actor, request, 'call-123', async () => allowed);
  assert.equal(await mark(false), false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(await mark(true), true);
  const event = calls.at(-1)!.body.body;
  assert.deepEqual(event, {
    id: event.id,
    summary: 'Table for 3 at Cedar Bistro, Vancouver (start time only)',
    start: { dateTime: '2099-07-07T22:00:00.000Z', timeZone: 'America/Vancouver' },
    end: { dateTime: '2099-07-07T22:01:00.000Z', timeZone: 'America/Vancouver' },
    visibility: 'private',
    transparency: 'transparent',
  });
  for (altered of [
    { transparency: 'opaque' },
    { attendees: [{ email: 'guest@example.com' }] },
    { recurrence: ['RRULE:FREQ=DAILY'] },
    { end: { dateTime: '2099-07-07T23:00:00.000Z' } },
  ]) {
    assert.equal(await mark(true), false);
    assert.equal(calls.at(-1)!.body.body.id, event.id);
  }
});

test('supervised setup opens a private hosted link locally for the same pseudonymous user', async (t) => {
  const link = {
    connected_account_id: account.id,
    redirect_url: 'https://connect.composio.dev/link/ln_fake',
    expires_at: new Date(Date.now() + 120000).toISOString(),
  };
  const steps = [
    { items: [] },
    { id: 'ac_calendar', toolkit: account.toolkit, status: 'ENABLED', auth_scheme: 'OAUTH2' },
    link,
    account,
  ];
  const calls = setup(t, () => steps.shift());
  const opened: string[] = [];
  await linkSalonCalendar(actor, { open: (url: string) => opened.push(url) });
  assert.deepEqual(opened, [link.redirect_url]);
  assert.equal(calls[0].url.searchParams.get('user_ids'), owner);
  assert.deepEqual(calls[2].body, { auth_config_id: 'ac_calendar', user_id: owner });
  for (const { init } of calls) assert.equal(new Headers(init.headers).get('x-api-key'), 'setup');
});

test('an existing private calendar prevents another setup link', async (t) => {
  const calls = setup(t, () => list);
  const opened: string[] = [];
  await assert.rejects(linkSalonCalendar(actor, { open: (url: string) => opened.push(url) }));
  assert.equal(calls.length, 1);
  assert.deepEqual(opened, []);
});

test('concurrent requesters keep separate free/busy results and distinct event IDs', async (t) => {
  const peer = salonCalendarOwner(other);
  const calendars = new Map([
    [owner, account.id],
    [peer, 'ca_another'],
  ]);
  const calls = setup(t, ({ url, init, body }) => {
    if (init.method === 'GET') {
      const user_id = url.searchParams.get('user_ids')!;
      return { items: [{ ...account, user_id, id: calendars.get(user_id) }] };
    }
    if (body.endpoint === events)
      return { status: 200, data: { ...body.body, kind: 'calendar#event', status: 'confirmed' } };
    const busy = body.user_id === peer ? [{ start: window.from, end: window.until }] : [];
    return { status: 200, data: { ...free, calendars: { primary: { busy } } } };
  });
  const [a, b, bookedA, bookedB] = await Promise.all([
    salonBusy(actor, window),
    salonBusy(other, window),
    book(),
    addSalonEvent(other, venue, slot, 'booking-token'),
  ]);
  assert.deepEqual(a, []);
  assert.equal(b?.length, 1);
  assert(bookedA && bookedB);
  const writes = calls.filter((c) => c.body?.endpoint === events);
  assert.equal(writes.length, 2);
  assert.notEqual(writes[0].body.body.id, writes[1].body.body.id);
  for (const { body } of calls)
    if (body) assert.equal(body.connected_account_id, calendars.get(body.user_id));
});
