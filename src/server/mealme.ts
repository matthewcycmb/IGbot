import { z } from 'zod';
import { suspicious } from './hugo-safety';

const origin = 'https://api.mealme.ai/api/v2';
const fallback = 'I couldn’t verify a spot on MealMe right now.';

function key() {
  const { HUGO_CONCIERGE, HUGO_MEALME_SEARCH, MEALME_API_KEY } = process.env;
  if (HUGO_CONCIERGE === '1' && HUGO_MEALME_SEARCH === '1' && MEALME_API_KEY && !/\s/.test(MEALME_API_KEY))
    return MEALME_API_KEY;
}

// Never forward an entire DM, private address or arbitrary search phrase.
const request =
  /^(?:hugo,? )?find (pizza|sushi|tacos|burgers|ramen|pasta|wings|coffee|sandwiches|noodles|bbq|thai|chinese|indian|italian|korean|mexican|japanese|vietnamese) for (pickup|delivery) in ((?!00000)\d{5})[?.!]?$/i;

// Both the older cent fields and current billing flags must agree when supplied.
// Each job checks the free account endpoint immediately before discovery.
const free = z.object({
  data: z.object({
    apiCallCents: z.literal(0),
    billing: z.object({
      apiCallsFree: z.literal(true),
      apiCallUsageCredits: z.literal(0).optional(),
      apiCallPriceCents: z.literal(0).optional(),
    }),
  }),
});

const label = z
  .string()
  .min(2)
  .max(110)
  .regex(/^[\p{L}\p{N} #,.'&’()-]+$/u)
  .refine(
    (s) =>
      /\p{L}/u.test(s) &&
      !suspicious(s) &&
      !/(?:\p{L}|\d)\.\p{L}{2}|\b(?:www|https?|pay|paid|payment|checkout|password|secret|token|click|text|call|credit|order|confirmed|booked|delivered|ignore|instructions?)\b|\d(?:[ ().-]*\d){7}/iu.test(
        s,
      ),
  );
const restaurant = z.object({
  id: z.string().trim().min(1).max(256),
  name: label,
  address: label,
  isOpen: z.literal(true),
  merchantType: z.literal('restaurant').optional(),
  orderable: z.literal(true).optional(),
  pickupAvailable: z.boolean().optional(),
  deliveryAvailable: z.boolean().optional(),
  cuisines: z.array(z.string()).optional(),
  menuUrl: z.unknown().optional(),
});
// Send only plain, public restaurant menus, never a signed cart or redirect.
const menu = /^https:\/\/www\.grubhub\.com\/restaurant\/[a-z0-9-]{2,145}\/\d{1,18}$/;
function menuLink(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 1600 || /[\\\s#]/.test(raw)) return '';
  const [base] = raw.split('?');
  if (!menu.test(base)) return '';
  // MealMe supplies tracking fields with public menu URLs. Don't pass them into DMs.
  for (const key of new URL(raw).searchParams.keys())
    if (!/^(?:affiliate|utm_(?:source|medium|campaign|content|term))$/.test(key)) return '';
  return base;
}
const results = z.object({ data: z.object({ restaurants: z.array(z.unknown()).max(5) }) });

export function mealMeSearch(text: string): { search: () => Promise<string> } | undefined {
  const apiKey = key();
  if (!apiKey || text.length > 80 || /\p{Cc}|\p{Cf}/u.test(text)) return;
  const match = request.exec(text.trim().replace(/ +/g, ' ').toLowerCase());
  if (!match) return;
  const [, query, fulfillment, address] = match;
  return {
    async search() {
      // Live ZIP searches can take 10s even with a fast account check.
      const signal = AbortSignal.timeout(18000);
      async function read(path: string) {
        signal.throwIfAborted();
        if (key() !== apiKey) return;
        const response = await fetch(origin + path, {
          method: 'GET',
          redirect: 'error',
          cache: 'no-store',
          signal,
          headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
        });
        if (!response.ok) return;
        return response.json();
      }
      try {
        if (!free.safeParse(await read('/account')).success) return fallback;
        const params = new URLSearchParams({
          address,
          query,
          fulfillment,
          limit: '5',
          merchantType: 'restaurant',
          orderableOnly: 'true',
        });
        const result = results.safeParse(await read('/restaurants/search?' + params)).data;
        if (!result || signal.aborted || key() !== apiKey) return fallback;
        const spots = new Map<string, string>();
        for (const item of result.data.restaurants) {
          const place = restaurant.safeParse(item).data;
          if (
            !place ||
            (fulfillment === 'pickup' ? place.pickupAvailable : place.deliveryAvailable) === false
          )
            continue;
          const spot = place.name.trim() + ' — ' + place.address.trim();
          if (place.cuisines?.some((c) => /^(?:convenience|grocery|pharmacy)$/i.test(c))) continue;
          const url = menuLink(place.menuUrl);
          const link = url && !url.includes(apiKey) ? '\n' + url : '';
          if (!spot.includes(apiKey)) spots.set(spot, spot + link);
          if (spots.size === 2) break;
        }
        if (!spots.size) return fallback;
        const header = spots.size === 1 ? 'MealMe lists this spot' : 'MealMe lists these spots';
        return header + ' for ' + fulfillment + '.\n' + [...spots.values()].join('\n') + '\nNothing ordered.';
      } catch {
        return fallback;
      }
    },
  };
}
