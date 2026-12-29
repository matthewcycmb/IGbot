import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { providerHandoff } from '../src/server/provider-handoff';

const movie = 'hugo get me movie tickets at Cineplex Coquitlam';
const order = 'order food for pickup at Maple Cafe';
const food = { kind: 'food', name: 'Maple Cafe', url: 'https://order.toasttab.com/online/maple-cafe' };
beforeEach((t) => {
  assert.ok('mock' in t);
  const saved = process.env;
  process.env = { NODE_ENV: 'test', HUGO_CONCIERGE: '1' };
  t.after(() => {
    process.env = saved;
  });
  t.mock.method(globalThis, 'fetch', () => assert.fail('public handoff must be offline'));
});
test('reviewed local movie and barber links make no purchase or booking', () => {
  assert.match(
    providerHandoff(movie)!,
    /No tickets bought\.\nhttps:\/\/www\.cineplex\.com\/theatre\/cineplex-cinemas-coquitlam-and-vip$/,
  );
  assert.match(
    providerHandoff('find barbers on Fresha in Coquitlam')!,
    /Nothing booked yet\.\nhttps:\/\/www\.fresha\.com\/lp\/en\/bt\/barbershops\/in\/ca-vancouver\/coquitlam$/,
  );
  delete process.env.HUGO_CONCIERGE;
  assert.equal(providerHandoff(movie), undefined);
});
test('ambiguous, unrelated, private and conflicting requests stay out of checkout', () => {
  for (const q of [
    'I saw a movie at Cineplex Coquitlam',
    'get tickets for Cineplex Coquitlam or Richmond',
    movie + ' and Langley',
    movie + ' instead of Metrotown',
    movie + ' https://example.org',
    movie + ' my number is 604-555-0100',
    movie + ' for pickup',
    'get me tickets near Cineplex Coquitlam',
    'book a haircut at Cineplex Coquitlam',
    'cancel movie tickets at Cineplex Coquitlam',
    'get tickets at Cineplex Coquitlamville',
    'get the address for movie tickets at Cineplex Coquitlam',
    order,
  ])
    assert.equal(providerHandoff(q), undefined, q);
});
test('operator destinations must match category, have no credentials, session parameters or redirect paths and be unique', () => {
  process.env.HUGO_CHECKOUT_LINKS = JSON.stringify([food]);
  assert.ok(providerHandoff(order)?.endsWith(food.url));
  for (const url of [
    food.url + '?token=secret',
    food.url + '#session',
    food.url + '/pay',
    food.url + '/redirect',
    food.url + '/checkout',
    food.url.replace('order.', 'fake.order.'),
    food.url.replace('order.', 'user@order.'),
    'https://www.cineplex.com/movie/maple',
    'https://order.toasttab.com/online/../checkout',
    'http://127.0.0.1/online/maple',
  ]) {
    process.env.HUGO_CHECKOUT_LINKS = JSON.stringify([{ ...food, url }]);
    assert.equal(providerHandoff(order), undefined, url);
  }
  for (const config of ['{', JSON.stringify([food, food]), JSON.stringify([{ ...food, secret: 'secret' }])]) {
    process.env.HUGO_CHECKOUT_LINKS = config;
    assert.equal(providerHandoff(order), undefined);
  }
});
