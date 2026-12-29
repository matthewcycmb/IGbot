import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { travelRequest } from '../src/server/concierge-travel';

const now = '2037-12-29T05:00:00Z'; // Still Dec 28 in Vancouver.
const token = 'duffel_live_testfixture';
const flight = 'Find me flights from YVR to SFO on January 14 for 2 adults';
const stay = 'Find hotels in Toronto from Jan 14 to Jan 17 for 2';
const adults = [{ type: 'adult' }, { type: 'adult' }];
const dates = { check_in_date: '2038-01-14', check_out_date: '2038-01-17' };
const result = {
  ...dates,
  id: 'srr_a',
  expires_at: '2038-01-13T10:15:00Z',
  guests: adults,
  rooms: 1,
  cheapest_rate_total_amount: '520.75',
  cheapest_rate_currency: 'CAD',
  accommodation: {
    type: 'hotel',
    name: 'Example Suites',
    location: { geographic_coordinates: { latitude: 43.6532, longitude: -79.3832 } },
  },
};
const segment = {
  origin: { iata_code: 'YVR' },
  destination: { iata_code: 'SFO' },
  departing_at: '2038-01-14T12:35:00',
  marketing_carrier: { iata_code: 'AC' },
  marketing_carrier_flight_number: '123',
  stops: [],
  passengers: adults.map(() => ({ cabin_class: 'economy' })),
};
const fare = {
  id: 'off_abc',
  live_mode: true,
  expires_at: '2038-01-13T10:15:00Z',
  total_amount: '392.10',
  total_currency: 'CAD',
  passengers: [{ id: 'pa_1' }, { id: 'pa_2' }],
  slices: [{ segments: [segment] }],
};
const search = (text: string) => {
  const job = travelRequest(text, now);
  assert.ok(job, text);
  return job.search();
};

function fake(t: TestContext) {
  process.env.HUGO_DUFFEL_TRAVEL = '1';
  process.env.DUFFEL_ACCESS_TOKEN = token;
  process.env.IGBOT_DUFFEL_TRAVELLER = 'DO NOT SEND';
  const calls: { method: string; path: string; body: unknown }[] = [];
  const state = {
    offer: fare as object,
    hotels: [result] as object[],
    response: undefined as Response | undefined,
  };
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const u = new URL(input);
    const headers = new Headers(init.headers);
    assert.equal(u.origin, 'https://api.duffel.com');
    assert.equal(headers.get('authorization'), 'Bearer ' + token);
    assert.equal(headers.get('duffel-version'), 'v2');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal);
    const path = u.pathname;
    calls.push({
      method: init.method!,
      path,
      body: init.body ? JSON.parse(String(init.body)).data : undefined,
    });
    if (state.response) return state.response;
    switch (path) {
      case '/air/offer_requests':
        return Response.json({ data: { id: 'orq_abc', live_mode: true } });
      case '/air/offers':
        assert.equal(u.searchParams.get('offer_request_id'), 'orq_abc');
        return Response.json({ data: [{ id: 'off_abc' }] });
      case '/air/offers/off_abc':
        return Response.json({ data: state.offer });
      case '/stays/search':
        return Response.json({ data: { results: state.hotels } });
      default:
        throw Error('Unrecognized provider route');
    }
  });
  return { calls, state };
}

test('no live access, no interception of existing flow or network request', async (t) => {
  const { calls } = fake(t);
  process.env.HUGO_DUFFEL_TRAVEL = '0';
  assert.equal(travelRequest(flight, now), undefined);
  process.env.HUGO_DUFFEL_TRAVEL = '1';
  process.env.DUFFEL_ACCESS_TOKEN = 'duffel_test_fixture';
  assert.equal(travelRequest(stay, now), undefined);
  process.env.DUFFEL_ACCESS_TOKEN = token;
  const job = travelRequest(flight, now)!;
  delete process.env.DUFFEL_ACCESS_TOKEN;
  assert.equal(travelRequest(flight, now), undefined);
  assert.match(await job.search(), /couldn’t verify/);
  assert.deepEqual(calls, []);
});

test('no guessed origin, misleading changes or private details in searches', async (t) => {
  const { calls } = fake(t);
  for (const text of [
    'book me a table',
    'book us flights from YVR to SFO tomorrow',
    'flights to SFO tomorrow',
    'flights from yvr to yvr tomorrow',
    'find round trip flights from yvr to sfo tomorrow',
    'flights from yvr to sfo tomorrow for 1 adult and a child',
    'book me a hotel in Paris',
    'hotels in Vancouver from 2038-02-30 to 2038-03-03',
    'hotel in Toronto from 2038-01-17 to 2038-01-14',
    'flights from yvr to sfo on 2036-02-23',
    flight + ' only under $100',
    'cancel my flight from yvr to sfo tomorrow',
    'tell me about staying in London',
  ])
    assert.equal(travelRequest(text, now), undefined, text);
  for (const value of [
    'my passport is abc',
    'here is my email user@example.com',
    'use my payment details',
    'my card number is 1234',
  ]) {
    const reply = await search(stay + ' ' + value);
    assert.match(reply, /Keep ID/);
    assert.ok(!reply.includes(value));
  }
  assert.deepEqual(calls, []);
});

test('flight rechecks the matching live fare and separately links to a new search', async (t) => {
  const { calls } = fake(t);
  const answer = await search(flight);
  assert.match(answer, /AC123 YVR–SFO on 2038-01-14 at 12:35 local/);
  assert.match(answer, /2 adults.*CAD 392.10 total/);
  assert.match(answer, /Nothing booked.*separately/);
  assert.equal(answer.split('\n')[1], 'https://www.ca.kayak.com/flights/YVR-SFO/2038-01-14/2adults');
  assert.deepEqual(
    calls.map((x) => x.method + ' ' + x.path),
    ['POST /air/offer_requests', 'GET /air/offers', 'GET /air/offers/off_abc'],
  );
  assert.deepEqual(calls[0].body, {
    slices: [{ origin: 'YVR', destination: 'SFO', departure_date: '2038-01-14' }],
    passengers: adults,
    max_connections: 0,
    include_split_ticket: false,
    cabin_class: 'economy',
  });
  assert.ok(!JSON.stringify(calls).includes('DO NOT SEND'));
});

test('round trip keeps both legs and validates dates in Vancouver', async (t) => {
  const { state, calls } = fake(t);
  state.offer = {
    ...fare,
    slices: [
      fare.slices[0],
      {
        segments: [
          {
            ...segment,
            departing_at: '2038-01-17T13:25:00',
            origin: segment.destination,
            destination: segment.origin,
          },
        ],
      },
    ],
  };
  const answer = await search(
    'book round trip flights from Vancouver to San Francisco Jan 14 returning Jan 17 for two',
  );
  assert.match(answer, /SFO–YVR on 2038-01-17/);
  assert.match(answer, /2038-01-14\/2038-01-17\/2adults/);
  await search('flights YVR to SFO tomorrow');
  assert.ok(JSON.stringify(calls[3]).includes('2037-12-29'));
});

test('expired, changed or test flight inventory cannot be quoted', async (t) => {
  const { state } = fake(t);
  for (const change of [
    { live_mode: false },
    { partial: true },
    { id: 'off_wrong' },
    { passengers: [] },
    { expires_at: '2000-01-01T00:00:00Z' },
    { total_amount: '-4' },
    { total_amount: '0.00' },
    { total_currency: 'https://wrong.test' },
    {
      slices: [
        { segments: [{ ...segment, departureDate: '2038-01-14', departing_at: '2038-01-13T12:30:00' }] },
      ],
    },
    { slices: [{ segments: [{ ...segment, destination: { iata_code: 'LAX' } }] }] },
  ]) {
    state.offer = { ...fare, ...change };
    const answer = await search(flight);
    assert.match(answer, /couldn’t verify a price/);
    assert.doesNotMatch(answer, /392|wrong.test/);
  }
});

test('stays search checks coordinates, room, dates, expiry and guests before displaying the trip total', async (t) => {
  const { state, calls } = fake(t);
  const answer = await search(stay);
  assert.match(answer, /Example Suites in Toronto starts at CAD 520.75 total for 2 adults/);
  const url = new URL(answer.split('\n')[1]);
  assert.equal(url.hostname, 'www.booking.com');
  assert.equal(url.searchParams.get('ss'), 'Toronto');
  assert.equal(url.searchParams.get('group_adults'), '2');
  assert.equal(url.searchParams.get('checkin'), dates.check_in_date);
  assert.deepEqual(calls, [
    {
      method: 'POST',
      path: '/stays/search',
      body: {
        ...dates,
        location: { geographic_coordinates: result.accommodation.location.geographic_coordinates, radius: 5 },
        rooms: 1,
        guests: adults,
        accommodation_type_includes: ['hotel'],
      },
    },
  ]);
  state.hotels = [
    { ...result, check_in_date: '2038-01-12' },
    { ...result, guests: [] },
    { ...result, rooms: 2 },
    { ...result, expires_at: '2021-01-12T00:00:00Z' },
    { ...result, accommodation: { ...result.accommodation, name: 'Evil https://example.net' } },
    {
      ...result,
      accommodation: {
        ...result.accommodation,
        location: { geographic_coordinates: { latitude: 43.2, longitude: -79.3 } },
      },
    },
  ];
  assert.match(await search(stay), /couldn’t verify a price/);
});

test('provider failure returns a safe independent search without repeating the request', async (t) => {
  const { state, calls } = fake(t);
  state.response = new Response('provider error with secret', { status: 429 });
  const answer = await search(stay);
  assert.match(answer, /Nothing booked/);
  assert.doesNotMatch(answer, /secret|520.75/);
  assert.equal(calls.length, 1);
});
