import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { createActionProvider, type ActionRequest, type ActionQuote } from '../src/server/action-provider';

const secret = 'merchant-test-key'.repeat(3);
const gateway = { NODE_ENV: 'test' as const, IGBOT_ACTION_URL: 'https://orders.example/igbot', IGBOT_ACTION_SECRET: secret };
const input: ActionRequest = { id: 'test-action', kind: 'restaurant', request: 'reserve for 3 in Kitsilano' };
const expiresAt = new Date(Date.now() + 600_000).toISOString();
const quote: ActionQuote = {
  id: 'quote-42',
  summary: 'Cafe, 3 guests, Friday at 7pm',
  total: '0.00',
  currency: 'CAD',
  expiresAt,
  terms: 'Free cancellation until Thursday.',
};
const confirmed = { status: 'confirmed', reference: 'TEST123' };
const passenger = {
  given_name: 'Lee',
  family_name: 'Test',
  born_on: '1990-02-01',
  title: 'ms',
  gender: 'f',
  email: 'test@example.org',
  phone_number: '+16045550101',
};
const duffel = {
  NODE_ENV: 'test' as const,
  DUFFEL_ACCESS_TOKEN: 'duffel_test_example',
  IGBOT_DUFFEL_TRAVELLER: JSON.stringify(passenger),
};
const flight: ActionRequest = { ...input, kind: 'flight', request: 'YVR to YYZ on 2099-06-01 · 1 adult' };

type Call = { host: string; path: string; headers: Headers; raw: string; method: string };
function mock(t: TestContext, env: NodeJS.ProcessEnv, reply: (call: Call, index: number) => Response) {
  const before = process.env;
  process.env = { ...env };
  t.after(() => {
    process.env = before;
  });
  const calls: Call[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { origin, pathname, search } = new URL(url);
    const call = {
      host: origin,
      path: pathname + search,
      headers: new Headers(init.headers),
      raw: String(init.body ?? ''),
      method: init.method!,
    };
    calls.push(call);
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert(init.signal);
    return reply(call, calls.length - 1);
  });
  return calls;
}

function signed(call: Call, body: object, replay = false) {
  const { headers, raw, path } = call;
  const op = path.split('/').at(-1)!;
  const nonce = headers.get('X-IGbot-Nonce')!;
  const stamp = headers.get('X-IGbot-Timestamp')!;
  assert.match(stamp, /^\d{10}$/);
  assert(nonce);
  const sig = (...data: string[]) =>
    'v1=' + createHmac('sha256', secret).update(data.join('.')).digest('hex');
  assert.equal(headers.get('X-IGbot-Signature'), sig(op, stamp, nonce, raw));
  assert.equal(headers.get('Idempotency-Key'), 'igbot-' + op + '-' + input.id);
  const { id, kind } = JSON.parse(raw);
  const payload = JSON.stringify({ id, kind, ...body });
  return new Response(payload, {
    headers: {
      'Content-Type': 'application/json',
      'X-IGbot-Signature': sig('response', op, stamp, replay ? 'prior' : nonce, payload),
    },
  });
}

test('configuration rejects insecure URLs and requires explicit live mode and an adult for Duffel', (t) => {
  mock(t, { NODE_ENV: 'test' }, () => assert.fail('configuration cannot call the network'));
  assert.equal(createActionProvider(), undefined);
  for (const url of [
    'http://seller.example',
    'https://name:pass@seller.example',
    'https://seller.example/ok?other',
    'https://seller.example/#section',
    'invalid',
  ]) {
    process.env = { ...gateway, IGBOT_ACTION_URL: url };
    assert.equal(createActionProvider(), undefined);
  }
  process.env = { ...gateway, IGBOT_ACTION_SECRET: 'weak' };
  assert.equal(createActionProvider(), undefined);
  process.env = { ...duffel, DUFFEL_ACCESS_TOKEN: 'duffel_live_example' };
  assert.equal(createActionProvider('flight'), undefined);
  process.env.IGBOT_DUFFEL_LIVE = '1';
  assert(createActionProvider('flight'));
  assert.equal(createActionProvider('purchase'), undefined);
  process.env.IGBOT_DUFFEL_TRAVELLER = JSON.stringify({ ...passenger, born_on: '2099-01-01' });
  assert.equal(createActionProvider('flight'), undefined);
});

for (const kind of ['restaurant', 'stay', 'purchase', 'flight'] as const)
  test('signed ' + kind + ' quote, exact commitment and status stay on the merchant host', async (t) => {
    const calls = mock(t, gateway, (c, i) =>
      signed(c, i === 0 ? { quote } : i === 1 ? { status: 'pending' } : confirmed),
    );
    const api = createActionProvider(kind)!;
    const action = { ...input, kind };
    const q = await api.quote({ ...action, privateToken: 'secret-data' } as ActionRequest);
    assert.notEqual(q.id, quote.id);
    const stored = Object.fromEntries(Object.entries(q).reverse()) as ActionQuote;
    assert.deepEqual(await api.commit(action, stored), { status: 'pending' });
    assert.deepEqual(await api.status(action, stored), confirmed);
    assert(
      calls.every(
        (c) => c.host === 'https://orders.example' && c.method === 'POST' && !c.raw.includes('secret-data'),
      ),
    );
    assert.deepEqual(
      calls.map((c) => c.path),
      ['/igbot/quote', '/igbot/commit', '/igbot/status'],
    );
    assert.deepEqual(
      calls.map((c) => JSON.parse(c.raw)),
      [action, { id: input.id, kind, quote }, { id: input.id, kind, quoteId: quote.id }],
    );
  });

test('altered terms, price, action, account, provider or mode cannot be submitted', async (t) => {
  const calls = mock(t, gateway, (c) => signed(c, { quote }));
  const api = createActionProvider()!;
  const q = await api.quote(input);
  for (const change of [
    { total: '1.00' },
    { currency: 'USD' },
    { expiresAt: new Date(Date.now() + 999_999).toISOString() },
    { test: true },
    { summary: 'other' },
    { id: 'forged' },
    { terms: 'no refunds' },
  ]) {
    assert.equal((await api.commit(input, { ...q, ...change })).status, 'failed');
  }
  for (const change of [{ id: 'other' }, { kind: 'flight' as const }, { request: 'different' }]) {
    assert.equal((await api.commit({ ...input, ...change }, q)).status, 'failed');
  }
  process.env.IGBOT_ACTION_URL = 'https://other.example';
  assert.equal((await createActionProvider()!.commit(input, q)).status, 'failed');
  assert.equal(calls.length, 1);
});

test('expired, malformed, replayed or mismatched merchant quotes never become approvable', async (t) => {
  const calls = mock(
    t,
    gateway,
    (c, i) =>
      [
        signed(c, { quote: { ...quote, expiresAt: '2020-01-01T00:00:00Z' } }),
        signed(c, { quote: { ...quote, total: '-1.00' } }),
        signed(c, { quote: { ...quote, summary: 'Name\u202eSecret' } }),
        signed(c, { quote }, true),
        signed(c, { quote, id: 'other' }),
        signed(c, { quote, kind: 'stay' }),
        Response.json({ quote, secret: 'token' }),
        new Response('sensitive details', { status: 503 }),
      ][i],
  );
  for (let i = 0; i < 8; i++)
    await assert.rejects(createActionProvider()!.quote(input), { message: 'No verified quote available.' });
  assert.equal(calls.length, 8);
});

test('an uncertain or unsigned confirmation is never retried or treated as success', async (t) => {
  const calls = mock(t, gateway, (c, i) => {
    if (i === 0) return signed(c, { quote });
    if (i === 1) throw Error('private network error');
    if (i === 2) return signed(c, { status: 'confirmed' });
    if (i === 3) return signed(c, confirmed, true);
    if (i === 4) return signed(c, { ...confirmed, test: true });
    return signed(c, confirmed);
  });
  const api = createActionProvider()!;
  const q = await api.quote(input);
  assert.deepEqual(await api.commit(input, q), { status: 'unknown' });
  for (let i = 0; i < 3; i++) assert.deepEqual(await api.status(input, q), { status: 'unknown' });
  assert.deepEqual(await api.status(input, q), confirmed);
  assert.equal(calls.filter((c) => c.path.endsWith('/commit')).length, 1);
});

const segment = {
  origin: { iata_code: 'YVR' },
  destination: { iata_code: 'YYZ' },
  departing_at: '2099-06-01T10:00:00',
  arriving_at: '2099-06-01T18:01:00',
  operating_carrier: { name: 'Duffel Airways' },
  marketing_carrier: { iata_code: 'ZZ' },
  marketing_carrier_flight_number: '123',
  stops: [],
  passengers: [
    {
      cabin_class: 'economy',
      cabin_class_marketing_name: 'Economy Basic',
      baggages: [{ type: 'checked', quantity: 1 }],
    },
  ],
};
const offer = {
  id: 'off_test',
  live_mode: false,
  expires_at: expiresAt,
  total_amount: '244.76',
  total_currency: 'CAD',
  passenger_identity_documents_required: false,
  slices: [{ segments: [segment] }],
  passengers: [{ id: 'pas_1' }],
  conditions: { refund_before_departure: { allowed: false }, change_before_departure: null },
};
const order = {
  offer_id: offer.id,
  live_mode: false,
  total_amount: offer.total_amount,
  total_currency: offer.total_currency,
  metadata: { igbot_action: input.id },
  payment_status: { awaiting_payment: false, paid_at: '2099-01-01T10:00:00Z' },
  booking_reference: confirmed.reference,
};
const airQuote = [{ id: 'orq_test', live_mode: false }, [{ id: offer.id }], offer];
function flights(t: TestContext, ...responses: unknown[]) {
  const calls = mock(t, duffel, (c, i) => {
    const value = responses[i];
    if (value instanceof Error) throw value;
    return value instanceof Response
      ? value
      : Response.json({ data: value }, { status: c.path === '/air/orders' ? 201 : 200 });
  });
  return { api: createActionProvider('flight')!, calls };
}

test('Duffel prices a specific flight, verifies it again and books once from the configured balance', async (t) => {
  const { api, calls } = flights(t, ...airQuote, [], offer, order, [order]);
  const q = await api.quote(flight);
  assert.match(q.summary, /TEST.*ZZ123.*Duffel Airways.*YVR.*YYZ.*1 checked/);
  assert.match(q.terms, /Refund.*not allowed/);
  assert(!JSON.stringify(q).includes(passenger.email));
  assert.deepEqual(await api.commit(flight, q), { ...confirmed, test: true });
  assert.deepEqual(await api.status(flight, q), { ...confirmed, test: true });
  assert(
    calls.every(
      (c) =>
        c.host === 'https://api.duffel.com' &&
        c.headers.get('Duffel-Version') === 'v2' &&
        c.headers.get('Authorization') === 'Bearer ' + duffel.DUFFEL_ACCESS_TOKEN,
    ),
  );
  assert.deepEqual(JSON.parse(calls[0].raw).data.slices, [
    { origin: 'YVR', destination: 'YYZ', departure_date: '2099-06-01' },
  ]);
  assert.equal(calls[3].path, '/air/orders?offer_id=off_test');
  assert.equal(calls[4].path, '/air/offers/off_test');
  const writes = calls.filter((c) => c.path === '/air/orders' && c.method === 'POST');
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(writes[0].raw).data, {
    type: 'instant',
    metadata: { igbot_action: flight.id },
    selected_offers: [offer.id],
    payments: [{ type: 'balance', amount: '244.76', currency: 'CAD' }],
    passengers: [{ id: 'pas_1', ...passenger }],
  });
  assert(calls.filter((c) => c !== writes[0]).every((c) => !c.raw.includes(passenger.email)));
});

test('existing Duffel order returned instead of charging again and wrong request is never confirmed', async (t) => {
  const { api, calls } = flights(
    t,
    ...airQuote,
    [order],
    [{ ...order, metadata: { igbot_action: 'unknown' } }],
  );
  const q = await api.quote(flight);
  assert.deepEqual(await api.commit(flight, q), { ...confirmed, test: true });
  assert.equal((await api.status(flight, q)).status, 'unknown');
  assert(!calls.some((c) => c.path === '/air/orders'));
});

test('a Duffel reprice or changed passenger prevents purchase', async (t) => {
  const { api, calls } = flights(t, ...airQuote, [], { ...offer, total_amount: '251.45' });
  const q = await api.quote(flight);
  assert.equal((await api.commit(flight, q)).status, 'failed');
  process.env.IGBOT_DUFFEL_TRAVELLER = JSON.stringify({ ...passenger, email: 'changed@example.org' });
  assert.equal((await createActionProvider('flight')!.commit(flight, q)).status, 'failed');
  assert.equal(calls.length, 5);
  assert(!calls.some((c) => c.path === '/air/orders'));
});

test('Duffel rejects ambiguous flights, wrong route, wrong mode and trips requiring a passport', async (t) => {
  const variants = [
    { ...offer, live_mode: true },
    { ...offer, passenger_identity_documents_required: true },
    { ...offer, slices: [{ segments: [{ ...segment, origin: { iata_code: 'YXX' } }] }] },
  ];
  const { api, calls } = flights(t, ...variants.flatMap((value) => [...airQuote.slice(0, 2), value]));
  for (const request of [
    'book it',
    'YVR to YVR on 2099-01-01 · 1 adult',
    flight.request + ' · under $300 after 6pm',
    'YVR to YYZ 2099-01-32',
    'round trip YVR to YYZ 2099-01-01',
  ])
    await assert.rejects(api.quote({ ...flight, request }));
  assert.equal(calls.length, 0);
  for (const _ of variants) await assert.rejects(api.quote(flight));
  assert.equal(calls.length, 9);
});

for (const [error, status] of [
  [new Response('', { status: 202 }), 'pending'],
  [new Response('', { status: 422 }), 'failed'],
  [new Error('lost acknowledgement'), 'unknown'],
] as const) {
  test('Duffel order is ' + status + ' and only the status endpoint is used to reconcile it', async (t) => {
    const { api, calls } = flights(t, ...airQuote, [], offer, error, [order]);
    const q = await api.quote(flight);
    assert.equal((await api.commit(flight, q)).status, status);
    assert.equal((await api.status(flight, q)).status, 'confirmed');
    assert.equal(calls.filter((c) => c.path === '/air/orders').length, 1);
  });
}
