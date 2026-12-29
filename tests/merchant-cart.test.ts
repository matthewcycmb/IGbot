import assert from 'node:assert/strict';
import test from 'node:test';
import { namedProduct, shopTenant, verifiedCart } from '../src/server/merchant-cart';
import { GET as openCart } from '../src/app/cart/route';
const version = '2026-08-25';
const profile = (endpoint: string) => ({
  ucp: {
    version,
    services: { 'dev.ucp.shopping': [{ transport: 'mcp', version, endpoint }] },
    capabilities: {
      'dev.ucp.shopping.cart': [
        { version, spec: 'https://ucp.dev/' + version + '/specification/shopping/cart/' },
      ],
    },
  },
});
test('only the merchant’s published Shopify cart tenant is eligible', () => {
  const good = 'https://small-bakery.myshopify.com/api/ucp/mcp';
  assert.equal(shopTenant(profile(good)), 'small-bakery.myshopify.com');
  for (const url of [
    good + '?x=1',
    good + '#',
    good.replace('myshopify.com', 'myshopify.com.evil.test'),
    good.replace('https:', 'http:'),
    good.replace('small-bakery', 'x@y'),
    good.replace('myshopify.com', 'myshopify.com:88'),
  ])
    assert.equal(shopTenant(profile(url)), undefined);
  const invalid = profile(good);
  invalid.ucp.capabilities['dev.ucp.shopping.cart'] = [];
  assert.equal(shopTenant(invalid), undefined);
});
test('shopping requests preserve quantity and never guess a substitution or send chat context', () => {
  assert.deepEqual(namedProduct('hugo order me two Raspberry Dandy from East Van Jam?'), {
    quantity: 2,
    host: 'eastvanjam.com',
    name: 'east van jam',
    item: 'raspberry dandy',
  });
  for (const prefix of [
    'never order me',
    'don’t order',
    'what if i order',
    'could you not get me',
    'remind me to get',
    'purchase 0',
    'order 21',
    'order 2 without sugar',
    'order 1 extra',
    'order my phone number',
  ])
    assert.equal(namedProduct(prefix + ' raspberry dandy from east van jam'), undefined, prefix);
  assert(!namedProduct('buy 3 breakfast rolls from eastvanjam.com.evil.example'));
});
test('rejects wrong, partial, substituted, redirected or unverified carts', () => {
  const item = {
    page: new URL('https://example.ca/products/chocolate'),
    title: 'Chocolate',
    variant: 123456,
    quantity: 2,
    profile: {},
  };
  const url = 'https://example.ca/cart/c/mycart123?key=private123';
  const cart = {
    checkoutUrl: url,
    totalQuantity: 2,
    lines: {
      nodes: [
        {
          quantity: 2,
          merchandise: {
            id: 'gid://shopify/ProductVariant/123456',
            availableForSale: true,
            product: { handle: 'chocolate' },
          },
        },
      ],
    },
    cost: { subtotalAmount: { amount: '12.5', currencyCode: 'CAD' } },
  };
  const read = (changes = {}, other = {}) =>
    verifiedCart(item, {
      cartCreate: { cart: { ...cart, ...changes }, warnings: [], userErrors: [], ...other },
    });
  assert.deepEqual(read(), { url, total: '$12.50 CAD' });
  for (const changed of [
    url + '/redirect',
    url + '&redirect=evil',
    url.replace('example.ca', 'other.ca'),
    url.replace('/cart/c/', '/products/'),
    url.replace('https:', 'http:'),
  ])
    assert(!read({ checkoutUrl: changed }));
  assert(!read({ totalQuantity: 1 }));
  assert(!read({}, { warnings: [{ code: 'REDUCED' }] }));
  assert(!read({}, { userErrors: [{ code: 'OUT_OF_STOCK' }] }));
  assert(!read({ lines: { nodes: [...cart.lines.nodes, ...cart.lines.nodes] } }));
  assert(!read({ cost: { subtotalAmount: { amount: '0.00', currencyCode: 'CAD' } } }));
  const line = cart.lines.nodes[0];
  for (const change of [
    { id: 'gid://shopify/ProductVariant/456' },
    { availableForSale: false },
    { product: { handle: 'other' } },
  ])
    assert(!read({ lines: { nodes: [{ ...line, merchandise: { ...line.merchandise, ...change } }] } }));
});
test('landing page keeps previews inert and the handoff out of referrers', async () => {
  const a = openCart(),
    b = openCart();
  assert.match(a.headers.get('cache-control')!, /no-store/);
  assert.equal(a.headers.get('referrer-policy'), 'no-referrer');
  assert.notEqual(a.headers.get('content-security-policy'), b.headers.get('content-security-policy'));
  const html = await a.text();
  assert.match(html, /history.replaceState/);
  assert(html.indexOf('button.onclick') < html.indexOf("fetch('/cart'"));
  assert.doesNotMatch(html, /localStorage|sessionStorage|www\.shopify|myshopify|analytics\.js/);
});
