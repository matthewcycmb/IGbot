import { localHaircuts } from './local-booking-places';
import { areaReply } from './bot-location';
import { conciergeVenues, type ConciergeVenue } from './concierge-browser';
import { discoverBooking } from './concierge-discovery';
import { findConciergePlaces, placesConfigured, reviewed } from './concierge-places';
import { partyCount } from './form-fields';
import { multipleBookings, suspicious } from './hugo-safety';

export type BrowserPlan = { venueId: string; service: string; party?: number };
export const dining = (service: string) => /^(?:restaurant|dining|table)$/i.test(service);
// A restaurant name plus "dinner" doesn't always mean a table. Recheck at
// follow-up too, before a party size, contact or approval can advance a draft.
const takeaway =
  /\b(?:pick ?up|take ?(?:out|away)|carry ?out|to go|deliver(?:y|ies|ed|ing)?|drop ?off|door ?dash|uber ?eats|skip ?the ?dishes)\b/;
const cinema = /\b(?:movies?|cinema|cineplex|show ?times?|screenings?)\b/;
const wording = (text: string) =>
  clean(text)
    .replace(/[\p{Pd}\s]+/gu, ' ')
    .replace(/\b(?:want|need|like) to go to\b/g, '');
export function nonTableRequest(text: string) {
  const q = wording(text);
  return takeaway.test(q) || cinema.test(q) || /\btickets?\b/.test(q);
}

// Keep actual purchases outside the table reservation and generic shopping
// flows. Public menu or showtime questions still go to the read-only tools.
export function purchaseHandoff(text: string) {
  const q = wording(text);
  if (
    !/^(?:(?:hey )?hugo[, ]+)?(?:(?:can|could|would|will) (?:you|u) )?(?:(?:please|pls) )?(?:order|buy|purchase|book|reserve|get (?:me|us)|grab (?:me|us))\b/.test(
      q,
    ) ||
    /\b(?:if|maybe|unless|never|not|don't|cancel|remind\w*|already|status|waitlist|menu|link|address|phone|prices?|hours?|show ?times?|flight|hotel|ride|taxi|airport|haircut|appointment)\b|https?:/.test(
      q,
    )
  )
    return;
  if (cinema.test(q) && /\b(?:tickets?|seats?)\b/.test(q))
    return (
      'I can check showtimes. You’ll need to pick seats and finish checkout on the cinema’s site.' +
      (/\bcineplex\b/.test(q) ? '\nhttps://www.cineplex.com/' : '')
    );
  if (
    takeaway.test(q) &&
    /\b(?:take ?(?:out|away)|carry ?out|dinner|lunch|brunch|breakfast|meal|food|pizza|sushi|burgers?|tacos?|noodles|ramen|wings|coffee|sandwich(?:es)?|door ?dash|uber ?eats|skip ?the ?dishes)\b/.test(
      q,
    )
  )
    return 'I can help find the menu. You’ll need to place the order on the restaurant’s site or delivery app.';
}
export function merchants() {
  return process.env.HUGO_CONCIERGE === '1' ? conciergeVenues() : [];
}
const clean = (s: string) =>
  s.normalize('NFKC').toLowerCase().replaceAll('’', "'").trim().replace(/\s+/g, ' ');
export function reviewedAddress(text: string) {
  const place =
    /^(?:hugo[, ]+)?(?:(?:(?:what's|what is|whats|send me) (?:the )?)?(?:street )?(?:address|location) (?:for|of)|where(?:'s| is)) (.+?)\??$/.exec(
      clean(text),
    );
  if (!place || !/^[a-z0-9 &'.,-]{2,85}$/.test(place[1])) return;
  const match = reviewed(place[1], '');
  if (match) return match.name + ' is at ' + match.address + '.';
}
function contains(s: string, name: string) {
  const words = (v: string) =>
    v
      .replace(/[.,!?]+(?=\s|$)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  return (' ' + words(s) + ' ').includes(' ' + words(clean(name)) + ' ');
}
const booking =
  /^(?:(?:hey )?hugo[, ]+)?(?:(?:can|could|will) (?:you|u) |please )?(?:book|reserve|schedule|get me|make (?:me )?an? appointment)\b/i;
export function matchBrowserPlan(text: string): BrowserPlan | undefined {
  const s = clean(text).replace(/[.!?]+$/, '');
  if (
    s.length > 280 ||
    !booking.test(s) ||
    suspicious(text) ||
    multipleBookings(text) ||
    /[@$<>]|https?:|www\.|\b(?:call|flight|hotel|medical|hospital|surgery|remind|waitlist|already|cancel|instead|maybe|if|or|not|don'?t|never|unless|without|except|before|after|deposit|allerg\w*|wheelchair|outdoor\w*|patio|pay|card)\b/.test(
      s,
    )
  )
    return;
  const matches = merchants().filter(
    (v) =>
      contains(s, v.name) &&
      (dining(v.service)
        ? !nonTableRequest(s) && /\b(?:dinner|lunch|table|reservation|brunch)\b/.test(s)
        : contains(s, v.service)),
  );
  if (matches.length !== 1) return;
  const venue = matches[0];
  return { venueId: venue.id, service: venue.service };
}
// Keep the requested party out of clock parsing. A late change must invalidate
// the previous quote even if the next search returns the same time.
export function merchantTurn(text: string, venue: ConciergeVenue, plan: BrowserPlan, initial: boolean) {
  let body = initial ? text.replace(venue.url, ' ') : text;
  const previous = plan.party;
  if (dining(venue.service)) {
    const n = partyCount(text, !initial && !plan.party);
    if (n) {
      plan.party = Number(n);
      body = body.replace(
        /\b(?:for|party of|group of|there(?:'s| are))\s+(?:\d{1,2}|[a-z]+)\b(?!\s*(?:am|pm|:))/i,
        ' ',
      );
      if (partyCount(text, true) && !partyCount(text)) body = '';
    }
  }
  if (initial)
    for (const token of [venue.name, venue.service]) {
      const i = body.toLowerCase().indexOf(token.toLowerCase());
      if (i >= 0) body = body.slice(0, i) + ' ' + body.slice(i + token.length);
    }
  return { body: body.replace(/\btomorrow night\b/i, 'tomorrow evening'), changed: previous !== plan.party };
}
export function placeSearch(text: string) {
  if (process.env.HUGO_CONCIERGE !== '1' || process.env.HUGO_WEB_ENABLED !== '1') return;
  const s = clean(text)
    .replace(/^(?:hugo[, ]+)?(?:(?:can|could) (?:you|u) |please )?/, '')
    .replace(/[.!?]+$/, '');
  const m =
    /^(?:find|look up|check|book|schedule|show)(?: me)? (?:an? |that )?(barber|hair salon|yoga class|fitness class|oil change|repair shop|spa|restaurant|korean place|100 stars) (?:in|near|on) (.+)$/.exec(
      s,
    );
  if (!m) return;
  const area = areaReply(m[2]) ?? (m[2] === 'robson' ? 'Robson' : undefined);
  if (
    !area ||
    (!placesConfigured() &&
      !['100 stars', 'korean place'].includes(m[1]) &&
      !(process.env.HUGO_LOCAL_HAIRCUTS === '1' && localHaircuts(m[1], area).length))
  )
    return;
  return { search: () => placeLink(m[1], area) };
}
export async function placeLink(query: string, area: string) {
  const [p] = await findConciergePlaces(query, area);
  if (!p) return 'I couldn’t verify a place there. Do you have a name or booking link?';
  const url =
    (p.website && p.source === 'google'
      ? await discoverBooking(p.website).catch(() => undefined)
      : undefined) ??
    p.website ??
    p.mapUrl;
  return (
    p.name +
    ' is at ' +
    p.address +
    '. ' +
    (url ? 'Check availability here.' : 'I couldn’t verify an online booking page.') +
    ' Nothing booked.' +
    (url ? '\n' + url : '') +
    (p.attribution ? '\n' + p.attribution : '')
  );
}
