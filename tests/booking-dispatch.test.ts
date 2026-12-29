import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { bookingRoute, bookingTiers, checkoutOptions, phoneForVenue } from '../src/server/booking-dispatch';
import { offerPhoneInstead, phoneTurn } from '../src/server/concierge-phone';
import type { PhoneTools } from '../src/server/concierge-jobs';
import type { SalonDraft } from '../src/server/salon-flow';
import type { Message } from '../src/planner';

const original = process.env;
const square = {
  id: 'sq',
  name: 'North Cuts',
  area: 'Coquitlam',
  timeZone: 'America/Vancouver',
  currency: 'CAD' as const,
  durationMinutes: 30,
  url: 'https://north.samplefixtures.ca/square',
  square: { locationId: 'L', serviceVariationId: 'V', teamMemberId: 'B', noDeposit: true as const },
};
const online = {
  id: 'web',
  name: square.name,
  area: square.area,
  timeZone: square.timeZone,
  currency: square.currency,
  durationMinutes: square.durationMinutes,
  url: 'https://north.samplefixtures.ca/haircuts',
  service: 'haircut',
};
const bistro = {
  ...online,
  id: 'cafe',
  name: 'Elm Bistro',
  service: 'restaurant',
  url: 'https://elm.samplefixtures.ca/reserve',
};
const voice = [
  { place: 'North Cuts, Coquitlam', number: '+16045550141', service: 'haircut' },
  { place: 'Elm Bistro, Coquitlam', number: '+16045550142', service: 'restaurant' },
];
const source: Message = {
  senderId: 'guest',
  id: 'q',
  at: '2099-01-02T18:00:00.000Z',
  text: 'book a table at Elm Bistro tomorrow at 7pm for four',
};
const draft: SalonDraft = {
  kind: 'haircut',
  timeZone: square.timeZone,
  window: { from: '2099-01-04T02:00:00.000Z', until: '2099-01-04T02:01:00.000Z' },
  saved: { revision: 'profile-v1', name: true, phone: true },
  browserPlan: { venueId: bistro.id, service: 'restaurant', party: 4 },
};
const calls: PhoneTools = {
  enabled: () => true,
  start: async () => assert.fail('No calls from routing'),
  check: async () => assert.fail('No polling from routing'),
};
beforeEach(() => {
  process.env = {
    NODE_ENV: 'test',
    APPROVED_SCOPE: 'bot',
    IGBOT_DIRECT_MESSAGES: '1',
    META_DM_MODE: 'active',
    HUGO_WEB_ENABLED: '1',
    HUGO_CONCIERGE: '1',
    HUGO_SALON_VENUES: JSON.stringify([square]),
    HUGO_CONCIERGE_VENUES: JSON.stringify([online, bistro]),
    HUGO_VAPI_VENUES: JSON.stringify(voice),
  };
});
afterEach(() => {
  process.env = original;
});

test('booking intent prefers authorized slots while explicit channel choices and lookups are respected', () => {
  assert.equal(bookingRoute(source.text)?.method, 'browser');
  assert.equal(bookingRoute('call Elm Bistro and book a table for 4')?.method, 'phone');
  assert.equal(bookingRoute('get me the phone number for a reservation at Elm Bistro')?.method, 'phone');
  assert.equal(bookingRoute('get me availability for a table at Elm Bistro')?.method, 'lookup');
  assert.equal(bookingRoute('book a table at Elm Bistro on OpenTable')?.method, 'lookup');
  assert.equal(bookingRoute('get me dinner from Elm Bistro delivered')?.method, undefined);
  delete process.env.HUGO_CONCIERGE_VENUES;
  assert.equal(bookingRoute('book me a haircut at North Cuts tomorrow')?.method, 'salon');
  assert.equal(bookingRoute(source.text)?.method, 'phone');
});

test('a browser route remains available even when two API readers are configured', () => {
  const second = { ...square, id: 'other' };
  assert.deepEqual(bookingTiers([square, second, online]), [[square], [online]]);
  assert.deepEqual(bookingTiers([square, second]), [[square, second]]);
  assert.deepEqual(bookingTiers([online]), [[online]]);
});

test('Square must match the exact shop, service, terms and branch', () => {
  assert.deepEqual(checkoutOptions(online), [square, online]);
  for (const difference of [
    { staff: 'Alex' },
    { currency: 'USD' as const },
    { durationMinutes: 60 },
    { timeZone: 'America/Toronto' },
    { area: 'Richmond' },
    { service: 'spa' },
  ]) {
    const other = { ...online, ...difference };
    assert.deepEqual(checkoutOptions(other), [other]);
  }
});

test('a failed read can propose a fresh call, with the original day, party and time, without promoting a previous yes', () => {
  const plan = phoneForVenue(bistro, 4)!;
  const offered = offerPhoneInstead(draft, plan, source, calls)!;
  assert.match(offered.text, /table for 4.*Jan 3 at 7pm.*Want me to call.*saved name/i);
  assert.equal(offered.draft?.expect, 'confirm');
  assert.equal(offered.draft?.browserPlan, undefined);
  assert.equal(offered.draft?.saved?.phone, false);
  assert.equal(offered.draft?.delivery, undefined);
  const old: Message = {
    ...source,
    senderId: 'owner',
    text: 'A spot is available. Works for u?',
    privateForm: true,
  };
  assert.equal(phoneTurn(plan, 'yes', source, [old], offered.draft, calls).draft, undefined);
  const approved = phoneTurn(plan, 'yes', source, [{ ...old, text: offered.text }], offered.draft, calls);
  assert.equal(approved.draft?.delivery?.prompt.text, offered.text);
});

test('calling is excluded after contact, claim, active calendar checks, disabling calls or a target mismatch', () => {
  const plan = phoneForVenue(bistro, 4)!;
  assert.equal(offerPhoneInstead(draft, plan, source, { ...calls, enabled: () => false }), undefined);
  for (const change of [
    { contact: { name: 'Alex' } },
    { delivery: { prompt: { id: 'x', text: 'Ready to book?' } } },
    { checkCalendar: true },
    { offer: { venue: bistro, slot: { id: 'x', start: source.at, priceCents: 0 } } },
  ])
    assert.equal(offerPhoneInstead({ ...draft, ...change }, plan, source, calls), undefined);
  assert.equal(phoneForVenue(bistro, 9), undefined);
  assert.equal(phoneForVenue({ ...bistro, area: 'Burnaby' }, 4), undefined);
  assert.equal(phoneForVenue({ ...bistro, timeZone: 'America/Toronto' }, 4), undefined);
  assert.equal(phoneForVenue({ ...bistro, service: 'repair' }, 4), undefined);
  assert.equal(phoneForVenue({ ...online, staff: 'Alex' }), undefined);
});
