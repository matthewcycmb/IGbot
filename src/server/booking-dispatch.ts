import { dining, merchants, matchBrowserPlan, type BrowserPlan } from './concierge-routing';
import { matchMerchantLink } from './concierge-link';
import { phoneIntent, type PhonePlan } from './concierge-phone';
import { vapiVenues, voiceDestination } from './concierge-vapi';
import type { ConciergeVenue } from './concierge-browser';
import type { SalonVenue } from './salon-types';
import { salonVenues } from './salon-venues';
import { haircutRequest } from './salon-language';

const key = (s: string) => s.normalize('NFKC').toLowerCase().replaceAll('’', "'").trim().replace(/\s+/g, ' ');
const branch = (v: SalonVenue) => key(v.name + ', ' + v.area);
const sameShop = (a: SalonVenue, b: SalonVenue) =>
  branch(a) === branch(b) &&
  a.currency === b.currency &&
  a.durationMinutes === b.durationMinutes &&
  a.timeZone === b.timeZone;
export function isBrowserVenue(v: SalonVenue): v is ConciergeVenue {
  return 'service' in v;
}

type Route =
  | { method: 'browser'; plan: BrowserPlan }
  | { method: 'salon' }
  | { method: 'phone'; phone: PhonePlan }
  | { method: 'lookup' };

// Read-only partners never represent permission to reserve. Explicit calls
// and telephone-directory questions should not silently become web bookings.
export function bookingRoute(text: string): Route | undefined {
  const phone = phoneIntent(text);
  if (phone && /\b(?:call|phone number|number (?:for|to)|contact (?:details|info))\b/i.test(text))
    return { method: 'phone', phone };
  const link = matchMerchantLink(text);
  if (link) return { method: 'browser', plan: link };
  if (/\b(?:open ?table|mindbody|availability|openings|available|show me)\b/i.test(text))
    return { method: 'lookup' };
  const plan = matchBrowserPlan(text);
  if (plan) return { method: 'browser', plan };
  const named = ' ' + key(text).replace(/[,!?]/g, ' ').replace(/\.$/, '') + ' ';
  if (
    haircutRequest(text) &&
    (salonVenues().some((v) => named.includes(' ' + key(v.name) + ' ')) ||
      (process.env.HUGO_WEB_ENABLED === '1' &&
        process.env.HUGO_SALON_SETMORE === '1' &&
        named.includes(' 100 stars ')))
  )
    return { method: 'salon' };
  if (phone) {
    const same = (v: SalonVenue) => branch(v) === key(phone.place);
    // A reviewed phone alias may identify a shop even when the full name
    // was omitted. Never transfer an ambiguous alias to another branch.
    const candidates = merchants().filter(
      (v) => same(v) && (dining(v.service) ? 'restaurant' : key(v.service)) === phone.service,
    );
    if (candidates.length === 1) {
      const { id: venueId, service } = candidates[0];
      return { method: 'browser', plan: { venueId, service } };
    }
    return { method: 'phone', phone };
  }
}

// Only use a direct booking integration configured for the same service,
// branch, currency and duration. A named provider must not be substituted.
export function checkoutOptions(merchant: ConciergeVenue): SalonVenue[] {
  if (key(merchant.service) !== 'haircut' || merchant.staff) return [merchant];
  const alternatives = salonVenues().filter((v) => sameShop(v, merchant));
  return [...alternatives.filter((v) => v.square), merchant, ...alternatives.filter((v) => !v.square)];
}

// Choose at most two lookups. Fan out within a tier, never launch a paid
// browser alongside an eligible API request. Charge only reads actually run.
export function bookingTiers(venues: SalonVenue[]) {
  // Two API configurations must not crowd out the only guest checkout.
  // Fall through on a failed read only, never after a booking attempt.
  const api = venues.filter((v) => v.square).slice(0, venues.some((v) => !v.square) ? 1 : 2);
  const browser = venues.filter((v) => !v.square).slice(0, 2 - api.length);
  return [api, browser].filter((tier) => tier.length);
}

// Phone calls use Vancouver local time today. Directory entries on their own
// cannot authorize switching to a different branch, service or staff member.
export function phoneForVenue(v: SalonVenue | ConciergeVenue, party?: number): PhonePlan | undefined {
  if (v.timeZone !== 'America/Vancouver' || (isBrowserVenue(v) && v.staff)) return;
  const service = isBrowserVenue(v) ? (dining(v.service) ? 'restaurant' : key(v.service)) : 'haircut';
  if (service === 'restaurant' && (!party || party > 8)) return;
  const candidates = vapiVenues().filter(
    (entry) => entry.service === service && key(entry.place) === branch(v),
  );
  if (candidates.length !== 1) return;
  const { place } = candidates[0];
  const destination = voiceDestination(place, service);
  if (destination) return { place, destination, service, party: service === 'restaurant' ? party : 1 };
}
