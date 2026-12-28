// Reviewed, first-party reservation contacts. The model can select a place,
// never a recipient, web origin, phone number or instructions to a venue.
import { Temporal } from '@js-temporal/polyfill';
import { localZone } from '../zone';

type Venue = {
  name: string;
  address: string;
  phone: string;
  byPhone: boolean;
  url: string;
  email?: string;
  aliases: string[];
  area: string[];
  emailLead?: 'next-day' | '48h';
};
const venues: Venue[] = [
  {
    name: 'Kosoo Robson',
    address: '1128 Robson Street, Vancouver',
    aliases: [
      'Kosoo',
      'Kosoo Robson',
      'Kosoo on Robson',
      'Kosoo at 1128 Robson St',
      'Kosoo at 1128 Robson Street',
      'Kosoo Robson at 1128 Robson Street',
    ],
    area: ['Robson', 'Robson St', 'Robson Street', 'Downtown', 'Downtown Vancouver', 'West End'],
    url: 'https://kosoo.ca/',
    phone: '+16044288414',
    byPhone: true,
    email: 'info@kosoorestaurant.ca',
  },
  {
    name: 'Amrut Kitchen & Bar',
    address: '433 W Pender Street, Vancouver',
    aliases: [
      'Amrut',
      'Amrut Kitchen & Bar',
      'Amrut Kitchen and Bar',
      'Amrut Kitchen & Bar at 433 W Pender St',
    ],
    area: ['Downtown', 'Downtown Vancouver', 'West Pender', 'W Pender'],
    url: 'https://amrutkitchenandbar.ca/contact/',
    phone: '+17787761934',
    byPhone: true,
    email: 'reservation@amrutkitchenandbar.ca',
  },
  {
    name: 'Luppolo Brewing Co',
    address: '1123 Venables Street, Vancouver',
    aliases: [
      'Luppolo',
      'Luppolo Brewing',
      'Luppolo Brewing Co',
      'Luppolo Brewing Company',
      'Luppolo Brewing Co at 1123 Venables St',
    ],
    area: ['East Vancouver', 'Strathcona', 'Venables'],
    url: 'https://www.luppolobrewing.ca/reservations',
    phone: '+16042554997',
    byPhone: true,
    email: 'reservations@luppolobrewing.ca',
    emailLead: 'next-day',
  },
  {
    name: 'Sun Bo Kong',
    address: '1363 Kingsway, Vancouver',
    aliases: ['Sun Bo Kong', 'Sun Bo Kong Vegetarian Restaurant', 'Sun Bo Kong at 1363 Kingsway'],
    area: ['Kingsway', 'East Vancouver', 'Kensington-Cedar Cottage'],
    url: 'https://www.sunbokong.com/reservation',
    phone: '+16042558927',
    byPhone: true,
    email: '2016sunbokong@gmail.com',
    emailLead: '48h',
  },
  {
    name: "Johnny's on Oak",
    address: '3838 Oak Street, Vancouver',
    aliases: ["Johnny's on Oak", "Johnny's on Oak at 3838 Oak St"],
    area: ['Oak Street', 'Oak St', 'Shaughnessy'],
    url: 'https://johnnysonoak.ca/contact-us/',
    phone: '+16047323777',
    byPhone: true,
  },
];
const normalized = (s: string) =>
  s.trim().toLowerCase().replaceAll('’', "'").replace(/\.$/, '').replace(/ +/g, ' ');

export function resolveRestaurant(place: string): Readonly<Venue> | undefined {
  if (/[\p{Cc}\p{Cf}]/u.test(place)) return;
  const [name, ...areas] = place.split(',').map(normalized);
  const area = areas
    .join(', ')
    .replace(/, (?:bc|british columbia)$/, '')
    .replace(/, vancouver$/, '');
  if (!area) return;
  const matches = venues.filter(
    (v) =>
      v.aliases.some((n) => normalized(n) === name) &&
      (area === 'vancouver' || v.area.some((a) => normalized(a) === area)),
  );
  if (matches.length === 1) return matches[0];
}

export function emailAllowed(place: string, day: string, time: string, now = Date.now()): boolean {
  const v = resolveRestaurant(place);
  if (!v?.email || !/^\d{4}-\d\d-\d\d$/.test(day) || !/^\d\d:\d\d$/.test(time)) return false;
  try {
    const zone = localZone('America/Vancouver', new Date(now).toISOString());
    const local = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone);
    const at = Temporal.PlainDateTime.from(day + 'T' + time).toZonedDateTime(zone, {
      disambiguation: 'reject',
    });
    const lead = at.epochMilliseconds - now;
    if (lead <= 0) return false;
    if (v.emailLead === '48h') return lead >= 48 * 3600_000;
    return v.emailLead !== 'next-day' || local.toPlainDate().toString() < day;
  } catch {
    return false;
  }
}

export function venueHandoff(request: string) {
  const [place, , slot] = request.split(' · ');
  const v = resolveRestaurant(place);
  if (!v) return;
  const [day, time] = (slot ?? '').split(' at ');
  const needCall = !v.email || (!!v.emailLead && !emailAllowed(place, day, time));
  const number = v.phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3');
  return {
    url: v.url,
    text:
      v.name +
      ' is at ' +
      v.address +
      '. ' +
      (needCall
        ? 'Call ' + number + ' for this request.'
        : 'You can ask for a table at ' + number + ' or use their reservation details below.') +
      ' Nothing’s booked yet.\n' +
      v.url,
  };
}

// Only choose when the diner explicitly delegates the choice. Keep extra
// needs in the request and never turn a dietary cue into a safety guarantee.
export function chooseTable(text: string) {
  const m =
    /^(?:(?:can|could|would) you )?(?:please )?(?:pick|choose|find) (?:me |us )?(?:a |an )?(korean|indian|vegetarian) (?:place|restaurant|spot) in (vancouver|downtown vancouver|robson|east vancouver),? (?:and|then) (?:book|reserve)(?: me| us)? (?:a )?table (.{1,120})$/i.exec(
      text.trim(),
    );
  if (
    !m ||
    /(?:\b(?:allerg\w*|instead|except|not|other|under|cheap|budget|vegan|free|or|only|near|pay|card|fee|different|book|email|call|no|at (?!\d|noon)|in)\b|[$@<>])/i.test(
      m[3],
    )
  )
    return;
  const cuisine = m[1].toLowerCase();
  const pick =
    cuisine === 'korean'
      ? ['Kosoo Robson', 'They do Korean fried chicken to share.']
      : cuisine === 'indian'
        ? ['Amrut Kitchen & Bar', 'They serve Indian food downtown.']
        : ['Sun Bo Kong', 'It’s a vegetarian restaurant on Kingsway.'];
  const venue = resolveRestaurant(pick[0] + ', ' + m[2]);
  if (!venue || !/^(?:for |on |at |today|tomorrow|next |this )/i.test(m[3])) return;
  return { venue, why: pick[1], request: 'Book a table at ' + venue.name + ' in Vancouver ' + m[3] };
}
