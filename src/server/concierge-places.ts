import { z } from 'zod';
import { localHaircuts, type LocalBookingPlace } from './local-booking-places';
import { publicCitation } from './hugo-links';
import { resolveRestaurant } from './reservation-directory';
import { setmoreShop } from './salon-setmore';

export type ConciergePlace = {
  name: string;
  address: string;
  website?: string;
  phone?: string;
  source: 'reviewed' | 'google';
  placeId?: string;
  mapUrl?: string;
  attribution?: string;
  lat?: number;
  lng?: number;
  requiresConfirmation: true;
};

function apiKey() {
  const key = process.env.HUGO_GOOGLE_PLACES_API_KEY;
  return key && /^[\w-]{1,256}$/.test(key) ? key : undefined;
}

export function placesConfigured() {
  return !!apiKey();
}

// These are suggestions only. The caller must verify a chosen branch and
// resolve any actual call or checkout against an independent reviewed destination.
export function reviewed(query: string, area: string): ConciergePlace | undefined {
  const robson = /^robson(?: st(?:reet)?)?(?:,? vancouver)?(?:,? bc)?$/i;
  const vancouver = /^vancouver(?:,? bc)?$/i;
  const korean = /^(?:(?:the|that|a) )?korean(?: (?:place|restaurant|spot))?(?: (?:on|in|at) (.+))?$/i.exec(
    query,
  );
  let restaurant = resolveRestaurant(query) ?? resolveRestaurant(query + ', ' + (area || 'Vancouver'));
  if (korean && robson.test(korean[1] ?? area)) restaurant = resolveRestaurant('Kosoo, Robson');
  if (
    restaurant &&
    (!area ||
      resolveRestaurant(restaurant.name + ', ' + area) === restaurant ||
      (restaurant.name === 'Kosoo Robson' && (vancouver.test(area) || robson.test(area))))
  ) {
    return {
      name: restaurant.name,
      address: restaurant.address,
      phone: restaurant.phone,
      website: restaurant.url,
      source: 'reviewed',
      requiresConfirmation: true,
    };
  }
  if (
    /^100 stars(?: barber(?: ?shop)?(?: & salon)?)?(?:,? (?:in )?coquitlam)?$/i.test(query) &&
    (!area || /^coquitlam(?:,? bc)?$/i.test(area))
  ) {
    return {
      name: setmoreShop.name,
      address: '#403-100 Schoolhouse St, Coquitlam',
      website: setmoreShop.url,
      source: 'reviewed',
      requiresConfirmation: true,
    };
  }
  const shops = localHaircuts(query, area);
  if (
    shops.length === 1 &&
    !/^(?:barbers?|barber ?shops?|hair salons?|hair ?cuts?|men['’]?s hair ?cuts?|hairdressers?)$/i.test(query)
  )
    return localPlace(shops[0]);
}

function localPlace(p: LocalBookingPlace): ConciergePlace {
  return {
    name: p.name,
    address: p.address,
    website: p.website,
    source: 'reviewed',
    requiresConfirmation: true,
  };
}

const requestFields = [
  'id',
  'businessStatus',
  'displayName',
  'formattedAddress',
  'websiteUri',
  'internationalPhoneNumber',
  'googleMapsUri',
  'location',
  'attributions',
]
  .map((k) => 'places.' + k)
  .join(',');
const label = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^<>@\p{Cc}\p{Cf}]+$/u)
  .refine((value) => !/(?:https?:|www\.|\b\w+\.[a-z]{2,}\b)/i.test(value));
const listing = z.object({
  id: z.string().regex(/^[\w-]{1,255}$/),
  businessStatus: z.literal('OPERATIONAL'),
  displayName: z.object({ text: label }),
  formattedAddress: label,
  websiteUri: z.string().max(1024).optional(),
  internationalPhoneNumber: z.string().max(40).optional(),
  googleMapsUri: z.string().max(1024).optional(),
  location: z
    .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
    .optional(),
  attributions: z
    .array(z.object({ provider: label, providerUri: z.string().max(350) }))
    .max(3)
    .optional(),
});
function result(item: unknown): ConciergePlace | undefined {
  const place = listing.safeParse(item).data;
  if (!place) return;
  const credits = ['Google Maps'];
  for (const { provider, providerUri } of place.attributions ?? []) {
    const link = publicCitation(providerUri);
    if (!link) return;
    credits.push(provider + ' ' + link);
  }
  const attribution = credits.join(' · ');
  if (attribution.length > 375) return;
  const answer: ConciergePlace = {
    name: place.displayName.text,
    address: place.formattedAddress,
    placeId: place.id,
    source: 'google',
    requiresConfirmation: true,
    attribution,
  };
  const website = place.websiteUri && publicCitation(place.websiteUri);
  if (website) answer.website = website;
  const map = place.googleMapsUri && publicCitation(place.googleMapsUri);
  if (map) {
    const parsed = new URL(map);
    if (
      parsed.hostname === 'maps.google.com' ||
      (parsed.hostname === 'www.google.com' && parsed.pathname.startsWith('/maps/'))
    )
      answer.mapUrl = map;
  }
  const phone = place.internationalPhoneNumber?.replace(/[ ().-]/g, '');
  if (phone && /^\+[1-9]\d{7,14}$/.test(phone)) answer.phone = phone;
  if (place.location) {
    answer.lat = place.location.latitude;
    answer.lng = place.location.longitude;
  }
  return answer;
}

// Supply a business or service name and coarse location, never an entire DM.
// Only discovery runs here. No service links are visited or saved.
function safePart(text: string) {
  return (
    /^[\p{L}\p{M}\p{N} '&’.,()-]+$/u.test(text) &&
    /\p{L}/u.test(text) &&
    !/[\p{L}\d]\.[a-z]{2,}\b/iu.test(text) &&
    text.replace(/\D/g, '').length < 6 &&
    !/\b(?:hugo|book me|reserve me|my name|my phone|phone number|email|call me|password|passcode|verification code|credit card|passport|ignore instructions)\b/i.test(
      text,
    )
  );
}
export async function findConciergePlaces(query: string, area = ''): Promise<ConciergePlace[]> {
  if (query.length > 96 || area.length > 60 || !safePart(query) || (area && !safePart(area))) return [];
  const business = query.trim().replace(/ +/g, ' '),
    location = area.trim().replace(/ +/g, ' ');
  const known = reviewed(business, location);
  if (known) return [known];
  // A valid provider result, including an empty set or a closed business,
  // is authoritative. Local suggestions are only an outage fallback.
  const listed = await googlePlaces(business, location);
  return listed ?? localHaircuts(business, location).slice(0, 3).map(localPlace);
}

export async function searchGooglePlaces(query: string, area = ''): Promise<ConciergePlace[]> {
  if (query.length > 96 || area.length > 60 || !safePart(query) || (area && !safePart(area))) return [];
  return (await googlePlaces(query.trim().replace(/ +/g, ' '), area.trim().replace(/ +/g, ' '))) ?? [];
}

async function googlePlaces(business: string, location: string): Promise<ConciergePlace[] | undefined> {
  const key = apiKey();
  if (!key) return;
  try {
    const response = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(3500),
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': requestFields,
      },
      body: JSON.stringify({
        textQuery: location ? business + ' in ' + location : business,
        pageSize: 3,
        languageCode: 'en',
      }),
    });
    if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) return;
    const rows = z.object({ places: z.array(z.unknown()).max(3) }).safeParse(await response.json())
      .data?.places;
    const choices: ConciergePlace[] = [];
    for (const row of rows ?? []) {
      const choice = result(row);
      if (choice && !choices.some((other) => other.placeId === choice.placeId)) choices.push(choice);
    }
    return choices;
  } catch {
    return;
  }
}
