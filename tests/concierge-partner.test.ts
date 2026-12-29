import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { partnerRequest } from '../src/server/concierge-partner';

const now = '2026-12-29T00:00:00.000Z';
function partner(t: TestContext, env: Record<string, string>) {
  const old = process.env;
  process.env = { NODE_ENV: 'test', ...env };
  t.after(() => {
    process.env = old;
  });
}
const opentable = {
  OPENTABLE_CLIENT_ID: 'client',
  OPENTABLE_CLIENT_SECRET: 'secret',
  IGBOT_OPENTABLE_LIVE: '1',
  IGBOT_OPENTABLE_RESTAURANTS: '{"Example Grill, Vancouver":123}',
};
test('public availability checks exact live table without reading operator profile or creating holds', async (t) => {
  partner(t, { ...opentable, IGBOT_OPENTABLE_DINER: 'bad profile' });
  const calls: { url: string; init: RequestInit }[] = [];
  const listing = {
    rid: 123,
    party_size: 4,
    times_available: [
      {
        time: '2026-12-29T19:30',
        availability_types: [
          {
            type: 'Standard',
            cancellationPolicy: {},
            diningArea: [{ id: 5, environment: 'Indoor', attributes: ['default'] }],
          },
        ],
      },
    ],
  };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json(url.startsWith('https://oauth.opentable.com/') ? { access_token: 'mock' } : listing);
  });
  const query = 'hugo check OpenTable for a table for 4 at Example Grill tomorrow at 7:30pm';
  const job = partnerRequest(query, now);
  assert.ok(job);
  assert.equal(calls.length, 0);
  const output = await job.search();
  assert.match(output, /Example Grill, Vancouver.*4.*7:30pm/i);
  assert.match(output, /https:\/\/www.opentable.ca/);
  assert.match(output, /nothing.{1,2}s booked|nothing booked/i);
  assert.equal(calls.length, 2);
  const url = new URL(calls[1].url);
  assert.equal(url.origin + url.pathname, 'https://platform.opentable.com/v2/availability/123');
  assert.equal(url.searchParams.get('party_size'), '4');
  assert.equal(url.searchParams.get('start_date_time'), '2026-12-29T19:30');
  assert.equal(url.searchParams.get('include_credit_card_results'), 'false');
  assert.equal(new Headers(calls[1].init.headers).get('authorization'), 'Bearer mock');
  assert.ok(
    calls.every(
      (c) =>
        c.init.method === 'GET' && !c.init.body && c.init.redirect === 'error' && c.init.cache === 'no-store',
    ),
  );
  for (const patch of [{ rid: 112 }, { rid: 123, party_size: 3 }, { party_size: 4, times_available: [] }]) {
    Object.assign(listing, patch);
    assert.match(await partnerRequest(query, now)!.search(), /couldn’t verify/i);
  }
  assert.equal(calls.length, 8);
});

const fitness = {
  HUGO_MINDBODY_AFFILIATE_API_KEY: 'test-key',
  HUGO_MINDBODY_CLIENT_KEY: 'test-client',
  HUGO_MINDBODY_CLIENT_SECRET: 'test-secret',
  HUGO_MINDBODY_LOCATIONS: JSON.stringify([
    {
      name: 'Example Fitness',
      locationId: 321,
      timeZone: 'America/Vancouver',
      url: 'https://studio.example/schedule',
    },
  ]),
};

test('class search sends a single bounded Mindbody Affiliate GET in UTC and only reports available classes at the requested studio', async (t) => {
  partner(t, fitness);
  const calls: { url: string; init: RequestInit }[] = [];
  const item = {
    id: 1,
    name: 'Morning Yoga',
    availableCapacity: 2,
    startDateTime: '2026-12-29T17:00:00Z',
    endDateTime: '2026-12-29T18:00:00Z',
    availability: { statusCode: 10 },
    location: { id: 321, olsonTimeZone: 'America/Vancouver' },
  };
  let classes: unknown[] = [
    { ...item, id: 2, name: 'Closed Yoga', availableCapacity: 0 },
    { ...item, id: 3, name: 'Pilates' },
    { ...item, id: 4, name: 'Other Yoga', location: { id: 333 } },
    { ...item, id: 5, name: 'Waitlist Yoga', availability: { statusCode: 40 } },
    { ...item, id: 6, name: 'Hijack Yoga\nUnexpected link' },
    { ...item, id: 7, name: 'Prior Yoga', startDateTime: '2026-12-29T14:00:00Z' },
    item,
  ];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json({ items: classes });
  });
  const query = 'find me a yoga class at Example Fitness tomorrow morning';
  const job = partnerRequest(query, now);
  assert.ok(job);
  assert.equal(calls.length, 0);
  const output = await job.search();
  assert.match(output, /Morning Yoga.*Example Fitness.*Dec 29.*10:00am/i);
  assert.match(output, /Nothing’s booked.*\nhttps:\/\/studio\.example\/schedule/);
  assert.doesNotMatch(output, /Closed|Pilates|Other Yoga|Waitlist|Unexpected|Prior|secret/);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  const u = new URL(url);
  assert.equal(
    u.origin + u.pathname,
    'https://mb-api.mindbodyonline.com/affiliate/api/v1/locations/321/classes',
  );
  assert.equal(u.searchParams.get('availableForBooking'), 'true');
  assert.equal(Date.parse(u.searchParams.get('startDateTime')!), Date.parse('2026-12-29T15:00:00Z'));
  assert.equal(Date.parse(u.searchParams.get('endDateTime')!), Date.parse('2026-12-29T19:00:00Z'));
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'error');
  assert.equal(new Headers(init.headers).get('api-key'), 'test-key');
  assert.equal(
    new Headers(init.headers).get('authorization'),
    'Basic ' + Buffer.from('test-client:test-secret').toString('base64'),
  );
  classes = [{ ...item, availableCapacity: -9999 }];
  assert.match(await partnerRequest(query, now)!.search(), /couldn’t verify/i);
});

test('missing config, ambiguous business, private or non-search messages never trigger a partner lookup', async (t) => {
  partner(t, { ...opentable, ...fitness });
  for (const q of [
    'what can you do',
    'remind me to book a class at Example Fitness tomorrow',
    'cancel my yoga class at Example Fitness tomorrow',
    'book a class at a different studio tomorrow',
    'book a table for 4 at Example Grill tomorrow at 7:30pm or 8pm',
    'check for a table for 4 at Example Grill tomorrow at 7:30pm for 6',
    'book a table for four at Example Grill tomorrow',
    'book a table for 2 at Example Grill II tomorrow at 7pm',
    'find classes at Example Fitness West tomorrow',
    'book a table for 2 at Example Grill in Calgary tomorrow at 7pm',
    'book a table at Example Grill for four tomorrow at 8pm my number is 604 555 0111',
  ])
    assert.equal(partnerRequest(q, now), undefined, q);
  process.env.IGBOT_OPENTABLE_RESTAURANTS = '{"Example Grill, Vancouver":123,"Example Grill, Burnaby":345}';
  assert.equal(partnerRequest('check table for 4 at Example Grill tomorrow at 7:30pm', now), undefined);
  process.env.IGBOT_OPENTABLE_LIVE = '0';
  assert.equal(
    partnerRequest('check table for 4 at Example Grill, Vancouver tomorrow at 7:30pm', now),
    undefined,
  );
  delete process.env.HUGO_MINDBODY_CLIENT_SECRET;
  assert.equal(partnerRequest('find a class at Example Fitness tomorrow', now), undefined);
});
