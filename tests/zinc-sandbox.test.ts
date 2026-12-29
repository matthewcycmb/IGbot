import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { checkZincSandbox, runZincSandbox, zincRequest } from '../src/server/zinc-sandbox';

const key = 'zn_test_' + 'x'.repeat(32);
const id = randomUUID();
const orderId = randomUUID();
const orders = 'https://api.zinc.com/orders';
const base = 'https://zinc.com/shop/products/';
const command = 'hugo test checkout ' + base;
const accept = async () => true;
const products = [
  'test-success',
  'test-price-exceeded',
  'test-invalid-address',
  'test-out-of-stock',
] as const;
const shipping_address = {
  first_name: 'Sandbox',
  last_name: 'Agent',
  address_line1: '101 Market St',
  city: 'San Francisco',
  state: 'CA',
  postal_code: '94105',
  phone_number: '4155552671',
  country: 'US',
};

function setup(t: TestContext) {
  const original = process.env;
  process.env = { NODE_ENV: 'test', HUGO_ZINC_SANDBOX_KEY: key };
  t.after(() => {
    process.env = original;
  });
  const order = {
    id: orderId,
    metadata: { sandbox_id: id },
    status: 'order_placed',
    max_price: 2500,
    shipping_address,
    items: [{ url: base + 'test-success', quantity: 1, status: 'ordered' }],
    job_result: { success: true, price_components: { total: 2400 } },
  };
  const state = {
    calls: [] as { url: string; init: RequestInit }[],
    create: () => Response.json({ id: orderId, status: 'pending' }, { status: 201 }),
    read: () => Response.json(order),
  };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    state.calls.push({ url, init });
    return init.method === 'POST' ? state.create() : state.read();
  });
  return { order, state };
}

test('Zinc accepts only the four complete sandbox commands with the exact provider product URLs', () => {
  for (const p of products) assert.equal(zincRequest(command + p), p);
  for (const raw of [
    'test-success',
    command + 'test-success?variant=3',
    command + 'test-success#frag',
    command + 'other-product',
    command + 'test-success then buy it',
    command + 'test-success ' + command + 'test-success',
    'please ' + command + 'test-success',
    command.replace('https:', 'http:') + 'test-success',
    command.replace('zinc.com', 'zinc.com.unrelated.test') + 'test-success',
  ])
    assert.equal(zincRequest(raw), undefined);
});

test('Zinc blocks unapproved operations, non-test keys, arbitrary products and invalid identifiers before sending', async (t) => {
  const { state } = setup(t);
  let claims = 0;
  const claim = async () => {
    claims++;
    return true;
  };
  for (const bad of ['', 'zn_live_' + 'x'.repeat(32), key + '\nother', 'zn_test_']) {
    process.env.HUGO_ZINC_SANDBOX_KEY = bad;
    assert.equal((await runZincSandbox('test-success', id, claim)).status, 'stopped');
  }
  process.env.HUGO_ZINC_SANDBOX_KEY = key;
  assert.equal((await runZincSandbox('bad' as 'test-success', id, claim)).status, 'stopped');
  assert.equal((await runZincSandbox('test-success', 'no-id', claim)).status, 'stopped');
  assert.equal(claims, 0);
  assert.equal((await runZincSandbox('test-success', id, async () => false)).status, 'stopped');
  assert.equal(
    (
      await runZincSandbox('test-success', id, async () => {
        delete process.env.HUGO_ZINC_SANDBOX_KEY;
        return true;
      })
    ).status,
    'stopped',
  );
  assert.equal(state.calls.length, 0);
});

test('Zinc sends the documented fictional address only after claim and verifies an independent receipt', async (t) => {
  const { state } = setup(t);
  let claims = 0;
  assert.deepEqual(
    await runZincSandbox('test-success', id, async () => {
      assert.equal(state.calls.length, 0);
      return ++claims === 1;
    }),
    { status: 'verified', reference: 'ZN-' + orderId },
  );
  assert.equal(claims, 1);
  assert.deepEqual(
    state.calls.map((x) => [x.url, x.init.method]),
    [
      [orders, 'POST'],
      [orders + '/' + orderId, 'GET'],
    ],
  );
  for (const { init } of state.calls) {
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.credentials, 'omit');
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + key);
  }
  assert.deepEqual(JSON.parse(String(state.calls[0].init.body)), {
    products: [{ url: base + 'test-success', quantity: 1 }],
    shipping_address,
    max_price: 2500,
    idempotency_key: id,
    metadata: { sandbox_id: id },
  });
});

test('Zinc maps only documented rejected or failed outcomes, with no profile data in responses', async (t) => {
  const { order, state } = setup(t);
  for (const [p, reason] of [
    ['test-price-exceeded', 'max_price_exceeded'],
    ['test-out-of-stock', 'out_of_stock'],
  ] as const) {
    state.read = () =>
      Response.json({
        ...order,
        status: 'order_failed',
        items: [{ url: base + p, status: 'failed', quantity: 1 }],
        job_result: { success: false, error_type: reason, error: 'sensitive provider message' },
      });
    assert.deepEqual(await runZincSandbox(p, id, accept), { status: 'failed', reason });
  }
  state.calls.length = 0;
  state.create = () => Response.json({ error: { code: 'invalid_shipping_address' } }, { status: 400 });
  assert.deepEqual(await runZincSandbox('test-invalid-address', id, accept), {
    status: 'failed',
    reason: 'invalid_address',
  });
  assert.equal(state.calls.length, 1);
});

test('Zinc never reports success for a conflicting receipt, price, destination, quantity, or missing verification', async (t) => {
  const { order, state } = setup(t);
  const item = order.items[0];
  for (const change of [
    { id: randomUUID() },
    { metadata: { sandbox_id: randomUUID() } },
    { max_price: 3000 },
    { job_result: { success: true, price_components: { total: 2501 } } },
    { job_result: { success: false } },
    { items: [item, item] },
    { items: [{ ...item, quantity: 2 }] },
    { items: [{ ...item, url: base + 'test-out-of-stock' }] },
    { items: [{ ...item, status: 'cancelled' }] },
    { shipping_address: { ...shipping_address, country: 'CA' } },
    { status: 'cancelled_by_retailer' },
  ]) {
    state.read = () => Response.json({ ...order, ...change });
    assert.deepEqual(await runZincSandbox('test-success', id, accept), { status: 'uncertain' });
  }
  state.calls.length = 0;
  state.read = () => {
    throw Error('lost receipt');
  };
  assert.equal((await runZincSandbox('test-success', id, accept)).status, 'uncertain');
  assert.deepEqual(
    state.calls.map((c) => c.init.method),
    ['POST', 'GET'],
  );
});

test('Zinc reconciles a known duplicate by reading only the original order and never retries a lost write', async (t) => {
  const { state } = setup(t);
  const conflict = (id: string) => Response.json({ error: { details: { order_id: id } } }, { status: 409 });
  state.create = () => conflict(orderId);
  assert.equal((await runZincSandbox('test-success', id, accept)).status, 'verified');
  assert.deepEqual(
    state.calls.map((c) => c.init.method),
    ['POST', 'GET'],
  );
  for (const create of [
    () => conflict('../users'),
    () => {
      throw Error('lost write');
    },
  ]) {
    state.calls.length = 0;
    state.create = create;
    assert.deepEqual(await runZincSandbox('test-success', id, accept), { status: 'uncertain' });
    assert.deepEqual(
      state.calls.map((c) => c.init.method),
      ['POST'],
    );
  }
});

test('delayed Zinc receipts reconcile the claimed action with read-only requests across worker restarts', async (t) => {
  const { order, state } = setup(t);
  const different = { id: randomUUID(), metadata: { sandbox_id: randomUUID() } };
  let matches: (typeof different | typeof order)[] = [different, order];
  state.read = () =>
    state.calls.at(-1)?.url === orders ? Response.json({ orders: matches }) : Response.json(order);
  order.status = 'pending';
  assert.equal((await checkZincSandbox(id, 'test-success')).status, 'pending');
  order.status = 'order_placed';
  order.items[0].status = 'in_transit';
  assert.deepEqual(await checkZincSandbox(id, 'test-success'), {
    status: 'verified',
    reference: 'ZN-' + orderId,
  });
  assert.equal((await checkZincSandbox(id, 'test-out-of-stock')).status, 'uncertain');
  matches = [order, order];
  assert.equal((await checkZincSandbox(id, 'test-success')).status, 'uncertain');
  matches = [different];
  assert.equal((await checkZincSandbox(id, 'test-success')).status, 'uncertain');
  assert.equal(state.calls.length, 5);
  matches = [different, { id: orderId, metadata: { sandbox_id: id } }];
  assert.equal((await checkZincSandbox(id, 'test-success')).status, 'verified');
  assert.equal(state.calls.at(-1)?.url, orders + '/' + orderId);
  matches = [{ ...order, max_price: 7500 }];
  assert.equal((await checkZincSandbox(id, 'test-success')).status, 'uncertain');
  assert.equal(state.calls.length, 8);
  assert(
    state.calls.every(
      (c) => c.init.method === 'GET' && (c.url === orders || c.url === orders + '/' + orderId),
    ),
  );
  process.env.HUGO_ZINC_SANDBOX_KEY = 'zn_live_' + 'x'.repeat(32);
  assert.equal((await checkZincSandbox(id, 'test-success')).status, 'stopped');
  assert.equal(state.calls.length, 8);
});
