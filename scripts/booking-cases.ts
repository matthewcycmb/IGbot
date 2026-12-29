// Offline contracts only. These are not merchant inventory or customer data.
// Build the oracle from the intended civil time, fixed UTC offset and the
// requested terms. Never infer the expected result from Hugo's output.
import type { ConciergeVenue } from '../src/server/concierge-browser';

export const services = [
  'restaurant',
  'haircut',
  'yoga',
  'cycling class',
  'tennis court',
  'massage',
  'dog grooming',
  'oil change',
  'tire rotation',
  'phone repair',
  'piano lesson',
  'manicure',
  'facial',
  'photo session',
  'ceramics class',
  'studio rental',
  'swimming lesson',
  'bowling lane',
  'fitness assessment',
  'driving lesson',
  'bike repair',
  'climbing lesson',
  'escape room',
  'museum tour',
  'dance class',
];
const locations = [
  // Frozen business dates include a leap day, the day after New Year’s Eve,
  // spring/fall clock changes and fractional-hour offsets.
  ['Coquitlam', 'America/Vancouver', '2028-01-01', '-07:00', 'CAD'],
  ['Toronto', 'America/Toronto', '2028-02-29', '-05:00', 'CAD'],
  ['Halifax', 'America/Halifax', '2028-03-12', '-03:00', 'CAD'],
  ['Los Angeles', 'America/Los_Angeles', '2028-11-05', '-08:00', 'USD'],
  ['St Johns', 'America/St_Johns', '2028-07-01', '-02:30', 'CAD'],
  ['Phoenix', 'America/Phoenix', '2028-12-31', '-07:00', 'USD'],
  ['Winnipeg', 'America/Winnipeg', '2028-04-30', '-05:00', 'CAD'],
  ['New York', 'America/New_York', '2028-06-01', '-04:00', 'USD'],
] as const;

const layouts = [
  // slot, field, name, phone, value shape, date control, party control
  ['select', 'time', 'name', 'tel', 'clock', 'date', 'hidden'],
  ['select', 'slot_id', 'guest_name', 'mobile', 'opaque', 'hidden', 'number'],
  ['select', 'appointment_time', 'full_name', 'phone', 'instant', 'hidden', 'select'],
  ['select', 'slot', 'customerName', 'phoneNumber', 'seconds', 'date', 'number'],
  ['select', 'appointment-slot', 'client_name', 'customerTel', 'opaque', 'date', 'select'],
  ['radio', 'time_id', 'fullName', 'guestPhone', 'clock', 'hidden', 'select'],
  ['radio', 'slot_id', 'name', 'phone_number', 'instant', 'date', 'hidden'],
  ['radio', 'appointmentTime', 'customer_name', 'mobile', 'opaque', 'date', 'number'],
  ['radio', 'appointment_slot_id', 'guestName', 'clientTel', 'seconds', 'hidden', 'number'],
  ['radio', 'time', 'clientName', 'tel', 'opaque', 'hidden', 'hidden'],
] as const;
const alternatives = [
  'unchanged',
  'reordered',
  'competitor sold out',
  'new opening',
  'competitor repriced',
  'selected slot withdrawn',
  'price changed',
  'checkout conditions changed',
  'conflicting receipt',
  'unverified receipt',
] as const;

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (n: number) => pad(Math.floor(n / 60)) + ':' + pad(n % 60);
const ampm = (n: number) => (Math.floor(n / 60) % 12 || 12) + ':' + pad(n % 60) + (n >= 720 ? 'pm' : 'am');
const price = (n: number) => '$' + (n / 100).toFixed(2);

export const total = services.length * locations.length * layouts.length * 5 * alternatives.length;
export function scenario(i: number) {
  if (!Number.isInteger(i) || i < 0 || i >= total) throw Error('invalid booking case');
  const variant = i % 10;
  const offset = Math.floor(i / 10) % 5;
  const layout = Math.floor(i / 50) % 10;
  const geo = Math.floor(i / 500) % 8;
  const index = Math.floor(i / 4000);
  const service = services[index];
  const [area, timeZone, date, zone, currency] = locations[geo];
  const [kind, field, fullName, phone, format, dateType, partyType] = layouts[layout];
  const party = index === 0 ? [1, 2, 4, 7, 12][offset] : undefined;
  const staff = index > 0 && ![4, 15, 17, 22, 23].includes(index) && geo % 2 === 0 ? 'Lee' : undefined;
  const venue: ConciergeVenue = {
    id: 'sample',
    name: 'Sample ' + area,
    area,
    service,
    ...(staff ? { staff } : {}),
    url: 'https://book.example.com/appointments',
    ...(layout % 2 ? { submitUrl: 'https://book.example.com/confirm' } : {}),
    timeZone,
    currency,
    durationMinutes: [15, 30, 45, 60, 90, 120, 150, 180][index % 8],
  };
  const endpoint = venue.submitUrl ?? venue.url;
  const minute = 480 + 15 * (layout * 5 + offset);
  const start = new Date(date + 'T' + clock(minute) + ':00' + zone).toISOString();
  const now = new Date(Date.parse(date + 'T12:00:00' + zone) - 86400000).toISOString();
  const requested = party ? 'a table for ' + party : service;
  const dm =
    ['hugo book ', 'please reserve ', 'can you book ', 'hey hugo, schedule ', 'hugo get me '][offset] +
    requested +
    ' at ' +
    venue.name +
    ' tomorrow at ' +
    ampm(minute);
  const cents = party ? 0 : [2500, 1099, 3500, 20000, 7750][offset];
  const cost = (n: number) => (layout % 2 ? currency + ' ' + price(n) : price(n) + ' ' + currency);
  const slotValue = (at: number) =>
    format === 'opaque'
      ? 'ref-' + clock(at).replace(':', '')
      : format === 'instant'
        ? new Date(date + 'T' + clock(at) + ':00' + zone).toISOString()
        : clock(at) + (format === 'seconds' ? ':00' : '');
  const selected = slotValue(minute);
  const amount = cost(cents);
  const shopper = ['Test Guest', 'Alex Example', 'Casey Vale', 'Zoë Lee', 'Sam O’Neil'][offset];
  const contact = { name: shopper, phone: '+16045550123' };
  const serviceLabel = party ? 'Table for ' + party + ' guests' : service + (staff ? ' with ' + staff : '');
  const title =
    venue.name +
    ', ' +
    area +
    ' · ' +
    serviceLabel +
    ' · ' +
    date +
    ' · ' +
    venue.durationMinutes +
    ' minutes';
  const slots = (at: number, n: number, disabled = false) => {
    const value = slotValue(at);
    const time = layout % 3 ? ampm(at) : clock(at);
    const opt = disabled ? ' disabled' : '';
    if (kind === 'select')
      return '<option value="' + value + '"' + opt + '>' + time + ' · ' + cost(n) + '</option>';
    const label =
      '<time datetime="' + date + 'T' + clock(at) + ':00' + zone + '">' + time + '</time> · ' + cost(n);
    const control =
      '<input id="s' + at + '" name="' + field + '" type="radio" value="' + value + '"' + opt + '>';
    return layout % 2
      ? '<label>' + control + label + '</label>'
      : '<label for="s' + at + '">' + label + '</label>' + control;
  };
  const customer =
    '<label>Name<input required name="' +
    fullName +
    '"></label><label>Phone<input required type="tel" name="' +
    phone +
    '"></label>';
  const group = party
    ? partyType === 'select'
      ? '<select name="guests"><option selected>' + party + '</option></select>'
      : '<input name="guests" type="' + partyType + '" value="' + party + '">'
    : '';
  const dateField = '<input name="date" type="' + dateType + '" value="' + date + '">';
  const fixed =
    '<input type="hidden" name="service" value="' +
    service +
    '">' +
    (staff ? '<input type="hidden" name="stylist" value="' + staff + '">' : '');
  const submit =
    layout % 2
      ? '<input type="submit" value="Reserve now">'
      : '<button type="submit"><span>Confirm booking</span></button>';
  const change = [
    '<p>A deposit is required.</p>',
    '<p>Cancellation fee applies</p>',
    '<input type="checkbox" name="marketing">',
    '<input type="hidden" name="coupon" value="yes">',
    '<input type="password" name="password">',
    '<button>Pay now</button>',
    '<p>Payment due now</p>',
    '<input type="hidden" name="cart" value="pickup">',
    '<p>Credit card required</p>',
    '<p>Minimum charge applies</p>',
  ][layout];
  function page(v: number) {
    const target = slots(minute, cents + (v === 6 ? 1 : 0), v === 5);
    const other = slots(minute + 30, cents + (v === 4 ? 700 : 0), v === 2);
    const options = (v === 3 ? slots(minute - 15, cents) : '') + (v === 1 ? target + other : other + target);
    const picker =
      kind === 'select'
        ? '<select required name="' +
          field +
          '"><option value="" disabled>Select a time</option>' +
          options +
          '</select>'
        : options;
    return (
      '<main><h1>' +
      title +
      '</h1><p>Pay at the venue. No deposit. No fees.</p><form action="' +
      endpoint +
      '" method="post">' +
      dateField +
      fixed +
      group +
      (layout % 2 ? customer + picker : picker + customer) +
      (v === 7 ? change : '') +
      submit +
      '</form></main>'
    );
  }
  const code = 'TEST-42';
  const proof = 'Booking confirmed';
  const receipt =
    '<h2>' +
    proof +
    '</h2><p>' +
    title +
    ' at ' +
    ampm(minute) +
    ' · ' +
    amount +
    '</p><p>Confirmation #' +
    code +
    '</p>';
  const mismatch = [
    receipt.replace(date, '2029-04-11'),
    receipt.replace(ampm(minute), ampm(minute + 30)),
    receipt.replace(amount, cost(cents + 1)),
    receipt.replace(currency, currency === 'CAD' ? 'USD' : 'CAD'),
    receipt.replace(venue.name, 'Different Place'),
    receipt.replace(venue.durationMinutes + ' minutes', '5 minutes'),
    receipt.replace(serviceLabel, 'Photo rental'),
    receipt + '<p>2029-02-01</p>',
    receipt + '<p>' + ampm(minute + 90) + '</p>',
    receipt + '<p>Party size 99</p>',
  ];
  const ambiguous = [
    receipt.replace(code, ''),
    receipt.replace(proof, 'Request received'),
    receipt + '<p>Confirmation #OTHER</p>',
    receipt.replace(proof, 'Booking not confirmed'),
    receipt + '<p>Pending review</p>',
    receipt + '<p>Payment required</p>',
    receipt + '<p>Waitlist only</p>',
    receipt.replace('<h2>', '<h2 hidden>'),
    receipt + '<form><input name="confirm"></form>',
    receipt + '<p>Cancelled</p>',
  ];
  const body: Record<string, string> = {
    date,
    service,
    ...(staff ? { stylist: staff } : {}),
    ...(party ? { guests: String(party) } : {}),
    [fullName]: contact.name,
    [phone]: contact.phone,
    [field]: selected,
  };
  return {
    i,
    caseType: alternatives[variant],
    expected: variant < 5 ? 'confirmed' : variant < 8 ? 'stopped' : 'uncertain',
    dm,
    venue,
    party,
    now,
    date,
    start,
    cents,
    first: page(0),
    second: page(variant),
    endpoint,
    body,
    contact,
    receipt: variant === 8 ? mismatch[layout] : variant === 9 ? ambiguous[layout] : receipt,
    code,
  };
}
export type Case = ReturnType<typeof scenario>;
