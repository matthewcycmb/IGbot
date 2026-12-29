import assert from 'node:assert/strict';
import test from 'node:test';
import { localBookingPlaces, localHaircuts } from '../src/server/local-booking-places';
import { findConciergePlaces, searchGooglePlaces } from '../src/server/concierge-places';

test('each public salon lead has provenance, branch identity and a unique HTTPS booking destination', () => {
  const places = localBookingPlaces;
  assert(new Set(places.map((p) => p.name)).size >= 15);
  assert.equal(new Set(places.map((p) => p.id)).size, places.length);
  assert.equal(new Set(places.map((p) => p.bookingUrl)).size, places.length);
  assert.equal(new Set(places.map((p) => p.address)).size, places.length);
  for (const p of places) {
    assert(/^[a-z0-9-]+$/.test(p.id));
    assert(p.address.endsWith(', ' + p.area));
    assert(p.sources.includes(p.website));
    for (const raw of [p.website, p.bookingUrl, ...p.sources]) {
      const u = new URL(raw);
      assert.equal(u.href, raw);
      assert.equal(u.protocol, 'https:');
      assert.equal(u.username + u.password + u.search + u.hash + u.port, '');
    }
    assert.equal(localHaircuts(p.name, p.area).length, 1, p.name);
    assert.equal(localHaircuts(p.name, p.area)[0].id, p.id);
    assert(p.service);
    assert(p.priceCents === undefined || (Number.isInteger(p.priceCents) && p.priceCents > 0));
    assert(!('slots' in p || 'staff' in p || 'submitUrl' in p));
  }
  // A price range or starting price must never be promoted to an exact quote.
  assert.equal(localHaircuts('Blurred', 'Burnaby')[0].priceCents, undefined);
  assert.equal(localHaircuts('Seol Hair', 'Coquitlam')[0].priceCents, 4000);
});
test('calendar-specific cuts retain the exact service label and require a fresh price', () => {
  for (const [query, label] of [
    ['Diplex', 'Hair Cut & Styling'],
    ['Gold Star Fade', 'Skin fade & style ( Detailed Cut )'],
    ['MITM', 'Scissors only haircut.'],
  ]) {
    const [shop] = localHaircuts(query);
    assert.equal(shop.service, label);
    assert(shop.sources.includes(shop.bookingUrl));
    assert.equal(shop.priceCents, undefined);
  }
});
test('generic requests require a supported city and identical brand names preserve branch choice', () => {
  assert.equal(localHaircuts('Rami’s Cut').length, 2);
  assert.equal(localHaircuts('Ramis Cut', 'PoCo')[0].id, 'ramis-cut-poco');
  assert.equal(localHaircuts('Ramis Cut', 'Coquitlam, BC')[0].id, 'ramis-cut-coquitlam');
  assert(localHaircuts('haircut', 'Tri-Cities').length >= 10);
  assert(localHaircuts('hair salon', 'Port Moody').every((p) => p.area === 'Port Moody'));
  assert(localHaircuts('barbershop', 'new west').length >= 2);
  for (const [q, area] of [
    ['barber', ''],
    ['haircut', 'Vancouver'],
    ['NextCut', 'Coquitlam'],
    ['haircut', '604-555-0100'],
    ['JJ Barbershop', 'Port Coquitlam'],
    ['book me a haircut', 'Port Moody'],
    ['haircut', 'https://example.org/'],
  ])
    assert.deepEqual(localHaircuts(q, area), []);
});
test('the Google-only path never labels local suggestions as live results or sends complete DMs', async (t) => {
  const saved = process.env;
  process.env = { ...saved, HUGO_GOOGLE_PLACES_API_KEY: 'test-key' };
  t.after(() => {
    process.env = saved;
  });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_target: string, init: RequestInit) => {
    calls++;
    const q = JSON.parse(String(init.body)).textQuery;
    assert(['haircut in Port Moody', 'Next Cut Barbershop in Port Coquitlam'].includes(q));
    return Response.json({ places: [] });
  });
  assert.deepEqual(await searchGooglePlaces('book me a haircut', 'Port Moody'), []);
  assert.deepEqual(await searchGooglePlaces('haircut', '604-555-0123'), []);
  assert.equal(calls, 0);
  assert.deepEqual(await searchGooglePlaces('Next Cut Barbershop', 'Port Coquitlam'), []);
  assert.deepEqual(await findConciergePlaces('haircut', 'Port Moody'), []);
  assert.equal(calls, 2);
  delete process.env.HUGO_GOOGLE_PLACES_API_KEY;
  assert.deepEqual(await searchGooglePlaces('haircut', 'Port Moody'), []);
  const places = await findConciergePlaces('haircut', 'Port Moody');
  assert(
    places.length > 0 &&
      places.every(
        (p) =>
          p.source === 'reviewed' && p.requiresConfirmation && p.address.endsWith('Port Moody') && !p.placeId,
      ),
  );
  assert.equal(calls, 2);
});
