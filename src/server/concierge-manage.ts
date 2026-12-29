import { Temporal } from '@js-temporal/polyfill';
import type { Message } from '../planner';
import { localZone } from '../zone';
import { appointmentInstant } from './appointment-plan';
import { dining, merchants } from './concierge-routing';
import { vapiVenues } from './concierge-vapi';
import { resolveRestaurant } from './reservation-directory';
import { guestShop } from './salon-setmore';
import { salonVenues } from './salon-venues';
import { bookingReference } from './salon-types';

type Destination = {
  startsAt: string;
  name: string;
  area?: string;
  service: string;
  url: string;
  phone?: string;
};
const normalize = (s: string) =>
  s.normalize('NFKC').toLowerCase().replaceAll('’', "'").trim().replace(/ +/g, ' ');

// Receipts omit the year. Only accept a future slot whose local weekday,
// calendar date and time agree with the receipt, including over New Year's.
function upcoming(when: string, zone: string, now: number) {
  const match =
    /^([A-Z][a-z]{2}), ([A-Z][a-z]{2}) ([1-9]|[12]\d|3[01]) at ([1-9]|1[012])(?::([0-5]\d))?(am|pm)$/.exec(
      when,
    );
  if (!match) return false;
  const [, weekday, month, day, hour, minute, ampm] = match;
  const date = Temporal.Instant.fromEpochMilliseconds(now)
    .toZonedDateTimeISO(localZone(zone, new Date(now).toISOString()))
    .toPlainDate();
  const m = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(month) + 1;
  if (!m) return false;
  const year = date.year + Number(m < date.month || (m === date.month && +day < date.day));
  const iso = [year, String(m).padStart(2, '0'), day.padStart(2, '0')].join('-');
  const clock = String((+hour % 12) + (ampm === 'pm' ? 12 : 0)).padStart(2, '0') + ':' + (minute ?? '00');
  const at = appointmentInstant(iso, clock, zone);
  return at &&
    Date.parse(at) > now &&
    Temporal.PlainDate.from(iso).toLocaleString('en-US', { weekday: 'short' }) === weekday
    ? at
    : undefined;
}

function destination(message: Message, now: number): Destination | undefined {
  if (!message.replyTo || message.privateForm || message.text.length > 520) return;
  if (message.replyTo.startsWith('call:')) {
    if (!/^call:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(message.replyTo)) return;
    const call =
      /^Got you a table for [1-8] at (.{2,100}) on (.{15,32})\. It’s under [\p{L}][\p{L}\p{M}'’-]{0,59} 🐶(?: Added the start time to your calendar\.| I couldn’t verify the calendar entry\.)?$/u.exec(
        message.text,
      );
    if (!call) return;
    const startsAt = upcoming(call[2], 'America/Vancouver', now);
    if (!startsAt) return;
    // A custom Vapi destination is not evidence of a public website.
    const matches = vapiVenues().filter(
      (v) => v.service === 'restaurant' && v.place.split(',')[0] === call[1],
    );
    const venue = matches.length === 1 && resolveRestaurant(matches[0].place);
    if (venue && venue.name === call[1] && venue.byPhone)
      return { startsAt, name: venue.name, service: 'restaurant', phone: venue.phone, url: venue.url };
    return;
  }
  const web =
    /^Booked! (.{2,260}) on (.{15,32}?)(?: for \$\d{1,4}(?:\.\d\d)? (CAD|USD))?(?: with (.{2,80}))?\. Confirmation #([\w-]{1,64})\.(?: Added to your calendar\.| I couldn’t verify the calendar entry\.)?$/u.exec(
      message.text,
    );
  if (!web || !bookingReference(web[5])) return;
  const [, label, when, currency, staff] = web;
  const venues = [
    ...salonVenues().map((v) => ({ ...v, service: 'haircut', staff: undefined })),
    { ...guestShop, service: 'haircut', staff: 'Alex' },
    ...merchants(),
  ];
  const matches = venues.filter((v) => {
    const service = dining(v.service)
      ? /^Table for [1-9]\d?\b/.exec(label)?.[0]
      : v.service[0].toUpperCase() + v.service.slice(1);
    return service && label === service + ' at ' + v.name + ' in ' + v.area;
  });
  if (matches.length !== 1) return;
  const venue = matches[0];
  const startsAt = upcoming(when, venue.timeZone, now);
  if ((currency && currency !== venue.currency) || staff !== venue.staff || !startsAt) return;
  return { ...venue, startsAt };
}

// Private, read-only handoff. A DM receipt is context for finding a reviewed
// public contact, never authority to change a booking or a calendar entry.
export function manageBooking(text: string, recent: Message[]): string | undefined {
  if (text.length > 220 || /[\r\n]/.test(text)) return;
  const request =
    /^(?:(?:hey )?hugo[, ]+)?(?:(?:can|could|will|would) (?:you|u) |i (?:need|want) to )?(?:(?:please|pls) )?(cancel|reschedule|move) (.+?)(?: (?:please|pls))?[.!?]*$/.exec(
      normalize(text),
    );
  if (!request) return;
  const now = Date.now();
  const receipts = recent
    .slice(-20)
    .filter(
      (m) =>
        m.senderId === 'owner' &&
        Date.parse(m.at) > now - 86400000 &&
        Date.parse(m.at) <= now &&
        /^(?:Booked! |Got you a (?:table|haircut|repair) )/.test(m.text),
    );
  if (receipts.length !== 1) return;
  const venue = destination(receipts[0], now);
  if (!venue) return;
  const action = request[1] === 'cancel' ? 'cancel' : 'reschedule';
  let target = request[2];
  if (action === 'reschedule')
    target = target.replace(
      / to (?:(?:next )?(?:tomorrow|tmr|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?: at )?)?(?:\d{1,2}(?::[0-5]\d)? ?[ap]m)?$/,
      '',
    );
  const service = normalize(venue.service),
    name = normalize(venue.name);
  const terms = dining(service)
    ? ['table', 'reservation', 'booking']
    : ['booking', 'appointment', service, service + ' appointment', service + ' class'];
  const item = target.replace(/^(?:my|the|our|this|that) /, '');
  const explicit = terms.some((t) => item === t || item === t + ' at ' + name || item === name + ' ' + t);
  if (!explicit && !(recent.at(-1) === receipts[0] && /^(?:it|that|this)$/.test(target))) return;
  const how = venue.phone
    ? 'call ' + venue.name + ' at ' + venue.phone
    : 'contact ' + venue.name + ' in ' + venue.area + ' with your confirmation number';
  return 'I didn’t send a change this time. To ' + action + ', ' + how + '.\n' + venue.url;
}

// Only an immediate reply or a swipe-reply to a receipt may supply an
// implicit event. Store the offset reminder with the existing DM scheduler
// so duplicate, opt-out, and Meta window checks remain in force.
export function bookingReminder(text: string, last?: Message) {
  if (!last || last.senderId !== 'owner' || text.length > 140) return;
  const m =
    /^(?:(?:can|could) (?:u|you) |please )?remind me (an?|one|[1-9]\d{0,2}) (min(?:ute)?s?|hrs?|hours?|days?) (?:before(?: (?:that|it|then))?|early)(?: please)?[.!?]*$/.exec(
      normalize(text),
    );
  if (!m) return;
  const now = Date.now();
  if (!(Date.parse(last.at) > now - 86400000 && Date.parse(last.at) <= now)) return;
  const place = destination(last, now);
  if (!place) return;
  const minutes = (Number(m[1]) || 1) * (m[2].startsWith('d') ? 1440 : m[2].startsWith('h') ? 60 : 1);
  const dueAt = new Date(Date.parse(place.startsAt) - minutes * 60000).toISOString();
  const task =
    'your ' + (dining(place.service) ? 'table' : place.service.toLowerCase()) + ' at ' + place.name;
  return { kind: 'schedule' as const, target: 'me', task, cue: 'about' as const, dueAt };
}
