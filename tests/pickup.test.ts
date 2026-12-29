import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { findPickup, pickupEnabled, quotePickup, submitPickup } from '../src/server/pickup';
import { pickupRequest, pickupIntake, validPickup, finishPickup } from '../src/server/pickup-intake';

const actor = 'a'.repeat(43);
const yes = async () => true;
const no = async () => false;
const message = 'Hugo, get me 2 cheese pizzas from River Pizza in 98101 for pickup';
const contact = { name: 'Sample Person', phone: '+12025550123' };
const search = { quantity: 2, item: 'cheese pizzas', restaurant: 'River Pizza', zip: '98101' };
function mock(t: TestContext) {
  const saved = process.env;
  process.env = {
    NODE_ENV: 'test',
    HUGO_CONCIERGE: '1',
    HUGO_MEALME_SEARCH: '1',
    MEALME_API_KEY: 'synthetic',
    HUGO_MEALME_ORDERS: '1',
    HUGO_MEALME_OPERATOR_ACTOR: actor,
    HUGO_MEALME_ORDER_LIMIT_CENTS: '2500',
  };
  t.after(() => {
    process.env = saved;
  });
  const service = { id: 'grubhub', name: 'Grubhub' };
  const account = {
    environment: 'live',
    apiCallCents: 0,
    balanceCents: 5000,
    currency: 'usd',
    dailyOrders: { remainingCents: 5000 },
    billing: { apiCallsFree: true, usageCreditCents: 5 },
  };
  const restaurant = {
    service,
    id: 'r1',
    name: 'River Pizza',
    address: '42 Main Street, Seattle, WA 98101',
    isOpen: true,
    cuisines: ['Pizza'],
    orderable: true,
    merchantType: 'restaurant',
  };
  const dish = { name: 'Cheese Pizzas', id: 'p1', priceCents: 1000, groups: [] as unknown[] };
  const restaurants = [restaurant];
  const quote = {
    service,
    quoteId: randomUUID(),
    restaurantName: restaurant.name,
    externalCustomerId: '',
    fulfillmentType: 'pickup',
    realOrder: true,
    checkoutMode: 'submit',
    checkoutUsageCredits: 20,
    quote: {
      subtotalCents: 2000,
      deliveryFeeCents: 0,
      serviceFeeCents: 100,
      taxCents: 200,
      tipCents: 0,
      totalCents: 2300,
      currency: 'usd',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    },
  };
  const receipt = {
    id: randomUUID(),
    service,
    quoteId: quote.quoteId,
    externalCustomerId: '',
    restaurantName: restaurant.name,
    fulfillmentType: 'pickup',
    status: 'confirmed',
    providerOrderId: 'TEST1234',
    totalCents: 2300,
    items: [{ name: dish.name, quantity: 2 }],
  };
  const calls: { path: string; init: RequestInit }[] = [];
  const options = { lost: false, missing: false };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.replace(/^\/api\/v2/, '');
    calls.push({ path, init });
    const ok = (data: unknown) => Response.json({ data });
    if (path === '/account') return ok(account);
    if (path === '/restaurants/search')
      return ok({ restaurants, location: { latitude: 47, longitude: -122 } });
    if (path === '/restaurants/r1/menu') return ok({ service, restaurantId: 'r1', items: [dish] });
    if (path === '/orders/quote') {
      quote.externalCustomerId = receipt.externalCustomerId = JSON.parse(
        String(init.body),
      ).externalCustomerId;
      return ok(quote);
    }
    if (path === '/quotes/' + quote.quoteId) return ok(quote);
    if (path === '/orders') {
      if (options.lost) throw new Error('synthetic lost response');
      return ok({ id: receipt.id, status: 'placing' });
    }
    if (path === '/orders/by-key' && !options.missing) return ok({ id: receipt.id });
    if (path === '/orders/' + receipt.id) return ok(receipt);
    return new Response(null, { status: 404 });
  });
  return {
    account,
    restaurant,
    restaurants,
    dish,
    quote,
    receipt,
    calls,
    options,
    writes: () => calls.filter((c) => c.path === '/orders'),
  };
}
async function prepare() {
  const selection = await findPickup(search);
  assert.ok(selection);
  const quote = await quotePickup(selection, contact, actor);
  assert.ok(quote);
  return quote;
}
test('private MealMe draft asks for missing info, quotes the exact basket and cannot spend until delivery', async (t) => {
  const f = mock(t);
  assert.equal(pickupRequest(message, actor), true);
  const initial = await pickupIntake('Order takeout', actor, {});
  assert.equal(initial?.draft?.step, 'details');
  const address = await pickupIntake(message, actor, {}, initial?.draft);
  assert.equal(address?.draft?.step, 'contact');
  assert.match(address!.text, /first and last name and US phone/);
  const q = await pickupIntake('Sample Person, (202) 555-0123', actor, {}, address?.draft);
  assert.equal(q?.draft?.step, 'approve');
  assert.match(q!.text, /\$24\.00 USD from the workspace wallet/);
  assert.match(q!.text, /\$1\.00 MealMe fee/);
  assert.doesNotMatch(JSON.stringify(q), /Sample Person|5550123|synthetic/);
  const request = JSON.parse(String(f.calls.at(-1)?.init.body));
  assert.deepEqual(request.recipient, contact);
  assert.deepEqual(request.deliveryAddress, {
    line1: '42 Main Street',
    city: 'Seattle',
    state: 'WA',
    postalCode: '98101',
  });
  assert.deepEqual(request.items, [{ id: 'p1', quantity: 2, optionIds: [] }]);
  assert.equal(request.confirmRealOrder, undefined);
  for (const msg of ['yes', 'cancel', 'order $23.00', 'order $24.00 if open']) {
    const reply = await pickupIntake(msg, actor, {}, q?.draft);
    assert.equal(reply?.draft?.delivery, undefined);
  }
  const approved = await pickupIntake('order $24.00', actor, {}, q?.draft);
  const draft = approved?.draft;
  assert.ok(draft?.delivery && draft.step === 'approve');
  assert.equal(validPickup(draft), false);
  draft.delivery = { approval: 'message', prompt: { id: 'reply', text: q!.text } };
  assert.ok(validPickup(draft));
  assert.equal(f.writes().length, 0);
  const claims: string[] = [];
  const reply = await finishPickup(
    draft,
    actor,
    async (id, source) => {
      claims.push(id, source);
      return true;
    },
    yes,
  );
  assert.match(reply, /Confirmed for pickup at River Pizza! Order #TEST1234/);
  assert.deepEqual(claims, [draft.actionId, 'mealme:' + f.quote.quoteId]);
  assert.equal(f.writes().length, 1);
  assert.equal(new Headers(f.writes()[0].init.headers).get('Idempotency-Key'), draft.actionId);
  assert.deepEqual(JSON.parse(String(f.writes()[0].init.body)), {
    quoteId: f.quote.quoteId,
    confirmRealOrder: true,
    maxTotalCents: 2300,
  });
  assert.equal(f.calls.at(-1)?.path, '/orders/' + f.receipt.id);
  assert.ok(f.calls.every((c) => c.init.redirect === 'error' && c.init.cache === 'no-store'));
});
test('no operator, unconfigured spending limit, paid lookups, non-pickup and sensitive inputs fail closed', async (t) => {
  const f = mock(t);
  for (const setting of [
    'HUGO_MEALME_OPERATOR_ACTOR',
    'HUGO_CONCIERGE',
    'HUGO_MEALME_SEARCH',
    'HUGO_MEALME_ORDERS',
    'HUGO_MEALME_ORDER_LIMIT_CENTS',
    'MEALME_API_KEY',
  ]) {
    const value = process.env[setting]!;
    delete process.env[setting];
    assert.equal(pickupEnabled(), false);
    assert.equal(await pickupIntake(message, actor, contact), undefined);
    process.env[setting] = value;
  }
  assert.equal(await pickupIntake(message, 'guest', contact), undefined);
  for (const text of [
    'Order takeout with my credit card',
    'Order a pickup if open',
    'Order delivery',
    'Find pizza for pickup in 98101',
    'Order test pickup',
    'Order takeout https://example.org',
  ]) {
    assert.equal(await pickupIntake(text, actor, contact), undefined);
  }
  assert.equal(await findPickup({ ...search, item: 'beer' }), undefined);
  assert.equal(await findPickup({ ...search, quantity: 6 }), undefined);
  assert.equal(f.calls.length, 0);
  f.account.billing.apiCallsFree = false;
  assert.equal(await findPickup(search), undefined);
  assert.deepEqual(
    f.calls.map((c) => c.path),
    ['/account'],
  );
});
test('duplicate stores, substitute items, other ZIPs, choices or unexpected fees never qualify', async (t) => {
  const f = mock(t);
  f.restaurants.push({ ...f.restaurant, id: 'r2' });
  assert.equal(await findPickup(search), undefined);
  f.restaurants.pop();
  assert.equal(await findPickup({ ...search, zip: '98102' }), undefined);
  assert.equal(await findPickup({ ...search, item: 'Pizza' }), undefined);
  f.dish.groups.push({ min: 0, max: 1 });
  assert.equal(await findPickup(search), undefined);
  f.dish.groups = [];
  const selection = await findPickup(search);
  assert.ok(selection);
  assert.equal(await quotePickup(selection, contact, 'guest'), undefined);
  assert.equal(await quotePickup(selection, { ...contact, name: 'Single' }, actor), undefined);
  f.quote.quote.totalCents++;
  assert.equal(await quotePickup(selection, contact, actor), undefined);
  f.quote.quote.totalCents--;
  process.env.HUGO_MEALME_ORDER_LIMIT_CENTS = '2399';
  assert.equal(await quotePickup(selection, contact, actor), undefined);
  assert.equal(f.writes().length, 0);
});
test('rechecks fee, balance, permission, expiry, claim, and thread freshness before dispatch', async (t) => {
  const f = mock(t);
  const q = await prepare();
  const blocked = { status: 'stopped' };
  const run = (claim = yes, active = yes) => submitPickup(q, randomUUID(), claim, active);
  assert.deepEqual(await run(no), blocked);
  let live = true;
  assert.deepEqual(
    await run(
      async () => {
        live = false;
        return true;
      },
      async () => live,
    ),
    blocked,
  );
  f.quote.checkoutUsageCredits++;
  assert.deepEqual(await run(), blocked);
  f.quote.checkoutUsageCredits--;
  f.account.balanceCents = 2399;
  assert.deepEqual(await run(), blocked);
  f.account.balanceCents = 2400;
  f.quote.quote.expiresAt = new Date(0).toISOString();
  assert.deepEqual(await run(), blocked);
  f.quote.quote.expiresAt = q.expiresAt;
  assert.deepEqual(
    await run(async () => {
      process.env.HUGO_MEALME_ORDERS = '0';
      return true;
    }),
    blocked,
  );
  assert.equal(f.writes().length, 0);
});
for (const outcome of [
  'recovered',
  'missing',
  'refund',
  'pending',
  'substitution',
  'wrong total',
  'wrong customer',
]) {
  test('lost MealMe write reconciles once without resubmitting — ' + outcome, async (t) => {
    const f = mock(t);
    const q = await prepare();
    const key = randomUUID();
    f.options.lost = true;
    if (outcome === 'missing') f.options.missing = true;
    if (outcome === 'refund') Object.assign(f.receipt, { refundStatus: 'pending' });
    if (outcome === 'pending') f.receipt.status = 'placing';
    if (outcome === 'substitution') f.receipt.items[0].name = 'Other';
    if (outcome === 'wrong total') f.receipt.totalCents++;
    if (outcome === 'wrong customer') f.receipt.externalCustomerId = 'b'.repeat(43);
    const result = await submitPickup(q, key, yes, yes);
    assert.equal(result.status, outcome === 'recovered' ? 'verified' : 'uncertain');
    assert.equal(f.writes().length, 1);
    assert.equal(
      new Headers(f.calls.find((c) => c.path === '/orders/by-key')?.init.headers).get('Idempotency-Key'),
      key,
    );
  });
}
