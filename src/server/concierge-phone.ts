import { Temporal } from '@js-temporal/polyfill';
import { localZone } from '../zone';
import type { Message } from '../planner';
import { partyCount } from './form-fields';
import { acceptsBooking, parseSalonTurn } from './salon-language';
import type { SalonDraft, SalonAnswer } from './salon-flow';
import { chatVoice } from './chat-voice';
import { vapiVenues, voiceDestination } from './concierge-vapi';
import { type PhoneTools, phoneEnabled, whenCall } from './concierge-jobs';
import { resolveRestaurant } from './reservation-directory';
import { multipleBookings, suspicious } from './hugo-safety';
import { nonTableRequest } from './concierge-routing';
import type { SalonWindow } from './salon-types';

export type PhonePlan = {
  destination: string;
  place: string;
  service: string;
  party?: number;
  date?: string;
  time?: string;
};
const zone = 'America/Vancouver';
export function phoneIntent(text: string): PhonePlan | undefined {
  if (
    process.env.HUGO_CONCIERGE !== '1' ||
    text.length > 260 ||
    suspicious(text) ||
    multipleBookings(text) ||
    /https?:|@|\b(?:flight|room|hotel|medical|waitlist|remind|already|cancel|instead|maybe|if|or|not|don['’]?t|never|unless|example|check|without|except|allergy|vegan|wheelchair|birthday|patio|outside|indoor|outdoor|before|after)\b/i.test(
      text,
    )
  )
    return;
  const s = text
    .toLowerCase()
    .replace(/^hugo[, ]+/, '')
    .trim();
  if (
    !/^(?:(?:can|could|will) (?:you|u) |please )?(?:get|book|reserve|call|make|schedule|i (?:want|need))\b/.test(
      s,
    )
  )
    return;
  const exact =
    /\b(?:korean (?:spot|place|restaurant)(?: on)? robson|kosoo(?: on)? robson|kosoo at 1128 robson)\b/.test(
      s,
    );
  const matches = vapiVenues().filter((v) => {
    const name = v.place.split(',')[0].toLowerCase();
    return (
      (name === 'kosoo robson' && exact) || (' ' + s.replace(/[,.?!]/g, ' ') + ' ').includes(' ' + name + ' ')
    );
  });
  if (matches.length !== 1) return;
  const { place, service } = matches[0];
  if (
    service === 'restaurant' &&
    (nonTableRequest(s) || !/\b(?:table|reservation|dinner|lunch|brunch)\b/.test(s))
  )
    return;
  if (service !== 'restaurant' && !s.includes(service)) return;
  const destination = voiceDestination(place, service);
  if (!destination) return;
  return { destination, place, service, party: service === 'restaurant' ? undefined : 1 };
}
function phoneLabel(place: string) {
  const venue = place.split(',')[0];
  return venue === 'Kosoo Robson' ? 'Kosoo at 1128 Robson' : venue;
}
function contactInfo(place: string) {
  const location = resolveRestaurant(place);
  return location
    ? location.name + ' takes reservations at ' + location.phone + '.\n' + location.url
    : 'I couldn’t verify a public contact number.';
}
function unavailable(place: string) {
  const location = resolveRestaurant(place);
  return (
    phoneLabel(place) +
    ' takes bookings by phone. My calling is off right now.' +
    (location ? ' You can reach them at ' + location.phone + '.\n' + location.url : '')
  );
}
// Answer an immediate follow-up from the reviewed public directory. Don't
// let a user message, a quote, or a generated answer supply the destination.
export function phoneFollowUp(text: string, last: Message | undefined) {
  if (
    !last ||
    last.senderId !== 'owner' ||
    Date.now() - Date.parse(last.at) > 300000 ||
    (!last.text.includes('My calling is off right now.') && !last.text.includes(' takes reservations at '))
  )
    return;
  const q = text
    .trim()
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/[.!?]+$/, '');
  const address =
    /^(?:(?:what's|what is|whats|send me) (?:the |their |its )?)?(?:address|location)$|^where (?:is it|are they|is that)$/.test(
      q,
    );
  if (
    !address &&
    !/^(?:(?:what's|what is|whats|send me) (?:the |their |its )?)?(?:phone|phone number|number)$/.test(q)
  )
    return;
  const venue = vapiVenues().find(
    (v) => chatVoice(unavailable(v.place)) === last.text || chatVoice(contactInfo(v.place)) === last.text,
  );
  const location = venue && resolveRestaurant(venue.place);
  if (location) return location.name + ' — ' + (address ? location.address : location.phone);
}
function question(d: SalonDraft, text: string, expect?: SalonDraft['expect']): SalonAnswer {
  return { draft: { ...d, expect, question: text }, text };
}

function requestedTime(plan: PhonePlan, window: SalonWindow, dinner: boolean) {
  const start = Temporal.Instant.from(window.from).toZonedDateTimeISO(localZone(zone, window.from));
  plan.date = start.toPlainDate().toString();
  plan.time =
    Date.parse(window.until) - Date.parse(window.from) <= 60000
      ? start.toPlainTime().toString({ smallestUnit: 'minute' })
      : undefined;
  // Suggest one precise time inside the window for the caller to approve.
  if (!plan.time && plan.service === 'restaurant' && dinner) {
    const preferred = start.with({ hour: 19, minute: 30, second: 0, millisecond: 0 });
    if (
      preferred.epochMilliseconds >= start.epochMilliseconds &&
      preferred.epochMilliseconds < Date.parse(window.until)
    )
      plan.time = '19:30';
  }
}

// This transition is only reachable from availability discovery, before
// contact collection or submission. A browser approval cannot approve a call.
export function offerPhoneInstead(
  d: SalonDraft,
  plan: PhonePlan,
  source: Message,
  tools?: PhoneTools,
): SalonAnswer | undefined {
  if (!phoneEnabled(tools) || !d.window || d.offer || d.delivery || d.contact || d.checkCalendar) return;
  requestedTime(plan, d.window, true);
  const answer = phoneTurn(
    plan,
    '',
    source,
    [],
    {
      kind: 'haircut',
      timeZone: zone,
      window: d.window,
      saved: d.saved && { ...d.saved, phone: false },
      addCalendar: d.addCalendar,
    },
    tools,
  );
  if (!answer.draft) return;
  const text = 'I couldn’t verify this online. ' + answer.text;
  return { text, draft: { ...answer.draft, question: text } };
}
export function phoneTurn(
  plan: PhonePlan,
  text: string,
  source: Message,
  recent: Message[],
  previous?: SalonDraft,
  tools?: PhoneTools,
): SalonAnswer {
  const label = phoneLabel(plan.place);
  if (plan.service === 'restaurant' && nonTableRequest(text))
    return { text: 'Got it, I stopped the table request. No call made.' };
  if (!previous?.phonePlan && /\b(?:phone number|number (?:for|to)|contact (?:details|info))\b/i.test(text))
    return { text: contactInfo(plan.place) };
  if (!phoneEnabled(tools)) return { text: unavailable(plan.place) };
  if (plan.destination !== voiceDestination(plan.place, plan.service))
    return { text: 'The venue details changed, so I didn’t call. Ask again for a fresh quote.' };
  const d: SalonDraft = previous ?? { kind: 'haircut', timeZone: zone };
  d.phonePlan = plan;
  const at = Temporal.Instant.from(source.at).toZonedDateTimeISO(localZone(zone, source.at));
  if (
    d.expect === 'confirm' &&
    /^(?:call them|please call|yes,? call them|yea,? call them)[.! ]*$/i.test(text.trim())
  )
    text = 'yes';
  if (d.expect === 'confirm' && acceptsBooking(text)) {
    const last = recent.at(-1);
    if (
      !d.question ||
      last?.senderId !== 'owner' ||
      last.text !== d.question ||
      !last.privateForm ||
      !plan.party ||
      !plan.date ||
      !plan.time ||
      (!d.saved?.name && !d.contact?.name)
    )
      return { text: 'I couldn’t verify those details, so I didn’t call.' };
    d.delivery = { prompt: { id: last.id, text: last.text } };
    delete d.question;
    return { draft: d, text: 'I couldn’t verify the call. Check with the venue before trying again.' };
  }
  if (/\b(?:different|change|new|instead|don’t use|don't use)\b.*\bname\b/i.test(text)) {
    if (d.saved) d.saved.name = false;
    delete d.contact;
    return question(d, 'What name should I use at ' + label + '?', 'contact');
  }
  const contact = d.expect === 'contact' && parseSalonTurn(text, source.at, zone, { expect: 'contact' }).name;
  if (contact && !acceptsBooking(text)) d.contact = { name: contact };
  else {
    const guests = plan.service === 'restaurant' ? partyCount(text, !plan.party) : undefined;
    if (guests) plan.party = Number(guests);
    if (plan.party && plan.party > 8) return { text: 'I can only call for up to 8 people. Nothing booked.' };
    const clean = text
      .replace(
        /(?:for|party of|group of) (?:[0-9]{1,2}|one|two|three|four|five|six|seven|eight)\b(?!\s*(?:am|pm|:))/i,
        '',
      )
      .replace(/\b1128 robson\b/i, 'Robson')
      .replace(/\btomorrow night\b/i, 'tomorrow evening');
    const turn = parseSalonTurn(clean, source.at, zone, { window: d.window });
    if (turn.checkCalendar) return { text: 'I can’t check your calendar for a phone booking. No call made.' };
    if (turn.addCalendar !== undefined) d.addCalendar = turn.addCalendar;
    if (turn.window) {
      d.window = turn.window;
      requestedTime(plan, d.window, /\b(?:tonight|evening|night|dinner)\b/i.test(text));
    } else if (turn.timeIssue || d.expect === 'confirm') {
      delete plan.time;
    }
  }
  if (!plan.party || !plan.time || !plan.date)
    return question(
      d,
      label +
        ' — ' +
        (!plan.party
          ? 'how many people' + (!plan.time ? ' and what day and time' : '')
          : 'what ' + (plan.date ? 'time' : 'day and time')) +
        ' should I ask for?',
    );
  const slot = { date: plan.date, time: plan.time };
  if (
    Temporal.ZonedDateTime.compare(
      Temporal.PlainDateTime.from(slot.date + 'T' + slot.time).toZonedDateTime(at.timeZoneId),
      at,
    ) <= 0
  )
    return question(d, 'That time has passed. What day and time works?');
  if (!d.saved?.name && !d.contact?.name)
    return question(d, 'What name should I use at ' + label + '?', 'contact');
  const subject =
    plan.service === 'restaurant' ? 'a table for ' + plan.party : 'a ' + plan.service + ' appointment';
  return question(
    d,
    label +
      '? I can ask for ' +
      subject +
      ' on ' +
      whenCall(slot) +
      '. Want me to call and book it' +
      (d.saved?.name ? ' under your saved name' : '') +
      (d.addCalendar ? ' and add the start time to your calendar if confirmed' : '') +
      '?',
    'confirm',
  );
}
