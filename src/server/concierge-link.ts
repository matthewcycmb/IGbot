import { bookingPageURL } from './booking-page';
import { dining, matchBrowserPlan, merchants, type BrowserPlan } from './concierge-routing';
import { partyCount } from './form-fields';
import { multipleBookings } from './hugo-safety';

const request =
  /^(?:(?:hey )?hugo[, ]+)?(?:(?:can|could|will|would) (?:you|u) )?(?:(?:please|pls) )?(?:book|reserve|schedule|get|make) (?:me |us )?(?:a )?(?:table|dinner|lunch|brunch|reservation)\b/i;
const appointment =
  /^(?:(?:hey )?hugo[, ]+)?(?:(?:can|could|will|would) (?:you|u) )?(?:(?:please|pls) )?(?:book|reserve|schedule|make (?:me )?an appointment for) (?:me )?(?:an? )?/i;
const guests =
  /\b(?:for|party of|group of) (?:[1-9]\d?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?: (?:people|guests?))?\b(?!\s*(?:[ap]m|:))/i;
const day =
  /\b(?:today|tomorrow|tmr|tmrw|tonight|(?:this |next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i;
const time = /\b(?:(?:1[0-2]|0?[1-9])(?::[0-5]\d)? ?[ap]m|noon|morning|afternoon|evening|night)\b/i;

// A pasted link can only identify a configured, public guest page. Never
// forward the link to a browser, derive a submission URL or authorize a write.
export function matchMerchantLink(text: string): BrowserPlan | undefined {
  if (text.length > 600 || !text.includes('https://')) return;
  const url = bookingPageURL(text);
  if (!url || multipleBookings(text)) return;
  const raw = text.match(/(?:^|\s)(https:\/\/\S+)/)?.[1].replace(/[.,!?]+$/, '');
  if (raw !== url.href) return;
  const body = text.replace(raw, ' ').trim().replace(/\s+/g, ' ').toLowerCase();
  const entries = merchants().filter((v) => v.url === raw);
  const first = entries[0];
  if (!first) return;
  // A reviewed multi-service menu can be shared by one branch. Never
  // infer the service from the URL or resolve duplicate staff or locations.
  if (
    entries.length > 1 &&
    !entries.every(
      (v) => v.navigate && v.name === first.name && v.area === first.area && v.timeZone === first.timeZone,
    )
  )
    return;
  const subject = body.replace(appointment, '').replace(/[.,!?]/g, ' ');
  const matches = entries.filter((v) =>
    dining(v.service) ? request.test(body) : (subject + ' ').startsWith(v.service.toLowerCase() + ' '),
  );
  if (matches.length !== 1) return;
  const venue = matches[0];
  const table = dining(venue.service);
  const prefix = (table ? request : appointment).exec(body)?.[0];
  if (!prefix) return;
  let remainder = body.slice(prefix.length);
  if (!table) {
    // The URL identifies a merchant, never a service. Reuse the named
    // booking policy and require the exact service as the object of the verb.
    const service = venue.service.toLowerCase();
    if (!remainder.startsWith(service) || !/^(?:$|[\s.,!?])/.test(remainder.slice(service.length))) return;
    const named = matchBrowserPlan('book ' + remainder + ' at ' + venue.name);
    if (named?.venueId !== venue.id || named.service !== venue.service) return;
    remainder = remainder.slice(service.length);
  }
  // Reject a conflicting venue, extra service, second date or condition.
  // The shared booking flow owns date interpretation and missing fields.
  const rest = (' ' + remainder.replace(/[.,!?]/g, ' ') + ' ')
    .replace(/\s+/g, ' ')
    .replace(' ' + venue.name.toLowerCase() + ' ', ' ')
    .replace(/\s+/g, ' ');
  const details = table && partyCount(rest) ? rest.replace(guests, ' ') : rest;
  if (
    details
      .replace(day, ' ')
      .replace(time, ' ')
      .replace(/\b(?:here|there|at|on|for|please|pls)\b/g, ' ')
      .trim()
  )
    return;
  return { venueId: venue.id, service: venue.service };
}
