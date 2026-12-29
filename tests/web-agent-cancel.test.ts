import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConciergeVenue } from '../src/server/concierge-browser';
import { cancellationField, verifyCancellation } from '../src/server/web-agent-cancel';

const studio: ConciergeVenue = {
  id: 'studio',
  name: 'Sample Studio',
  area: 'Coquitlam',
  service: 'yoga',
  staff: 'Lee',
  url: 'https://studio.example.com/availability',
  submitUrl: 'https://studio.example.com/book',
  durationMinutes: 45,
  currency: 'CAD',
  timeZone: 'America/Vancouver',
};
const url = 'https://studio.example.com/cancel';
const heading = '<h1>Sample Studio, Coquitlam</h1>';
const form =
  heading +
  '<p>No cancellation fee.</p><form method="post" action="/cancel"><label>Booking reference<input type="text" name="booking_reference" required></label><button type="submit">Cancel booking</button></form>';
const receipt = heading + '<output>Booking #STU-19 cancelled.</output>';

test('only the exact reviewed same-origin cancellation form can collect a booking reference', () => {
  assert.equal(cancellationField(form, studio, url), 'booking_reference');
  const alternative =
    '<!doctype html><html lang="en"><head><title>Cancel booking</title><meta charset="utf-8"></head><body><main>' +
    form
      .replace('/cancel', url)
      .replace('Booking reference', 'Confirmation code')
      .replace('booking_reference', 'confirmation_code') +
    '</main></body></html>';
  assert.equal(cancellationField(alternative, studio, url), 'confirmation_code');
  for (const [from, to] of [
    ['post', 'get'],
    ['/cancel', '/book'],
    ['/cancel', 'https://other.example.com/cancel'],
    ['/cancel', '//studio.example.com/cancel'],
    ['<form', '<form action="/replace"'],
    ['type="submit"', 'type="button"'],
    ['<button', '<button formaction="/charge"'],
    ['<input', '<input type="hidden" name="extra"><input'],
    ['text', 'hidden'],
    ['required', 'required value="OTHER"'],
    ['booking_reference', 'email'],
    ['Booking reference', 'Email'],
    ['required', 'disabled'],
    ['Cancel booking', 'Cancel all bookings'],
    ['Studio', 'Shop'],
    ['Coquitlam', 'Vancouver'],
    ['No cancellation fee.', 'No cancellation fee if you rebook.'],
    ['No cancellation fee.', ''],
    ['No cancellation fee.', 'Cancellation fee $10.'],
    ['<p>', '<p hidden>'],
  ])
    assert.throws(() => cancellationField(form.replace(from, to), studio, url), /Unsupported/, to);
  for (const html of [
    form + form,
    form + '<script>submit()</script>',
    form + '<p>Accept our terms</p>',
    form + '<a href="/">Next</a>',
    form + 'a'.repeat(131072),
  ]) {
    assert.throws(() => cancellationField(html, studio, url), /Unsupported/);
  }
  const other = 'https://other.example.com/cancel';
  assert.throws(() => cancellationField(form.replace('/cancel', other), studio, other));
});

test('a discovered checkout cannot double as the cancellation endpoint', () => {
  const venue: ConciergeVenue = { ...studio, navigate: true, discoverSubmit: true };
  delete venue.submitUrl;
  const field = (path: string) =>
    cancellationField(form.replace('/cancel', path), venue, new URL(path, venue.url).href);
  for (const path of ['/cancel', '/bookings/cancel', '/en-ca/guest/cancel-reservation']) {
    assert.equal(field(path), 'booking_reference');
  }
  for (const path of [
    '/book',
    '/guest/appointments/create',
    '/reserve',
    '/en-us/online/bookings/submit',
    '/manage',
  ]) {
    assert.throws(() => field(path), /Unsupported/, path);
  }
});

test('a cancellation receipt must unambiguously identify the right merchant, location, action and reference', () => {
  assert(verifyCancellation(receipt, studio, 'STU-19'));
  assert(
    verifyCancellation(
      receipt.replace('Booking', 'Appointment').replace('cancelled', 'canceled'),
      studio,
      'STU-19',
    ),
  );
  for (const html of [
    form,
    receipt + receipt,
    receipt + '<p>Cancellation pending</p>',
    receipt + '<script>void 0</script>',
    receipt.replace('STU-19', 'STU-190'),
    receipt.replace('STU-19', 'stu-19'),
    receipt.replace('STU-19', 'STU-18'),
    receipt.replace('Booking', 'Test booking'),
    receipt.replace('cancelled', 'not cancelled'),
    receipt.replace('cancelled', 'cancelled if payment goes through'),
    receipt.replace('cancelled', 'confirmed'),
    receipt.replace('Studio', 'Salon'),
    receipt.replace('Coquitlam', 'Burnaby'),
    receipt.replace('<output>', '<output hidden>'),
    heading + '<p>Not cancelled</p><!--<output>Booking #STU-19 cancelled.</output>-->',
  ])
    assert.equal(verifyCancellation(html, studio, 'STU-19'), false, html);
  assert.equal(verifyCancellation(receipt.replace('STU-19', 'TBD'), studio, 'TBD'), false);
});
