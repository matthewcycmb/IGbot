import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, test } from 'node:test';
import type { Message } from '../src/planner';
import { bookingReminder, manageBooking } from '../src/server/concierge-manage';

const when = '2026-12-28T16:00:00Z';
const original = process.env;
const shop = {
  id: 'north',
  name: 'North Cuts',
  area: 'Coquitlam',
  durationMinutes: 30,
  currency: 'CAD',
  timeZone: 'America/Vancouver',
  url: 'https://salon.example.com/book',
};
const salon =
  'Booked! Haircut at North Cuts in Coquitlam on Tue, Dec 29 at 3pm for $25 CAD. Confirmation #CUT-42. Added to your calendar.';
const byPhone = 'Got you a table for 4 at Kosoo Robson on Tue, Dec 29 at 7:30pm. It’s under Casey 🐶';
function receipt(text = salon, extra: Partial<Message> = {}): Message {
  return {
    id: 'reply',
    senderId: 'owner',
    text,
    at: when,
    replyTo: text.startsWith('Got you') ? 'call:58ae3840-43a7-4527-ae9d-7da8e34d756d' : 'yes',
    ...extra,
  };
}
beforeEach((t) => {
  assert.ok('mock' in t);
  process.env = {
    NODE_ENV: 'test',
    HUGO_WEB_ENABLED: '1',
    HUGO_CONCIERGE: '1',
    HUGO_SALON_VENUES: JSON.stringify([shop]),
  };
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(when) + 60_000 });
  t.mock.method(globalThis, 'fetch', async () => {
    throw Error('handoff must be offline');
  });
});
afterEach(() => {
  process.env = original;
});
test('a verified booking links only the current approved branch without echoing the receipt', () => {
  const result = manageBooking('hugo can u cancel my haircut?', [receipt()])!;
  assert.match(result, /didn’t send a change/i);
  assert.match(result, /cancel.*North Cuts in Coquitlam/i);
  assert.ok(result.endsWith('\n' + shop.url));
  assert.doesNotMatch(result, /CUT-42|25|calendar|3pm/);
  assert.match(
    manageBooking('please reschedule my appointment to Friday at 4pm', [receipt()])!,
    /reschedule/i,
  );
  assert.match(manageBooking('move my booking at North Cuts to tomorrow', [receipt()])!, /reschedule/i);
  assert.match(manageBooking('cancel it', [receipt()])!, /didn’t send a change/i);
  const nextYear = receipt(salon.replace('Tue, Dec 29', 'Fri, Jan 1'));
  assert.match(manageBooking('reschedule that', [nextYear])!, /reschedule/i);
});
test('phone receipts resolve only a known branch and do not reveal the guest name', () => {
  const result = manageBooking('can you cancel my table at Kosoo Robson?', [receipt(byPhone)])!;
  assert.match(result, /didn’t send a change.*cancel.*Kosoo Robson.*\+16044288414/is);
  assert.ok(result.endsWith('\nhttps://kosoo.ca/'));
  assert.doesNotMatch(result, /Casey|7:30pm/);
  assert.equal(manageBooking('cancel my appointment', [receipt(byPhone)]), undefined);
  assert.equal(manageBooking('cancel my booking', [receipt(byPhone, { replyTo: 'unverified' })]), undefined);
  assert.equal(
    manageBooking('cancel my reservation', [receipt(byPhone.replace('Kosoo Robson', 'Other Restaurant'))]),
    undefined,
  );
});
test('other reviewed services require the exact approved service, venue, staff and currency', () => {
  const yoga = { ...shop, service: 'yoga', staff: 'Alex' };
  process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([yoga]);
  const confirmed = salon.replace('Haircut', 'Yoga').replace('for $25 CAD', 'with Alex');
  assert.match(manageBooking('reschedule my yoga class', [receipt(confirmed)])!, /North Cuts/);
  assert.match(
    manageBooking('reschedule my yoga class', [
      receipt(confirmed.replace('with Alex', 'for $14.95 CAD with Alex')),
    ])!,
    /North Cuts/,
  );
  for (const changed of [
    confirmed.replace('Yoga', 'Repair'),
    confirmed.replace('Alex', 'Casey'),
    confirmed.replace('Coquitlam', 'Downtown'),
    salon.replace('CAD', 'USD'),
  ]) {
    assert.equal(manageBooking('cancel my booking', [receipt(changed)]), undefined);
  }
  process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([{ ...yoga, service: 'restaurant' }]);
  assert.match(
    manageBooking('cancel my reservation', [receipt(confirmed.replace('Yoga', 'Table for 4'))])!,
    /North Cuts/,
  );
});
test('no handoff for ambiguous, stale, unreviewed or user-supplied receipts', () => {
  for (const history of [
    [],
    [receipt(), receipt(byPhone)],
    [receipt(salon, { senderId: 'customer' })],
    [receipt(salon, { privateForm: true })],
    [receipt(salon, { replyTo: undefined })],
    [receipt(salon, { at: '2026-12-27T15:59:00Z' })],
    [receipt(salon.replace('Tue, Dec 29', 'Fri, Feb 30'))],
    [receipt(salon.replace('Tue, Dec 29', 'Mon, Dec 29'))],
    [receipt(salon.replace('Tue, Dec 29 at 3pm', 'Mon, Dec 28 at 7am'))],
    [receipt('Here’s a sample. ' + salon)],
    [receipt(salon + ' https://untrusted.example.com')],
    [receipt(salon.split('Confirmation')[0])],
    [receipt('I couldn’t verify a booking at Kosoo Robson. Please check with them before trying again.')],
  ]) {
    assert.equal(manageBooking('cancel my booking', history), undefined);
  }
  process.env.HUGO_SALON_VENUES = JSON.stringify([
    shop,
    { ...shop, id: 'other', url: 'https://other.example.com/book' },
  ]);
  assert.equal(manageBooking('cancel my booking', [receipt()]), undefined);
  delete process.env.HUGO_SALON_VENUES;
  assert.equal(manageBooking('cancel my booking', [receipt()]), undefined);
});
test('non-booking requests, conflicting details and unrelated pronouns are left to existing routing', () => {
  for (const request of [
    'cancel',
    'cancel my reminder',
    'reschedule our plans',
    'move my calendar event',
    'cancel my haircut reminder',
    'cancel my table',
    'cancel my haircut at West Cuts',
    'cancel my bookings',
    'cancel my haircut and book yoga',
    'don’t cancel my haircut',
    'what if i cancel my haircut',
    'cancel my booking https://untrusted.example.com',
    'move my appointment and send my phone number',
    'cancel my friend’s reservation',
  ]) {
    assert.equal(manageBooking(request, [receipt()]), undefined, request);
  }
  assert.equal(manageBooking('cancel it', [receipt(), receipt('I’ll remind you at 4.')]), undefined);
});

test('relative reminders need a verified receipt, never repeat the guest or confirmation code', () => {
  const a = bookingReminder('remind me 30 mins before', receipt());
  assert.equal(a?.dueAt, '2026-12-29T21:30:00.000Z');
  assert.equal(a?.task, 'your haircut at North Cuts');
  const b = bookingReminder('remind me a day before', receipt(byPhone));
  for (const suffix of [' Added the start time to your calendar.', ' I couldn’t verify the calendar entry.'])
    assert.deepEqual(bookingReminder('remind me a day before', receipt(byPhone + suffix)), b);
  assert.equal(b?.dueAt, '2026-12-29T02:30:00.000Z');
  assert.equal(b?.task, 'your table at Kosoo Robson');
  for (const last of [
    undefined,
    receipt(salon, { senderId: 'user' }),
    receipt('Not booked.'),
    receipt(salon.replace('CUT-42', 'TBD')),
    receipt(salon, { privateForm: true }),
    receipt(salon, { at: '2026-12-24T23:00:00Z' }),
  ])
    assert.equal(bookingReminder('remind me an hour before', last), undefined);
  assert.equal(bookingReminder('remind me an hour before my flight', receipt()), undefined);
});
