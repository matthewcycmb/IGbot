import { agentSite, type AgentSite } from './agent-policy';
import { bookAgent, quoteAgent, type AgentOffer } from './booking-agent';
import type { Preferences } from './personal-setup';
import { isDeepStrictEqual } from 'node:util';
import { publishedBooking } from './concierge-discovery';
import { documentHtml } from './public-document';
import { localZone } from '../zone';
import { calLink, discoverCal, submitCal, type CalOffer } from './cal-link';
import { discoverGuest, guestRequestURL } from './guest-discovery';
import { bookingReference, type SalonSlot, type SalonWindow } from './salon-types';
import {
  findConciergeSlots,
  bookConciergeSlot,
  practiceVenue,
  type ConciergeVenue,
} from './concierge-browser';
import { dining } from './concierge-routing';
import { answerFields, partyCount, type FormDraft } from './form-fields';
import { linkWindow, parseSalonTurn, acceptsBooking, cancelHaircut } from './salon-language';
import { serviceIntent } from './service-request';
import { suspicious, multipleBookings } from './hugo-safety';
import { validFormValue } from './request-form';
import { addSalonEvent } from './salon-calendar';
import { bookingTimeKey, claimBooking } from './booking-claim';
import { recordVerifiedBooking, type ReceiptRecorder } from './confirmation-image';
import type { PoolClient } from 'pg';
import { enforcementActive } from './enforcement';

type Target =
  | { kind: 'cal'; url: string; sourceSite?: string; service?: string; offer?: CalOffer }
  | {
      kind: 'guest';
      venue: ConciergeVenue;
      party?: number;
      offer?: SalonSlot;
      agent?: { site: AgentSite; quote?: AgentOffer };
    };

export type LinkedDraft = {
  kind: 'linked';
  target: Target;
  zone: string;
  window?: SalonWindow;
  values: { name?: string; phone?: string; email?: string };
  expect: 'time' | 'party' | 'details' | 'confirm';
  question?: string;
  delivery?: { prompt: { id: string; text: string }; approval: string };
  calendar?: boolean;
  profileRevision?: string;
  manualDetails?: boolean;
};
export type LinkedAnswer = { text: string; draft?: LinkedDraft };
export type LinkedTools = {
  find: typeof findConciergeSlots;
  submit: typeof bookConciergeSlot;
  cal: typeof discoverCal;
  submitCal: typeof submitCal;
  add: typeof addSalonEvent;
  agent?: { quote: typeof quoteAgent; book: typeof bookAgent };
};
const tools: LinkedTools = {
  find: findConciergeSlots,
  submit: bookConciergeSlot,
  cal: discoverCal,
  submitCal,
  add: addSalonEvent,
};
export const linksEnabled = () =>
  process.env.HUGO_CONCIERGE === '1' &&
  process.env.HUGO_WEB_AGENT === '1' &&
  process.env.HUGO_WEB_ENABLED === '1' &&
  process.env.HUGO_LINK_CHECKOUT !== '0';

const practice = (t: Target) =>
  t.kind === 'guest' && (practiceVenue(t.venue) || t.agent?.site.source === 'practice');
const bookingActor = (t: Target, actor: string) => (practice(t) ? 'practice:' + actor : actor);
const priorAttempt = 'I already tried a booking for that time. Check with the business before trying again.';

// Availability does not prove the previous booking failed. Check the same
// key as the final write before asking for contact details or a second yes.
// The atomic claim remains necessary if two proposals race.
export async function previousLinkedAttempt(
  c: PoolClient,
  d: LinkedDraft,
  actor: string,
): Promise<LinkedAnswer | undefined> {
  const t = d.target;
  if (d.delivery || !t.offer) return;
  const attempt = await c.query(
    "SELECT 1 FROM bot_booking_attempts WHERE source_key=$1 AND attempted_at>now()-interval '24 hours' LIMIT 1",
    [bookingTimeKey(bookingActor(t, actor), t.offer.start)],
  );
  if (!attempt.rowCount) return;
  if (t.kind !== 'guest' || !practice(t)) return { text: priorAttempt };
  const text = 'I already tested that time. What other time should I try?';
  const target: Target = {
    kind: 'guest',
    venue: t.venue,
    party: t.party,
    ...(t.agent && { agent: { site: t.agent.site } }),
  };
  return {
    text,
    draft: {
      kind: 'linked',
      zone: d.zone,
      window: d.window,
      target,
      values: {},
      expect: 'time',
      question: text,
    },
  };
}
const direct = (t: Target) => (t.kind === 'guest' ? t.venue.url : t.url);
const host = (t: Target) => new URL(direct(t)).hostname;
const label = (d: LinkedDraft) => {
  const target = d.target;
  if (!target.offer) throw Error('No offer');
  const date = new Date(target.offer.start);
  const timeZone = localZone(d.zone, date.toISOString());
  const when =
    date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone }) +
    ' at ' +
    date
      .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone })
      .replace(':00', '')
      .replace(/\s/g, '')
      .toLowerCase();
  if (target.kind === 'cal')
    return (
      target.offer.title +
      ' with ' +
      target.offer.host +
      ' on ' +
      when +
      ' (' +
      d.zone.split('/').at(-1)!.replaceAll('_', ' ') +
      ' time' +
      ') via Cal.com, ' +
      target.offer.location
    );
  const { venue, party, offer } = target;
  const price = offer.priceCents
    ? ' for $' + (offer.priceCents / 100).toFixed(2).replace(/\.00$/, '') + ' ' + venue.currency
    : '';
  return (
    (party
      ? 'a table for ' + party
      : venue.service === 'haircut'
        ? 'a haircut'
        : 'a spot for ' + venue.service) +
    ' at ' +
    venue.name +
    (target.agent?.quote?.selection.staff ? ' with ' + target.agent.quote.selection.staff : '') +
    ' in ' +
    venue.area +
    ' on ' +
    when +
    price
  );
};
export function validLinked(d: LinkedDraft) {
  const t = d.target;
  if (!linksEnabled() || (t.kind === 'cal' ? calLink(t.url) !== t.url : !t.venue.id.startsWith('guest-')))
    return false;
  if (t.kind === 'guest' && (t.agent || t.venue.id.startsWith('guest-agent-'))) {
    if (
      !t.agent ||
      process.env.HUGO_BROWSER_BOOKING === '0' ||
      !isDeepStrictEqual(t.agent.site.venue, t.venue) ||
      !isDeepStrictEqual(t.agent.quote?.slot, t.offer)
    )
      return false;
  }
  if (!t.offer) return !d.delivery && (d.expect === 'time' || d.expect === 'party');
  const start = Date.parse(t.offer.start);
  return (
    !!d.window &&
    start > Date.now() &&
    start >= Date.parse(d.window.from) &&
    start < Date.parse(d.window.until) &&
    (t.kind === 'cal'
      ? t.offer.url === t.url && t.offer.timeZone === d.zone && !t.offer.practice
      : t.venue.timeZone === d.zone) &&
    (!d.delivery || d.expect === 'confirm')
  );
}

function requestedDetails(t: Target): ('name' | 'email' | 'phone')[] {
  return t.kind === 'cal' ? ['name', 'email'] : (t.agent?.quote?.form.fields ?? ['name', 'phone']);
}

// Only a permissioned merchant (or the known Cal.com host) can propose
// saved details. No value is disclosed on the page or sent in the chat.
export function offerSavedDetails(d: LinkedDraft, profile?: Preferences): LinkedAnswer | undefined {
  if (
    !profile ||
    d.manualDetails ||
    d.delivery ||
    d.profileRevision ||
    !d.target.offer ||
    d.expect !== 'details' ||
    practice(d.target)
  )
    return;
  if (d.target.kind === 'guest' && d.target.agent?.site.source !== 'approved') return;
  for (const field of requestedDetails(d.target)) {
    const value = profile[field];
    if (
      !d.values[field] &&
      value &&
      validFormValue(field, value) &&
      (field !== 'phone' || /^\+1\d{10}$/.test(value))
    ) {
      d.values[field] = value;
      d.profileRevision = profile.revision;
    }
  }
  if (d.profileRevision) return prompt(d);
}

function prompt(d: LinkedDraft): LinkedAnswer {
  const t = d.target;
  const ask = (expect: LinkedDraft['expect'], text: string) => ({
    draft: { ...d, expect, question: text },
    text,
  });
  if (t.kind === 'guest' && dining(t.venue.service) && !t.party) return ask('party', 'How many people?');
  if (!t.offer) return ask('time', 'What day and time works for you?');
  const quote = label(d);
  if (practice(t))
    return ask('confirm', 'Practice only. Found ' + quote + '. I’ll use fictional details. Works for u?');
  const needed = requestedDetails(t);
  const missing = needed.filter((f) => !d.values[f]).map((f) => (f === 'phone' ? 'phone number' : f));
  if (missing.length)
    return ask(
      'details',
      'Found ' +
        quote +
        '. What’s your ' +
        new Intl.ListFormat('en').format(missing) +
        ' for ' +
        host(t) +
        '?',
    );
  const fields = new Intl.ListFormat('en').format(needed.map((f) => (f === 'phone' ? 'number' : f)));
  return ask(
    'confirm',
    'Book ' +
      quote +
      '? I’ll send your ' +
      fields +
      ' to ' +
      host(t) +
      '.' +
      (d.profileRevision ? ' I’ll use your saved details. Say “change details” to edit.' : ''),
  );
}

const fallback = (t: Target): LinkedAnswer => ({
  text: 'I couldn’t verify a time I can book. Nothing submitted. You can check here.\n' + direct(t),
});
async function search(
  d: LinkedDraft,
  api: LinkedTools,
  firstRead?: typeof documentHtml,
  initial?: string,
): Promise<LinkedAnswer> {
  const t = d.target;
  if (!d.window || (t.kind === 'guest' && dining(t.venue.service) && !t.party)) return prompt(d);
  try {
    if (t.kind === 'cal') {
      t.offer = await api.cal(t.url, d.window, d.zone);
      if (!t.offer) return fallback(t);
      const words = ' ' + t.offer.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
      if (
        t.service &&
        !words.includes(' ' + t.service + ' ') &&
        !(t.service === 'haircut' && / hair (?:appointment|cut) /.test(words))
      )
        return fallback(t);
      if (t.offer.practice)
        return { text: 'That’s a demo listing. I found ' + label(d) + '. Nothing booked.' };
    } else {
      if (t.agent) {
        const quote = await (api.agent?.quote ?? quoteAgent)(t.agent.site, d.window, t.party, initial);
        if (!quote) return fallback(t);
        t.agent.quote = quote;
        t.offer = quote.slot;
        if (!validLinked(d)) return fallback(t);
        return prompt(d);
      }
      const slots = await api.find(t.venue, d.window, t.party, true, firstRead);
      t.offer = slots.find(
        (s) =>
          Date.parse(s.start) > Date.now() &&
          Date.parse(s.start) >= Date.parse(d.window!.from) &&
          Date.parse(s.start) < Date.parse(d.window!.until),
      );
      if (!t.offer)
        return {
          draft: { ...d, expect: 'time' },
          text: 'I couldn’t find a spot then. What other day or time works?',
        };
    }
    if (!validLinked(d)) return fallback(t);
    return prompt(d);
  } catch {
    return fallback(t);
  }
}

export async function startLinked(
  text: string,
  now: string,
  zone: string,
  read: typeof documentHtml,
  api = tools,
): Promise<LinkedAnswer | undefined> {
  if (!linksEnabled() || text.length > 600 || suspicious(text) || multipleBookings(text)) return;
  const cal = calLink(text);
  const url = cal ?? guestRequestURL(text);
  if (!url) return;
  const body = text
    .replace(cal ? /https:\/\/cal\.com\/\S+/ : url, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  const verb =
    /^(?:(?:hey )?hugo[, ]+)?(?:(?:can|could|would|will) (?:you|u) )?(?:(?:please|pls) )?(?:book|schedule|reserve) (?:(?:me|us) )?(?:an? )?/;
  if (!verb.test(body + ' ')) return;
  let rest = (body + ' ').replace(verb, '').trim();
  const intent = serviceIntent(text);
  if (intent?.kind === 'sensitive') return;
  let target: Target;
  let initial: string | undefined;
  if (cal) {
    if (/^us\b|\b(?:table|for us|party|seats|people|reserve us|book us|schedule us)\b/.test(body)) return;
    const service = intent?.label;
    if (service && !(' ' + rest + ' ').startsWith(' ' + service + ' ')) return;
    rest = (
      service
        ? rest.slice(service.length)
        : rest.replace(/^(?:appointment|meeting|call|session|slot|time|this|it)\b/, '')
    ).trim();
    target = { kind: 'cal', url, service };
  } else {
    const page = new URL(url);
    const html = await read(page, undefined, AbortSignal.timeout(5000)).catch(() => undefined);
    if (!html) return;
    const site = agentSite(
      url,
      html,
      intent?.label ?? (/^((?:dinner|lunch|brunch|reservation|table))\b/.test(rest) ? 'table' : ''),
    );
    if (site) initial = html;
    const venue = site?.venue ?? (await discoverGuest(url, async () => html));
    if (!venue) {
      const linked = publishedBooking(page, html);
      if (!linked || !calLink(linked) || !intent?.label) return;
      const result = await startLinked(text.replace(url, linked), now, zone, read, api);
      if (result?.draft?.target.kind === 'cal') result.draft.target.sourceSite = url;
      return result;
    }
    const table = dining(venue.service);
    if (
      table
        ? !/^(?:dinner|lunch|brunch|reservation|table)\b/.test(rest)
        : !(rest + ' ').startsWith(venue.service + ' ')
    )
      return;
    rest = table
      ? rest.replace(/^(?:dinner|lunch|brunch|reservation|table)\b/, '')
      : rest.slice(venue.service.length);
    const party = table && partyCount(rest);
    if (party)
      rest = rest.replace(/\b(?:for|party of|group of) (?:\d{1,2}|[a-z]+)(?: people| guests)?\b/, ' ');
    else if (table && /\b(?:party|group|people|guests|for \d+\b(?!:))/.test(rest)) return;
    const named = 'at ' + venue.name.toLowerCase();
    // A branch supplied in a previous message is part of the request.
    // Only consume it when the merchant declares that same location.
    const location = named + ' in ' + venue.area.toLowerCase();
    rest = rest.trim();
    const prefix = [location, named].find((s) => rest === s || rest.startsWith(s + ' '));
    if (prefix) rest = rest.slice(prefix.length);
    target = {
      kind: 'guest',
      venue,
      ...(site && { agent: { site } }),
      party: party ? Number(party) : undefined,
    };
    zone = venue.timeZone;
  }
  rest = rest.replace(/^[\s,]+|[\s.,!]+$/g, '');
  const window = rest && linkWindow(rest, now, zone);
  if (rest && !window) return;
  return search(
    { kind: 'linked', zone, target, values: {}, expect: 'time', window: window || undefined },
    api,
    read,
    initial,
  );
}

export function continueLinked(
  d: LinkedDraft,
  raw: string,
  now: string,
  source: string,
  last: { id: string; text: string },
  api = tools,
): LinkedAnswer | { search: () => Promise<LinkedAnswer> } {
  const text = raw.trim();
  const t = d.target;
  if (
    !text ||
    cancelHaircut(text) ||
    suspicious(text) ||
    multipleBookings(text) ||
    /https?:|\b(?:wait|pause|hold on|stop|maybe|if|unless|instead of|not|don['’]?t|never)\b/i.test(text)
  )
    return { text: 'I stopped this request. Nothing booked.' };
  if (
    t.offer &&
    !practice(t) &&
    /\b(?:change|different|new|wrong|update|fix|use another)\b.*\b(?:name|phone|number|e-?mail|contact|details)\b/i.test(
      text,
    )
  ) {
    d.values = {};
    d.manualDetails = true;
    delete d.profileRevision;
    return prompt(d);
  }
  if (d.expect === 'confirm' && t.offer) {
    const turn = parseSalonTurn(text, now, d.zone, { expect: 'confirm' });
    if (turn.confirm) {
      if (turn.addCalendar && (practice(t) || t.kind === 'cal'))
        return {
          text:
            (practice(t)
              ? 'Practice only. I won’t change your calendar. '
              : 'Cal.com handles the invitation. ') + prompt(d).text,
          draft: d,
        };
      d.calendar = turn.addCalendar;
      d.delivery = { prompt: { id: last.id, text: last.text }, approval: source };
      delete d.question;
      return { draft: d, text: 'I couldn’t verify a receipt. Please check before retrying.' };
    }
  }
  if (
    t.kind === 'guest' &&
    dining(t.venue.service) &&
    /^(?:(?:actually |make it )?(?:for |party of )?)?(?:\d{1,2}|[a-z]+)(?: people| guests)?[.!]?$/i.test(
      text,
    ) &&
    partyCount(text.replace(/^(?:actually |make it )/i, ''), true)
  ) {
    t.party = Number(partyCount(text.replace(/^(?:actually |make it )/i, ''), true));
    delete t.offer;
    delete d.profileRevision;
    if (t.kind === 'guest' && t.agent) delete t.agent.quote;
    d.values = {};
    return { search: () => search(d, api) };
  }
  const window = linkWindow(text, now, d.zone, d.window);
  if (window) {
    delete t.offer;
    delete d.profileRevision;
    if (t.kind === 'guest' && t.agent) delete t.agent.quote;
    d.window = window;
    d.values = {};
    return { search: () => search(d, api) };
  }
  if (d.expect === 'details' && !acceptsBooking(text) && !practice(t)) {
    const form: FormDraft = {
      fields: requestedDetails(t),
      values: { ...d.values },
      fingerprint: '',
      spec: { button: 'Book appointment', url: direct(t), label: 'Booking', timeZone: d.zone },
    };
    const fields = text.replace(/^([\p{L} .’'-]+)\s+(?=\S+@\S+|\+?\d[\d ().-]{8,})/u, '$1, ');
    if (answerFields(form, fields, now)) {
      for (const field of requestedDetails(t)) {
        const value = form.values[field];
        if (value && (field !== 'phone' || /^\+1\d{10}$/.test(value))) d.values[field] = value;
      }
    }
  }
  return prompt(d);
}

export async function finishLinked(
  d: LinkedDraft,
  id: string,
  actor: string,
  chat: string,
  stillCurrent: () => Promise<boolean>,
  api = tools,
  recordReceipt?: ReceiptRecorder,
) {
  const t = d.target;
  const stopped = 'I stopped before submitting. Check the time or start again.\n' + direct(t);
  const uncertain = 'I couldn’t verify a receipt. Check with the business before trying again.';
  if (!validLinked(d) || !d.delivery || !t.offer) return stopped;
  const slot = t.offer;
  let claimed = false,
    authorized = false,
    conflict = false;
  const current = async () => validLinked(d) && (await stillCurrent()) && !(await enforcementActive());
  const before = async () => {
    if (claimed || !(await current())) return false;
    claimed = await claimBooking(id, bookingActor(t, actor), chat, slot.start);
    conflict = !claimed && Date.parse(slot.start) > Date.now();
    authorized = claimed && (await current());
    return authorized;
  };
  try {
    if (t.kind === 'cal' && t.sourceSite) {
      const page = new URL(t.sourceSite);
      const fresh = await documentHtml(page, undefined, AbortSignal.timeout(5000));
      if (calLink(publishedBooking(page, fresh) ?? '') !== t.url) return stopped;
    }
    const { name, phone, email } = d.values;
    const receipt =
      t.kind === 'cal'
        ? name && email && validFormValue('name', name) && validFormValue('email', email)
          ? await api.submitCal(t.offer!, { name, email }, before)
          : undefined
        : t.agent
          ? t.agent.quote && d.window && (practice(t) || requestedDetails(t).every((f) => !!d.values[f]))
            ? await (api.agent?.book ?? bookAgent)(t.agent.site, d.window, t.party, {
                approved: t.agent.quote,
                id,
                before,
                contact: practice(t)
                  ? { name: 'Hugo Tester', phone: '+12025550148', email: 'hugo@example.com' }
                  : { name: name!, phone, email },
              })
            : undefined
          : practice(t) || (name && phone && validFormValue('name', name) && /^\+1\d{10}$/.test(phone))
            ? await api.submit(
                t.venue,
                t.offer!,
                practice(t) ? { name: 'Hugo Tester', phone: '+12025550148' } : { name: name!, phone: phone! },
                before,
                t.party,
                true,
              )
            : undefined;
    if (conflict && !authorized)
      return practice(t) ? 'I already tested that time. Try a different time.' : priorAttempt;
    if (!receipt || receipt.status !== 'confirmed')
      return authorized || receipt?.status === 'uncertain' ? uncertain : stopped;
    if (!authorized || !bookingReference(receipt.reference)) return uncertain;
    if (practice(t))
      return receipt.reference.startsWith('HX')
        ? 'Practice checkout verified! ' +
            label(d) +
            '. Test receipt #' +
            receipt.reference +
            '. No real booking or calendar change.'
        : uncertain;
    // Cal.com describes a host and meeting, not a public business location.
    if (t.kind === 'cal') return 'Booked! ' + label(d) + '. Check your email for the Cal.com invite.';
    const added = d.calendar && (await api.add(actor, t.venue, t.offer!, id, current).catch(() => false));
    if (dining(t.venue.service) === (t.party !== undefined))
      await recordVerifiedBooking(recordReceipt, t.venue, t.venue.service, slot.start, t.party);
    return (
      'Booked! ' +
      label(d) +
      '. Confirmation #' +
      receipt.reference +
      '.' +
      (d.calendar ? (added ? ' Added to your calendar.' : ' I couldn’t verify the calendar entry.') : '')
    );
  } catch {
    return authorized ? uncertain : stopped;
  }
}
