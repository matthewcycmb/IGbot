import { appointmentInstant } from './appointment-plan';
import { resolveRestaurant } from './reservation-directory';
import { z } from 'zod';
import { verifiedResult, type ActionRequest, type ActionQuote, type ActionResult } from './action-provider';
import { suspicious } from './hugo-safety';

const names = {
  restaurant: 'table request',
  purchase: 'order',
  flight: 'flight request',
  stay: 'stay request',
};
const nextStep = { restaurant: 'restaurant', purchase: 'seller', flight: 'airline', stay: 'property' };
const confirmed = {
  flight: 'Flight booked! The details are in the private dashboard.',
  stay: 'Stay booked! The details are in the private dashboard.',
  purchase: 'Order confirmed! The receipt is in the private dashboard.',
};

// Only use the canonical approved fields. No notes, payment details, provider
// prose or reservation codes belong in the group. The time is venue-local.
function tableDetails(request: string) {
  const [place, party, slot] = request.split(' · ');
  const count = /^([1-8]) (?:person|people|guests)$/.exec(party)?.[1];
  const time = /^(\d{4}-\d\d-\d\d) at ([01]\d|2[0-3]):([0-5]\d)$/.exec(slot);
  if (!count || !time || !z.iso.date().safeParse(time[1]).success) return;
  const date = new Date(time[1]).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  const hour = Number(time[2]);
  const clock = (hour % 12 || 12) + (time[3] === '00' ? '' : ':' + time[3]) + (hour < 12 ? 'am' : 'pm');
  const safe =
    /^[\p{L}\p{M}\d &’'()-]{1,70}(?:, [\p{L}\p{M} ’'()-]{2,45})?$/u.test(place) &&
    /\p{L}/u.test(place) &&
    (place.match(/\d/g)?.length ?? 0) < 5 &&
    !suspicious(place) &&
    !/\b(?:code|pin|password|secret|token|email|pay|send|call|phone|click|ignore|confirm|cancel|private)\b/i.test(
      place,
    );
  return { count, date, clock, place: safe ? place : undefined, day: time[1], time: time[2] + ':' + time[3] };
}

export function tableAppointment(input: ActionRequest) {
  if (input.kind !== 'restaurant') return;
  const slot = tableDetails(input.request);
  if (!slot?.place) return;
  // This directory knows Vancouver venues. Never guess an offset for
  // a third-party restaurant in a different city.
  const venue = resolveRestaurant(slot.place);
  if (!venue && !/, Vancouver$/i.test(slot.place)) return;
  const timeZone = 'America/Vancouver';
  const startsAt = appointmentInstant(slot.day, slot.time, timeZone);
  if (startsAt)
    return { title: 'Reservation', location: venue?.name ?? slot.place.split(', ')[0], startsAt, timeZone };
}

function tableReceipt(request: string) {
  const slot = tableDetails(request);
  if (!slot) return 'All booked! Your table is confirmed.';
  const { count, date, clock, place } = slot;
  const where = place ? ' at ' + place.replace(', ', ' in ') : '';
  return 'All booked! Table for ' + count + where + ' on ' + date + ' at ' + clock + '.';
}

export function organizerFollowUp(input: ActionRequest, booked: boolean) {
  return booked
    ? tableReceipt(input.request).replace('All booked!', 'Your organizer confirmed it!')
    : 'Your organizer checked with the restaurant. There’s no reservation for this request.';
}

export function actionFollowUp(
  input: ActionRequest,
  quote: ActionQuote | undefined,
  result: ActionResult,
): string | undefined {
  if (!quote || quote.test) return;
  const { kind } = input;
  const { status } = verifiedResult(quote, result);
  if (status === 'confirmed') return kind === 'restaurant' ? tableReceipt(input.request) : confirmed[kind];
  if (status === 'pending' && quote.provider === 'venue-email')
    return 'I emailed the restaurant. The table still needs their confirmation.';
  if (status === 'pending' && quote.provider === 'phone')
    return 'I’ve started the call. The table isn’t confirmed yet.';
  if (status === 'pending')
    return (
      'The ' +
      names[kind] +
      ' is still pending. Hold off on ' +
      (kind === 'purchase' ? 'ordering' : 'booking') +
      ' again.'
    );
  if (status === 'failed')
    return (
      'The ' + names[kind] + ' didn’t go through. Check with the ' + nextStep[kind] + ' for other options.'
    );
  return (
    'I couldn’t verify the ' + names[kind] + '. Check with the ' + nextStep[kind] + ' before trying again.'
  );
}
