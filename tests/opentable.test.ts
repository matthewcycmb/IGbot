import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createActionProvider } from '../src/server/action-provider';

const request = {
  id: 'action-1',
  kind: 'restaurant' as const,
  request: 'Test, Vancouver · 3 people · 2099-03-12 at 19:00',
};
const guest = {
  first_name: 'Sample',
  last_name: 'Diner',
  email_address: 'test@example.org',
  phone: { country_code: 'CA', number: '6045550111', phone_type: 'mobile' },
};
function setup(t: TestContext) {
  const prev = process.env;
  process.env = {
    NODE_ENV: 'test',
    OPENTABLE_CLIENT_ID: 'sample',
    OPENTABLE_CLIENT_SECRET: 'example',
    IGBOT_OPENTABLE_DINER: JSON.stringify(guest),
    IGBOT_OPENTABLE_RESTAURANTS: '{"Test, Vancouver":123}',
  };
  t.after(() => {
    process.env = prev;
  });
  const calls: { url: string; init: RequestInit }[] = [];
  const at = '2099-03-12T19:00';
  const slots = {
    time: at,
    availability_types: [
      {
        type: 'Standard',
        cancellationPolicy: {},
        diningArea: [{ id: 4, environment: 'Indoor', attributes: ['default'] }],
      },
    ],
  };
  const policy = { Type: 'General', Message: 'Ten minute grace period.' };
  const hold: { reservation_token: string; payment_method?: object } = { reservation_token: 'example' };
  const receipt = {
    date_time: at,
    party_size: 3,
    post_booking_required_action: 'None',
    confirmation_number: 987,
  };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    assert.equal(init.redirect, 'error');
    if (url.startsWith('https://oauth-pp.opentable.com/')) return Response.json({ access_token: 'mock' });
    assert(url.startsWith('https://platform.otqa.com/v2/'));
    if (url.includes('/availability/123?'))
      return Response.json({ rid: 123, party_size: 3, times_available: [slots] });
    if (url.endsWith('/booking-policies/123/2099-03-12/19:00/3?dinerContext=details'))
      return Response.json({ Policies: [policy] });
    if (url.endsWith('/booking/123/slot_locks')) return Response.json(hold);
    if (url.endsWith('/booking/123/reservations')) return Response.json(receipt);
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    throw Error();
  });
  assert.equal(
    createActionProvider('restaurant', 'Unlisted, Vancouver · 4 people · 2099-03-12 at 19:00'),
    undefined,
  );
  return { api: createActionProvider('restaurant', request.request)!, calls, policy, hold, slots, receipt };
}
test('OpenTable quotes read-only, then rechecks and books the exact table', async (t) => {
  const { api, calls } = setup(t);
  const q = await api.quote(request);
  assert.equal(q.test, true);
  assert.equal(q.total, '0.00');
  assert.equal(calls.length, 3);
  assert(calls.every((c) => c.init.method === 'GET'));
  assert.equal(q.provider, 'opentable');
  assert.equal((await api.commit(request, { ...q, provider: undefined })).status, 'failed');
  assert.match(calls[1].url, /include_credit_card_results=false/);
  assert.deepEqual(await api.commit(request, q), { status: 'confirmed', reference: '123-987', test: true });
  assert.equal(calls.length, 8);
  assert(!JSON.stringify(calls.slice(0, 7)).includes(guest.email_address));
  assert.equal(JSON.parse(String(calls[7].init.body)).email_address, guest.email_address);
  assert(new Headers(calls[7].init.headers).get('X-Request-Id'));
});
test('OpenTable refuses unknown restaurants, extra instructions and cancellation policies', async (t) => {
  const { api, calls, slots } = setup(t);
  for (const r of [request.request + ' · patio', request.request.replace('Test', 'Unknown')])
    await assert.rejects(api.quote({ ...request, request: r }));
  assert.equal(calls.length, 0);
  slots.availability_types[0].cancellationPolicy = { amount: 2000 };
  await assert.rejects(api.quote(request));
});
test('OpenTable declines changed terms before creating any lock', async (t) => {
  const { api, calls, policy } = setup(t);
  const q = await api.quote(request);
  policy.Message = 'Five minute grace period.';
  assert.equal((await api.commit(request, q)).status, 'failed');
  assert(calls.every((c) => c.init.method === 'GET'));
});
test('OpenTable releases any hold that unexpectedly requires a card', async (t) => {
  const { api, calls, hold } = setup(t);
  hold.payment_method = {};
  assert.equal((await api.commit(request, await api.quote(request))).status, 'failed');
  assert.equal(calls.at(-1)?.init.method, 'DELETE');
  assert(!calls.some((c) => c.url.endsWith('/reservations')));
});
test('OpenTable flags a mismatched receipt for review without retrying', async (t) => {
  const { api, calls, receipt } = setup(t);
  receipt.party_size = 2;
  assert.equal((await api.commit(request, await api.quote(request))).status, 'unknown');
  assert.equal(calls.filter((c) => c.url.endsWith('/reservations')).length, 1);
});
