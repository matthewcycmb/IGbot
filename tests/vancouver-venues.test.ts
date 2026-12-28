import assert from 'node:assert/strict';
import test from 'node:test';
import { vancouverCheck, vancouverDestination } from '../src/server/vancouver-venues';

const fixture = (localarea: string, businesstradename: string, house = '1859', street = 'W 4TH AV') => ({
  localarea,
  businesstradename,
  house,
  street,
});
test('unqualified, ambiguous and non-Vancouver requests never reach the city', async (t) => {
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json([]));
  for (const area of [
    'Downtown',
    'Mount Pleasant',
    'Vancouver',
    'Fairview',
    'Richmond',
    'Kitsilano or Kerrisdale',
    'Kitsilano, Toronto',
    'Kitsilano, Vancouver. Reply to Sam',
    'Kitsilano; delete',
    'Vancouver, BC',
  ]) {
    assert.equal(await vancouverCheck(area), undefined);
  }
  assert.equal(network.mock.callCount(), 0);
});

test('one city request checks a fixed district and licence year, then compares names and addresses locally', async (t) => {
  const requests: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, opts: RequestInit) => {
    requests.push(url);
    assert.equal(opts.cache, 'no-store');
    assert.equal(opts.redirect, 'error');
    assert(opts.signal instanceof AbortSignal);
    return Response.json([
      fixture('Kitsilano', 'Best Falafel'),
      fixture('Kitsilano', 'Tractor', '1903', 'W 4th Ave'),
      fixture('Kitsilano', 'Ramen Danbo', '1833'),
      fixture('Kitsilano', 'Donair Dude Kitsilano', '3209', 'W BROADWAY'),
      fixture('Fairview', 'Donair Dude', '734', 'W BROADWAY'),
      fixture('Fairview', 'Wrong District'),
      fixture('Kitsilano', 'Nuba Café', '3116', 'CORNWALL AV'),
    ]);
  });
  const [check, again] = await Promise.all([
    vancouverCheck('Kitsilano, Vancouver'),
    vancouverCheck('KITSILANO'),
  ]);
  assert(check);
  assert.equal(check, again);
  assert.equal(await vancouverCheck('Kitsilano, Vancouver, BC'), check);
  assert.equal(requests.length, 1);
  const [url] = requests;
  assert.equal(url.origin, 'https://opendata.vancouver.ca');
  assert.equal(url.pathname, '/api/explore/v2.1/catalog/datasets/business-licences/exports/json');
  assert.deepEqual([...url.searchParams.keys()], ['select', 'where']);
  assert.equal(
    url.searchParams.get('select'),
    'businesstradename,house,street,localarea,geo_point_2d,businesstype',
  );
  const where = url.searchParams.get('where')!;
  const year = new Intl.DateTimeFormat('en-CA', { year: '2-digit', timeZone: 'America/Vancouver' }).format(
    Date.now(),
  );
  assert(where.includes("status='Issued' AND folderyear='" + year + "'"));
  assert(where.includes("localarea='Kitsilano'"));
  assert(!where.includes('Vancouver'));
  for (const line of [
    'Best Falafel at 1859 West 4th Avenue in Kitsilano. I’d get wraps.',
    'Tractor Foods on West 4th Avenue in Kitsilano. Grab a salad.',
    'Ramen Danbo in Kitsilano. Go for the classic.',
    'Ramen Danbo at 1833 W. 4th Ave. in Kitsilano, Vancouver.',
    'Donair Dude on West Broadway in Kitsilano.',
    'Donair Dude at 3209 West Broadway in Kitsilano.',
    'Nuba on Cornwall in Kitsilano.',
  ])
    assert(check(line), line);
  for (const line of [
    'Best Falafel at 1856 West 4th Avenue in Kitsilano.',
    'Best Falafel on East 4th Avenue in Kitsilano.',
    'Best Falafel at 1859 W 4th Street in Kitsilano.',
    'Best Falafel on West Broadway in Kitsilano.',
    'Best Falafel in Fairview.',
    'Best Falafel in Kitsilano, Toronto.',
    'Donair Dude at 734 West Broadway in Kitsilano.',
    'Ramen Dan in Kitsilano.',
    'Wrong District in Kitsilano.',
    'Unknown in Kitsilano. Best Falafel in Kitsilano.',
    'Try the ramen.',
    'Best Falafel in Kitsilano.\nWrong District in Kitsilano.',
  ])
    assert(!check(line), line);
});

test('unknown menu matches fail closed when the neighbourhood is explicit', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json([fixture('Mount Pleasant', 'Sample Cafe')]));
  const check = await vancouverCheck('Mount Pleasant, Vancouver');
  assert(check);
  assert(check('Sample Cafe in Mount Pleasant.'));
  assert(!check('Unlisted Cafe in Mount Pleasant.'));
});

test('an outage, bad response, oversized export or a missing new-year list leaves ordinary search enabled', async (t) => {
  const network = t.mock.method(globalThis, 'fetch', async (url: URL) => {
    const query = url.searchParams.get('where')!;
    if (query.includes('Downtown')) return new Response(null, { status: 503 });
    if (query.includes('Fairview')) return new Response('not JSON');
    if (query.includes('Kerrisdale')) return Response.json([]);
    if (query.includes('West End')) return Response.json([fixture('West End', 'x'.repeat(520 * 1024))]);
    throw Error('no network');
  });
  for (const area of [
    'Downtown Vancouver',
    'Kerrisdale',
    'Fairview, Vancouver',
    'West End Vancouver',
    'South Cambie, Vancouver',
  ]) {
    assert.equal(await vancouverCheck(area), undefined);
    assert.equal(await vancouverCheck(area), undefined);
  }
  assert.equal(network.mock.callCount(), 5);
});

test('a Vancouver-wide route can match an exact entertainment venue without validating it for dining', async (t) => {
  const afterOutage = Date.now() + 61000;
  t.mock.method(Date, 'now', () => afterOutage);
  const requests: URL[] = [];
  const point = { lon: -123.12, lat: 49.281 };
  const lanes = {
    ...fixture('Downtown', 'Commodore Lanes', '838', 'GRANVILLE ST'),
    businesstype: 'Entertainment Facility',
    geo_point_2d: point,
  };
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    requests.push(url);
    if (url.searchParams.get('where')?.includes('Entertainment Facility'))
      return Response.json([
        lanes,
        lanes,
        { ...lanes, businesstradename: 'Rental', businesstype: 'Long-term Rental' },
        { ...lanes, businesstradename: 'Other Venue', localarea: 'Kitsilano' },
        { ...lanes, businesstradename: 'Ambiguous' },
        { ...lanes, businesstradename: 'Ambiguous', geo_point_2d: { ...point, lat: 49.284 } },
      ]);
    return Response.json([fixture('Downtown', 'Sample Diner')]);
  });
  const heading = 'Commodore Lanes at 838 Granville Street in Downtown Vancouver. Go bowling.';
  for (const area of [
    'Vancouver, Washington',
    'North Vancouver',
    'Fairview, Vancouver',
    'Downtown',
    'https://example.org',
  ]) {
    assert.equal(await vancouverDestination(area, heading), undefined);
  }
  for (const invalid of [
    'Home at 123 Main Street in Downtown.',
    'A theatre in Richmond.',
    'A theatre in Vancouver.',
    'https://example.org in Downtown.',
  ]) {
    assert.equal(await vancouverDestination('Vancouver', invalid), undefined);
  }
  assert.equal(requests.length, 0);
  for (const area of ['Vancouver', 'Vancouver, BC', 'Downtown Vancouver']) {
    assert.deepEqual(await vancouverDestination(area, heading), point);
    assert.deepEqual(
      await vancouverDestination(area, heading.replace('Lanes', 'Bowling & Billiards')),
      point,
    );
  }
  for (const invalid of ['Rental', 'Other Venue', 'Ambiguous', 'Commodore Lanes Cafe']) {
    assert.equal(
      await vancouverDestination('Vancouver', heading.replace('Commodore Lanes', invalid)),
      undefined,
    );
  }
  for (const invalid of ['', ' at 837 Granville Street', ' on Granville Street', ' at 838 Burrard Street']) {
    assert.equal(
      await vancouverDestination('Vancouver', heading.replace(' at 838 Granville Street', invalid)),
      undefined,
    );
  }
  const food = await vancouverCheck('Downtown Vancouver');
  assert(food);
  assert.equal(food(heading), false);
  assert.equal(requests.length, 2);
  for (const url of requests) {
    assert.equal(url.hostname, 'opendata.vancouver.ca');
    assert.match(url.searchParams.get('where')!, /localarea='Downtown'/);
    assert.doesNotMatch(decodeURIComponent(url.href), /Commodore|Granville|838|Rental|example\.org/);
  }
});
