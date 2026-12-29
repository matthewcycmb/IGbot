import assert from 'node:assert/strict';
import test from 'node:test';
import { verifySetmoreReceipt } from '../src/server/setmore-receipt';

// The public summary and timezone are from the Coquitlam guest form. All
// completion language, IDs and contradictory states below are fixtures.
const start = '2026-12-29T17:00:00.000Z';
const slot = { id: String(Date.parse(start)), start, priceCents: 2500 };
const date = 'Tuesday 29 December 2026';
const summary =
  '100 stars Barber shop & Salon \u200b 5.0 \u200b 20 reviews #403-100 schoolhouse st Coquitlam, British Columbia V3K6V9 Summary Summary Hair Cut With Alex $25 Tuesday 29 December 2026\u00a010:00 AM \u200b Total to pay $25';
const receipt = 'Booking confirmed!\nBooking ID: SM-4812\n' + summary;

test('matches the full guest receipt against the Vancouver slot and emits only its booking ID', () => {
  assert.equal(verifySetmoreReceipt(receipt, slot), 'SM-4812');
  assert.equal(
    verifySetmoreReceipt(
      receipt
        .replace('Booking confirmed!', 'Your appointment has been booked.')
        .replace(date, 'Tuesday, December 29, 2026 at')
        .replaceAll('$25', '$25.00 CAD'),
      slot,
    ),
    'SM-4812',
  );
  assert.equal(verifySetmoreReceipt(receipt.replaceAll('$25', ''), slot), 'SM-4812');
  assert.equal(
    verifySetmoreReceipt(receipt.replace('10:00 AM', '10:30 AM'), {
      ...slot,
      start: '2026-12-29T17:30:00Z',
      id: String(Date.parse('2026-12-29T17:30:00Z')),
    }),
    'SM-4812',
  );
});

test('a quote, mixed result or untrusted reference cannot be a receipt', () => {
  for (const text of [
    summary,
    'Booking confirmed!\n' + summary,
    'Booking ID: SM-4812\n' + summary,
    receipt.replace('Booking confirmed!', 'Booking confirmed?'),
    receipt.replace('Booking confirmed!', 'Booking not confirmed'),
    receipt.replace('Booking confirmed!', 'Confirm booking'),
    receipt.replace('SM-4812', 'https://example.com/private?token=sm'),
    receipt.replace('SM-4812', 'SM-4812?token=private'),
    receipt.replace('SM-4812', 'SM-4812/other'),
    receipt.replace('SM-4812', 'pending'),
    receipt.replace('SM-4812', '0000'),
    receipt.replace('Booking confirmed!', 'Booking confirmed only after the shop approves.'),
    receipt.replace('Booking confirmed!', 'Booking confirmed if you pay.'),
    receipt.replace('SM-4812', 'x'.repeat(65)),
    ...[
      'Booking ID: SM-4023',
      'Appointment ID: Other-11',
      'Booking failed',
      'Error',
      'Waitlist',
      'Awaiting approval',
      'No booking confirmed',
      'An appointment was canceled',
      'Payment required',
      'Deposit required',
      'Subject to availability',
      'Verification required',
      'Tentative',
      'Pending',
      'Action required',
      'Payment due',
      'Your booking was declined',
      'Booking could not be completed',
      'The appointment is on hold',
      'Awaiting confirmation',
      'Not available',
      'Booking unsuccessful',
    ].map((detail) => receipt + '\n' + detail),
  ])
    assert.equal(verifySetmoreReceipt(text, slot), undefined, text);
});

test('mismatched shop, service, staff, date, time or price fails closed', () => {
  for (const [from, to] of [
    ['100 stars', '200 stars'],
    ['Coquitlam', 'Vancouver'],
    ['Hair Cut', 'Skin Fade'],
    ['With Alex', 'With Sam'],
    ['With Alex', 'With Alex or Sam'],
    ['With Alex', 'With Alex B.'],
    ['#403-100 schoolhouse st', '#202-100 robson st'],
    ['Tuesday', 'Friday'],
    ['29 December', '28 December'],
    ['2026', '2027'],
    [date, ''],
    ['10:00 AM', '11:00 AM'],
    ['10:00 AM', '10:00 PM'],
    ['10:00 AM', '10:00 AM ET'],
    ['10:00 AM', '10:00 AM or 10:30 AM'],
    [date, date + ' or Wednesday 30 December 2026'],
    ['$25', '$25.01'],
    ['$25', '$125'],
    ['$25', 'USD 25'],
    ['$25', 'US$25'],
    ['$25', 'CA$25.999'],
    ['Total to pay $25', 'Total to pay $26'],
    ['Total to pay $25', 'Total to pay 26 CAD'],
    ['Total to pay $25', 'Total to pay 26'],
    ['Total to pay $25', 'Total to pay €25'],
  ])
    assert.equal(verifySetmoreReceipt(receipt.replace(from, to), slot), undefined, to);
  assert.equal(verifySetmoreReceipt(receipt, { ...slot, start: 'bad' }), undefined);
  assert.equal(verifySetmoreReceipt(receipt, { ...slot, priceCents: 2600 }), undefined);
});
