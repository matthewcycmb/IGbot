import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickupQuote } from '../src/server/hosted-pickup';
test('payment offers require a unique, exact pickup bundle and trusted merchant configuration', (t) => {
  const shop = {
    name: 'Sample Kitchen',
    id: 'sample-kitchen',
    timeZone: 'America/Vancouver',
    stripeSecret: 'whsec_' + 'a'.repeat(32),
    offers: [
      {
        item: 'cheeseburgers',
        quantity: 2,
        currency: 'CAD',
        totalCents: 2450,
        url: 'https://buy.stripe.com/FakeItem123',
        paymentLinkId: 'plink_FakeItem123',
      },
    ],
  };
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = {
    ...env,
    APPROVED_SCOPE: 'bot',
    IGBOT_DIRECT_MESSAGES: '1',
    META_DM_MODE: 'active',
    HUGO_WEB_AGENT: '1',
    HUGO_CONCIERGE: '1',
    HUGO_WEB_ENABLED: '1',
    HUGO_LINK_CHECKOUT: '1',
    HUGO_HOSTED_PICKUP: JSON.stringify([shop]),
  };
  const request = 'order me 2 cheeseburgers from sample kitchen';
  assert.equal(pickupQuote(request)?.offer.totalCents, 2450);
  for (const s of [
    'can you ' + request + '?',
    'hugo ' + request,
    'grab two cheeseburgers from Sample Kitchen for pickup',
  ])
    assert.ok(pickupQuote(s));
  for (const s of [
    'do not ' + request,
    request + ' tomorrow',
    request + ' with no onions',
    request + ' for delivery',
    request + ' https://evil.example',
    'i paid',
    request.replace('2', '3'),
    request.replace('2', ''),
    request.replace('sample', 'other'),
  ])
    assert.equal(pickupQuote(s), undefined, s);
  for (const raw of [
    '{',
    JSON.stringify([shop, shop]),
    JSON.stringify([{ ...shop, offers: [{ ...shop.offers[0], url: shop.offers[0].url + '?id=1' }] }]),
    JSON.stringify([
      { ...shop, offers: [{ ...shop.offers[0], url: 'https://buy.stripe.com.evil.example/abc' }] },
    ]),
  ]) {
    process.env.HUGO_HOSTED_PICKUP = raw;
    assert.equal(pickupQuote(request), undefined);
  }
  process.env.HUGO_HOSTED_PICKUP = JSON.stringify([shop]);
  process.env.HUGO_LINK_CHECKOUT = '0';
  assert.equal(pickupQuote(request), undefined);
});
