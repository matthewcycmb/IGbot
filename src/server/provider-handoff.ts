import { z } from 'zod';
import { privateDetails } from './action-intent';
import { publicCitation } from './hugo-links';
import { multipleBookings, suspicious } from './hugo-safety';

// These are operator-reviewed, public destinations, never a customer cart,
// signed session or URL supplied by a model. They grant no right to transact.
const forms = {
  salon: /^https:\/\/www\.fresha\.com\/(?:a|book-now|lp\/en\/bt)\/[a-z0-9/-]+$/i,
  movie: /^https:\/\/www\.cineplex\.com\/(?:theatre|movie)\/[a-z0-9-]+$/i,
  food: /^https:\/\/(?:www\.grubhub\.com\/restaurant|order\.toasttab\.com\/online)\/[a-z0-9_/-]+$/i,
  stay: /^https:\/\/www\.booking\.com\/hotel\/[a-z]{2}\/[a-z0-9-]+\.html$/i,
};
const link = z.strictObject({
  kind: z.enum(['salon', 'movie', 'food', 'stay']),
  name: z
    .string()
    .min(3)
    .max(80)
    .regex(/^[\p{L}\d][\p{L}\d &'’.-]+$/u),
  url: z.string().max(280),
});
type Destination = z.infer<typeof link>;
const listed: Destination[] = [
  {
    kind: 'movie',
    name: 'Cineplex Coquitlam',
    url: 'https://www.cineplex.com/theatre/cineplex-cinemas-coquitlam-and-vip',
  },
  {
    kind: 'salon',
    name: 'Fresha in Coquitlam',
    url: 'https://www.fresha.com/lp/en/bt/barbershops/in/ca-vancouver/coquitlam',
  },
];
const words = (v: string) =>
  v
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/[,.!?]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
function entries() {
  const config = process.env.HUGO_CHECKOUT_LINKS;
  if (!config) return listed;
  if (config.length > 50000) return [];
  try {
    return [...listed, ...z.array(link).max(100).parse(JSON.parse(config))];
  } catch {
    return [];
  }
}
const targets = {
  movie: /\b(?:tickets?|showtimes?|screening|movies?|seats?)\b/,
  salon: /\b(?:barber|barbers|barbershops?|haircuts?)\b/,
  food: /\b(?:pickup|pick up|takeout|take out|to go|delivery|delivered|order food)\b/,
  stay: /\b(?:hotel|stay|room|accommodation)\b/,
};
const replies = {
  movie: 'Pick your showtime and seats here. No tickets bought.',
  salon: 'Check times and finish booking on Fresha. Nothing booked yet.',
  food: 'Here’s the menu. Review the total and place your order there. Nothing ordered yet.',
  stay: 'Check the dates and finish on Booking.com. Nothing booked yet.',
};
export function providerHandoff(text: string): string | undefined {
  if (
    process.env.HUGO_CONCIERGE !== '1' ||
    text.length > 230 ||
    /[:/@$<>]|\bwww\.|\p{Cc}/iu.test(text) ||
    suspicious(text) ||
    privateDetails(text) ||
    multipleBookings(text)
  )
    return;
  const q = words(text);
  if (
    !/^(?:hey )?(?:hugo )?(?:(?:can|could|will|would) (?:u|you) )?(?:please )?(?:find|check|book|reserve|buy|order|get|grab|show|send)\b/.test(
      q,
    ) ||
    /\b(?:no|never|not|don't|maybe|if|or|unless|instead|cancel|change|reschedule|already|remind\w*|status|pay|password|refund|call|number|address)\b/.test(
      q,
    )
  )
    return;
  const matches = entries().filter((v) => (' ' + q + ' ').includes(' ' + words(v.name) + ' '));
  if (matches.length !== 1) return;
  const { kind, url, name } = matches[0];
  // A venue name alone is not an instruction. Reject a second destination.
  const rest = (' ' + q + ' ').replace(' ' + words(name) + ' ', ' ');
  if (
    /\b(?:and|plus|except|other|different|also|then|versus|vs|but|another|without|near|around|instead|from there|dont|avoid)\b|[&;]/.test(
      rest,
    )
  )
    return;
  if (!targets[kind].test(rest) || Object.entries(targets).some(([k, re]) => k !== kind && re.test(rest)))
    return;
  if (
    publicCitation(url) !== url ||
    !forms[kind].test(url) ||
    /(?:^|\/)(?:login|auth|checkout|order|pay|private|cart|cancel|reset|redirect|redeem|token|session)(?:[/-]|$)/i.test(
      new URL(url).pathname,
    )
  )
    return;
  return replies[kind] + '\n' + url;
}
