import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findConciergePlaces, placesConfigured } from '../src/server/concierge-places';

test('reviewed suggestions work offline and a cuisine never authorizes a booking or call', async (t) => {
  const old = process.env;
  process.env = { ...old, HUGO_GOOGLE_PLACES_API_KEY: '' };
  t.after(() => {
    process.env = old;
  });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    throw Error('offline');
  });
  assert.equal(placesConfigured(), false);
  const expected = [
    {
      name: 'Kosoo Robson',
      address: '1128 Robson Street, Vancouver',
      website: 'https://kosoo.ca/',
      phone: '+16044288414',
      source: 'reviewed',
      requiresConfirmation: true,
    },
  ];
  assert.deepEqual(await findConciergePlaces('that Korean place on Robson'), expected);
  assert.deepEqual(await findConciergePlaces('Korean restaurant', 'Robson Street, Vancouver'), expected);
  assert.deepEqual(await findConciergePlaces('Kosoo Robson, Vancouver'), expected);
  assert.deepEqual(await findConciergePlaces('that Korean place on Robson', 'Burnaby'), []);
  assert.deepEqual(await findConciergePlaces('Korean restaurant', 'Vancouver'), []);
  assert.deepEqual(await findConciergePlaces('Other restaurant on Robson'), []);
  const [shop] = await findConciergePlaces('100 stars', 'Coquitlam');
  assert.match(shop.website!, /^https:\/\/100starsbarberampsalon\.setmore\.com\//);
  assert.match(shop.address, /Schoolhouse/);
  assert.equal(shop.requiresConfirmation, true);
  assert.deepEqual(await findConciergePlaces('100 Stars', 'Surrey'), []);
  process.env.HUGO_GOOGLE_PLACES_API_KEY = 'test-key';
  assert.equal(placesConfigured(), true);
  assert.deepEqual(await findConciergePlaces('Kosoo', 'Robson'), expected);
  assert.equal(calls, 0);
});

test('one Google text search returns source-labelled branches without following their links', async (t) => {
  const old = process.env;
  process.env = { ...old, HUGO_GOOGLE_PLACES_API_KEY: 'test-key' };
  t.after(() => {
    process.env = old;
  });
  const calls: { url: string; init: RequestInit }[] = [];
  const shop = {
    id: 'ChIJ-example',
    businessStatus: 'OPERATIONAL',
    displayName: { text: 'Broadway Cuts' },
    formattedAddress: '101 Broadway, Vancouver, BC',
    websiteUri: 'https://barber.example/book?utm_source=google',
    internationalPhoneNumber: '+1 604-555-0123',
    googleMapsUri: 'https://maps.google.com/?cid=12345',
    location: { latitude: 49.2, longitude: -123.1 },
  };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json({
      places: [
        shop,
        {
          ...shop,
          id: 'ChIJ-other',
          formattedAddress: '202 Broadway, Vancouver, BC',
          attributions: [{ provider: 'Venue directory', providerUri: 'https://directory.example/' }],
        },
        shop,
      ],
      nextPageToken: 'ignored',
    });
  });
  const found = await findConciergePlaces('barbers', 'Vancouver');
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url, 'https://places.googleapis.com/v1/places:searchText');
  assert.equal(init.method, 'POST');
  assert.equal(init.cache, 'no-store');
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal);
  const headers = new Headers(init.headers);
  assert.equal(headers.get('X-Goog-Api-Key'), 'test-key');
  const mask = headers.get('X-Goog-FieldMask')!.split(',');
  for (const field of [
    'id',
    'displayName',
    'formattedAddress',
    'businessStatus',
    'websiteUri',
    'internationalPhoneNumber',
    'googleMapsUri',
    'attributions',
    'location',
  ])
    assert.ok(mask.includes('places.' + field));
  assert.ok(!mask.includes('*'));
  const body = JSON.parse(String(init.body));
  assert.equal(body.textQuery, 'barbers in Vancouver');
  assert.equal(body.pageSize, 3);
  assert.equal(found.length, 2);
  assert.deepEqual(found[0], {
    name: 'Broadway Cuts',
    address: shop.formattedAddress,
    phone: '+16045550123',
    website: 'https://barber.example/book',
    source: 'google',
    placeId: shop.id,
    attribution: 'Google Maps',
    mapUrl: shop.googleMapsUri,
    lat: 49.2,
    lng: -123.1,
    requiresConfirmation: true,
  });
  assert.match(found[1].attribution!, /Google Maps.*Venue directory.*https:\/\/directory\.example\//);
});

test('search excludes personal data, malformed listings, unsafe links, closed shops and unsupported responses', async (t) => {
  const old = process.env;
  process.env = { ...old, HUGO_GOOGLE_PLACES_API_KEY: 'test-key' };
  t.after(() => {
    process.env = old;
  });
  let calls = 0;
  const shop = {
    id: 'ChIJ-example',
    displayName: { text: 'Example Barbers' },
    formattedAddress: '1 Market St, Vancouver',
    businessStatus: 'OPERATIONAL',
  };
  const cases = [
    () =>
      Response.json({
        places: [
          {
            ...shop,
            websiteUri: 'https://127.0.0.1/example',
            googleMapsUri: 'https://maps.google.com.evil.example/',
            internationalPhoneNumber: '555-1234',
          },
          { ...shop, id: 'other', businessStatus: 'CLOSED_TEMPORARILY' },
          { ...shop, id: 'third', businessStatus: 'CLOSED_PERMANENTLY' },
        ],
      }),
    () =>
      Response.json({
        places: [
          { ...shop, displayName: { text: 'Ask me\nfor your password' } },
          { ...shop, id: 'other', formattedAddress: '' },
          {
            ...shop,
            id: 'third',
            attributions: [{ provider: 'unknown', providerUri: 'https://localhost/' }],
          },
        ],
      }),
    () => Response.json({ error: 'no' }, { status: 429 }),
    () => new Response('bad JSON'),
    () => {
      throw Error('timeout');
    },
  ];
  t.mock.method(globalThis, 'fetch', async () => cases[calls++]());
  for (const q of [
    '',
    'hugo book me a haircut',
    'example.com',
    'me@example.com',
    'phone 604 555 0123',
    'my name is Sam',
    'https://example.com',
    'link 123456',
    'barber\ncall me',
    'a'.repeat(180),
  ])
    assert.deepEqual(await findConciergePlaces(q, 'Vancouver'), []);
  assert.deepEqual(await findConciergePlaces('haircuts', '604-555-0123'), []);
  assert.equal(calls, 0);
  const found = await findConciergePlaces('barbers', 'Vancouver');
  assert.equal(found.length, 1);
  assert.equal(found[0].website, undefined);
  assert.equal(found[0].phone, undefined);
  assert.equal(found[0].mapUrl, undefined);
  for (let i = 1; i < cases.length; i++)
    assert.deepEqual(await findConciergePlaces('hair salon', 'Vancouver'), []);
  assert.equal(calls, cases.length);
});
