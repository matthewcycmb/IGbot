import { bookingPageURL } from './booking-page';
import { dining, merchants, type BrowserPlan } from './concierge-routing';
import { partyCount } from './form-fields';
import { multipleBookings } from './hugo-safety';

const request =
  /^(?:(?:hey )?hugo[, ]+)?(?:(?:can|could|will|would) (?:you|u) )?(?:(?:please|pls) )?(?:book|reserve|schedule|get|make) (?:me |us )?(?:a )?(?:table|dinner|lunch|brunch|reservation)\b/i;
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
  const matches = merchants().filter((v) => v.url === raw);
  if (matches.length !== 1 || !dining(matches[0].service)) return;
  const venue = matches[0];
  const body = text.replace(raw, ' ').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!request.test(body)) return;
  // Reject a conflicting venue, extra service, second date or condition.
  // The shared booking flow owns date interpretation and missing fields.
  const rest = (' ' + body.replace(request, ' ').replace(/[.,!?]/g, ' ') + ' ')
    .replace(' ' + venue.name.toLowerCase() + ' ', ' ')
    .replace(/\s+/g, ' ');
  const details = partyCount(rest) ? rest.replace(guests, ' ') : rest;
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
