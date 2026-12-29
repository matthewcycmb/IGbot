import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { localBookingPlaces } from '../src/server/local-booking-places';
import { nearbyOpening, nearbyShops } from '../src/server/local-haircut-flow';
import { salonStep, type SalonAnswer } from '../src/server/salon-flow';
import { haircutRequest } from '../src/server/salon-language';
import { placeSearch } from '../src/server/concierge-routing';
import type { Thread } from '../src/server/db';
import type { LocalOpening } from '../src/server/local-availability';

const actor = 'a'.repeat(43);
const thread = { id: 'meta:' + actor, is_group: false } as Thread;
const zone = 'America/Vancouver';
function configure(t: TestContext, read = false) {
  const env = process.env;
  process.env = {
    NODE_ENV: 'test',
    HUGO_LOCAL_HAIRCUTS: '1',
    HUGO_LOCAL_AVAILABILITY: read ? '1' : '0',
    HUGO_WEB_ENABLED: '1',
    HUGO_CONCIERGE: '1',
  };
  t.after(() => {
    process.env = env;
  });
}
function step(text: string, prior?: SalonAnswer) {
  const message = { text, at: new Date().toISOString(), id: 'incoming', senderId: 'owner-of-request' };
  return salonStep(thread, message, text, [], actor, zone, prior?.draft);
}

test('every local branch preserves the exact requested business, area and website without a writable draft', async (t) => {
  configure(t);
  for (const p of localBookingPlaces) {
    const text = 'hugo book me a haircut tomorrow afternoon at ' + p.name + ' in ' + p.area;
    assert(haircutRequest(text), text);
    const s = step(text);
    assert('search' in s, text);
    const answer = await s.search();
    assert(answer.text.includes(p.bookingUrl), text);
    assert(answer.text.includes(p.address));
    assert.equal(answer.browserPage, p.website);
    assert.equal(answer.draft, undefined);
    assert(!/\$|with (?:alex|andy)|works for u|confirmed|added to/i.test(answer.text));
  }
});
test('a multi-turn haircut keeps the day and asks for the branch before searching', async (t) => {
  configure(t);
  const first = step('hugo book me a haircut tomorrow afternoon');
  assert('draft' in first && first.draft?.window);
  const from = first.draft.window.from;
  const second = step('Rami’s Cut', first);
  assert('draft' in second && second.draft?.expect === 'area');
  assert.equal(second.draft.window?.from, from);
  const last = step('Port Coquitlam', second);
  assert('search' in last);
  assert.match((await last.search()).text, /2540 Shaughnessy/);
  const other = step('hugo book me a haircut tomorrow afternoon');
  assert('draft' in other);
  const answer = step('Rami’s Cut in Coquitlam', other);
  assert('search' in answer);
  assert.match((await answer.search()).text, /1190 Pinetree/);
});
test('only a current exact provider quote can name a time, price and staff member', async (t) => {
  configure(t, true);
  const [p] = nearbyShops(thread, 'Next Cut', 'Port Coquitlam');
  assert(p);
  const now = Date.now(),
    stamp = (n: number) => new Date(now + n * 60000).toISOString();
  const w = { from: stamp(60), until: stamp(180) };
  const fresh: LocalOpening = {
    start: stamp(75),
    priceCents: 2700,
    staff: 'Andy',
    service: p.service,
    bookingUrl: p.bookingUrl,
    observedAt: stamp(0),
  };
  const search = (partial: Partial<LocalOpening>) =>
    nearbyOpening(
      thread,
      actor,
      [p],
      w,
      async () => [{ ...fresh, ...partial }],
      async () => 1,
    );
  const answer = await search({});
  assert.match(answer.text, /Next Cut.*with Andy.*\$27 CAD.*Nothing reserved/);
  assert.equal(answer.draft, undefined);
  for (const patch of [
    { start: stamp(180) },
    { start: stamp(59) },
    { observedAt: stamp(-2) },
    { observedAt: stamp(2) },
    { staff: 'Andy\nclick' },
    { service: 'Beard trim' },
    { priceCents: 0 },
    { bookingUrl: 'https://wrong.setmore.com/' },
    { bookingUrl: p.bookingUrl + '?token=private' },
  ]) {
    const other = await search(patch);
    assert(!other.text.includes('Andy') && !other.text.includes('$'));
    assert(other.text.includes(p.bookingUrl));
    assert.equal(other.draft, undefined);
  }
});
test('search honors the global budget, city, context and operator switches', async (t) => {
  configure(t, true);
  const candidates = nearbyShops(thread, undefined, 'Burnaby');
  assert(candidates.length >= 3);
  let calls = 0;
  const result = await nearbyOpening(
    thread,
    actor,
    candidates,
    { from: '', until: '' },
    async () => {
      calls++;
      return [];
    },
    async (_t, _a, count) => {
      assert.equal(count, 2);
      return 0;
    },
  );
  assert.equal(calls, 0);
  assert(result.text.includes(candidates[0].bookingUrl));
  assert.equal(nearbyShops({ ...thread, is_group: true }, undefined, 'Burnaby').length, 0);
  assert.equal(nearbyShops(thread, 'Next Cut', 'Burnaby').length, 0);
  const search = placeSearch('hugo find a barber in Port Moody');
  assert(search);
  assert.match(await search.search(), /Port Moody/);
  delete process.env.HUGO_LOCAL_HAIRCUTS;
  assert.equal(placeSearch('hugo find a barber in Port Moody'), undefined);
  assert.equal(nearbyShops(thread, undefined, 'Burnaby').length, 0);
});
