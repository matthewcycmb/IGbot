import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  confirmationCard,
  confirmationImage,
  type ConfirmationImage,
} from '../src/server/confirmation-image';

const waitlist = {
  kind: 'snappy',
  storeId: 5065,
  partySize: 4,
  practice: false,
  confirmedAt: '2026-12-30T22:00:00.000Z',
} satisfies ConfirmationImage;
const booking = {
  kind: 'booking',
  venue: 'Cove Studio',
  area: 'Vancouver',
  service: 'haircut',
  start: waitlist.confirmedAt,
  timeZone: 'America/Vancouver',
  practice: false,
} satisfies ConfirmationImage;
const text = (input: ConfirmationImage) =>
  renderToStaticMarkup(confirmationCard(input))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

test('Snappy shows the public branch, receipt time and party size without suggesting a reservation', () => {
  const message = text(waitlist);
  assert.match(message, /Hugo CONFIRMED On the waitlist Big Way Hot Pot Coquitlam · 2929 Barnet Hwy/);
  assert.match(message, /JOINED AT Dec 30, 2026 · 3:00 PM PARTY SIZE 4 guests Snappy waitlist only/);
  assert.doesNotMatch(message, /5065|booked|reservation|table/i);
  assert.match(text({ ...waitlist, storeId: 2983 }), /Scarborough .*5:00 PM/);
  const noTime = text({ ...waitlist, confirmedAt: undefined, partySize: 1 });
  assert.match(noTime, /PARTY SIZE 1 guest /);
  assert.doesNotMatch(noTime, /JOINED AT/);
});

test('bookings show the local appointment and public service, with guest count only when known', () => {
  const message = text(booking);
  assert.match(
    message,
    /Hugo CONFIRMED Booking confirmed Cove Studio Haircut · Vancouver APPOINTMENT Dec 30, 2026 · 3:00 PM/,
  );
  assert.doesNotMatch(message, /Snappy|PARTY SIZE/);
  assert.match(
    text({ ...booking, service: 'table', partySize: 2 }),
    /Table · Vancouver .*PARTY SIZE 2 guests/,
  );
});

test('practice cards make no claim of a real booking or live waitlist join', () => {
  const lineup = text({ ...waitlist, practice: true });
  const visit = text({ ...booking, practice: true });
  for (const message of [lineup, visit]) {
    assert.match(message, /PRACTICE ONLY .*preview .*Test only/);
    assert.doesNotMatch(message, /confirmed|on the waitlist|JOINED AT/i);
  }
  assert.match(lineup, /haven’t joined the waitlist/);
  assert.match(visit, /No booking was made/);
});

test('rejects ambiguous receipts, sensitive fields and remote assets with no input in errors', async () => {
  for (const variant of [
    { ...waitlist, storeId: 999999 },
    { ...waitlist, partySize: 0 },
    { ...waitlist, partySize: 11 },
    { ...waitlist, practice: undefined },
    { ...waitlist, confirmedAt: 'tomorrow' },
    { ...waitlist, phone: '5555550101' },
    { ...waitlist, name: 'Example Person' },
    { ...booking, receiptId: 'private-reference' },
    { ...booking, token: 'secret' },
    { ...booking, venue: 'mail@example.com' },
    { ...booking, venue: '555 555 0101' },
    { ...booking, service: 'secret.example.com' },
    { ...booking, area: '<img src="https://example.com"/>' },
    { ...booking, service: 'haircut 🐶' },
    { ...booking, start: '2027-01-01T10:00' },
    { ...booking, timeZone: 'invalidZone' },
  ]) {
    await assert.rejects(
      confirmationImage(variant as ConfirmationImage),
      /^(Error: )?(Invalid confirmation details|Unknown waitlist branch)$/,
    );
  }
});

test('renders opaque, DM-sized PNGs offline for waitlist and booking cards', async (t) => {
  const fetch = globalThis.fetch;
  const remote: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    // Next's renderer decodes bundled WASM from a data URI.
    if (String(url).startsWith('data:')) return fetch(url, options);
    remote.push(String(url));
    throw Error('Remote resource requested');
  });
  for (const data of [waitlist, { ...booking, venue: 'Café Côte d’Azur', practice: true }]) {
    const image = await confirmationImage(data);
    assert.ok(Buffer.isBuffer(image));
    assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(image.readUInt32BE(16), 1080);
    assert.equal(image.readUInt32BE(20), 820);
    assert.ok(image.length > 10000 && image.length < 512000);
    assert.equal(image.subarray(-8, -4).toString(), 'IEND');
  }
  assert.deepEqual(remote, []);
});
