// Manual discovery audit. Run with node --import tsx scripts/check-local-places.mjs.
// Existing evidence is checked offline. Use --refresh only for an intentional live run.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';
import { localBookingPlaces } from '../src/server/local-booking-places.ts';

const directory = [
  {
    id: '100stars',
    name: '100 Stars Barber Shop & Hair Salon',
    area: 'Coquitlam',
    address: '#403-100 Schoolhouse St, Coquitlam',
    website: 'https://100starsbarberampsalon.setmore.com/',
  },
  ...localBookingPlaces,
];
const folder = new URL('../.local/launch/expansion/', import.meta.url);
const file = new URL('places-audit.json', folder);
const placeId = z.string().regex(/^[\w-]{1,255}$/);
const report = z
  .array(
    z.strictObject({
      id: z.string(),
      at: z.iso.datetime(),
      placeId,
      operational: z.boolean(),
      matchingHost: z.boolean(),
      city: z.boolean(),
    }),
  )
  .length(directory.length);
function verify(data) {
  const rows = report.parse(data);
  const names = new Set(rows.map((row) => row.id));
  if (
    !directory.every((p) => names.has(p.id)) ||
    names.size !== directory.length ||
    new Set(rows.map((row) => row.placeId)).size !== rows.length
  )
    throw Error('Missing or duplicated branch.');
  if (
    rows.some(
      (row) => !row.operational || !row.matchingHost || !row.city || Date.parse(row.at) > Date.now() + 60000,
    )
  )
    throw Error('Unexpected result.');
  return rows;
}

function host(raw) {
  const url = typeof raw === 'string' && URL.parse(raw);
  if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.port)
    return url.hostname.replace(/^www\./, '');
}
async function checkVenue(p, key) {
  const response = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(6000),
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'places.id,places.businessStatus,places.addressComponents,places.websiteUri',
    },
    body: JSON.stringify({
      textQuery: p.name + ', ' + p.address + ', BC, Canada',
      pageSize: 3,
      languageCode: 'en',
      regionCode: 'CA',
    }),
  });
  if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    throw Error();
  }
  const { places } = await response.json();
  if (!Array.isArray(places) || places.length > 3) throw Error();
  const expected = new Set([host(p.website), host(p.bookingUrl)].filter(Boolean));
  const matches = places.filter((row) => {
    if (
      !placeId.safeParse(row?.id).success ||
      row.businessStatus !== 'OPERATIONAL' ||
      !expected.has(host(row.websiteUri))
    )
      return false;
    if (!Array.isArray(row.addressComponents)) return false;
    const part = (type) =>
      row.addressComponents.find((c) => Array.isArray(c?.types) && c.types.includes(type));
    return (
      part('country')?.shortText === 'CA' &&
      part('administrative_area_level_1')?.shortText === 'BC' &&
      part('locality')?.longText === p.area
    );
  });
  if (matches.length !== 1) throw Error();
  return {
    id: p.id,
    at: new Date().toISOString(),
    placeId: matches[0].id,
    operational: true,
    matchingHost: true,
    city: true,
  };
}

async function run() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--refresh')) throw Error();
  if (!args.length) {
    let data;
    try {
      data = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (data !== undefined) {
      const rows = verify(JSON.parse(data));
      console.log('Verified saved Places evidence for', rows.length, 'unique branches. No network calls.');
      return;
    }
  }
  const key = process.env.HUGO_PLACES_DEMO_KEY;
  if (!key || !/^[\w-]{1,256}$/.test(key)) {
    console.error('Set HUGO_PLACES_DEMO_KEY for a manual demo lookup.');
    process.exitCode = 1;
    return;
  }
  const rows = [];
  for (const p of directory) {
    if (rows.length) await wait(250);
    try {
      rows.push(await checkVenue(p, key));
    } catch {
      console.error('Unable to verify branch', p.id);
      throw Error();
    }
  }
  // Never replace good evidence with a partial, malformed or ambiguous run.
  verify(rows);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const tmp = new URL('places-audit-' + randomUUID() + '.tmp', folder);
  await writeFile(tmp, JSON.stringify(rows, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  try {
    await rename(tmp, file);
  } catch (error) {
    await unlink(tmp);
    throw error;
  }
  console.log('Verified Google Places for', rows.length, 'unique branches.');
}
// Provider errors may include response bodies or request metadata.
run().catch(() => {
  console.error('Places audit failed. Previous evidence left unchanged.');
  process.exitCode = 1;
});
