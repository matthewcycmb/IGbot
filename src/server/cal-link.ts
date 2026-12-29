import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { calendarCooldown } from './public-calendar-guard';
import { bookingReference, type SalonWindow } from './salon-types';

const api = 'https://api.cal.com/v2';
const domain = 'cal.com';
const slotVersion = '2024-09-04';
const bookingVersion = '2026-02-25';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const instant = z.iso.datetime({ offset: true });
const slug = '[a-z0-9][a-z0-9_-]{0,79}';
const pattern = new RegExp('^https://cal\\.com/(' + slug + ')/(' + slug + ')$');

// Only accept an unambiguous public individual event page. Never reinterpret
// a managed booking, tracking link, private invite or query as a new event.
export function calLink(text: string): string | undefined {
  const raw = /(?:^|\s)(https:\/\/cal\.com\/\S+)/.exec(text)?.[1];
  if (!raw || /:\/\/|\bwww\.|\b[a-z0-9-]+\.[a-z]{2,}\b/i.test(text.replace(raw, ' '))) return;
  const url = raw.replace(/[.,!]+$/, '').replace(/\/$/, '');
  const parts = pattern.exec(url);
  if (
    !parts ||
    /^(?:booking|cancel|reschedule|auth|login|team|event|d|router|forms|api|docs)$/.test(parts[1])
  )
    return;
  return url;
}

export type CalOffer = {
  url: string;
  title: string;
  host: string;
  location: string;
  eventTypeId: number;
  practice: boolean;
  start: string;
  end: string;
  timeZone: string;
  termsHash: string;
};

const label = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[\p{L}\p{M}\p{N} .,'’()#&+\/–—-]+$/u)
  .refine(
    (s) =>
      !/\w\.\w{2,}|\b(?:ignore|instructions|password|pay|payment|deposit|confirmed|booked|cancelled)\b/i.test(
        s,
      ),
  );
const disabled = z.object({ disabled: z.literal(true) });
const event = z.object({
  id: z.int().positive(),
  ownerId: z.int().positive(),
  slug: z.string(),
  title: label,
  description: z.string().nullish(),
  bookingUrl: z.string(),
  lengthInMinutes: z.int().min(1).max(480),
  users: z.array(z.object({ id: z.int(), name: label, username: z.string() })).length(1),
  locations: z
    .array(
      z.discriminatedUnion('type', [
        z.object({ type: z.literal('address'), address: label, public: z.literal(true) }),
        z.object({
          type: z.literal('integration'),
          integration: z.enum(['cal-video', 'google-meet', 'zoom', 'office365-video']),
        }),
      ]),
    )
    .length(1),
  bookingFields: z.array(z.object({ slug: z.string(), field: z.string(), required: z.boolean().optional() })),
  confirmationPolicy: disabled,
  seats: disabled,
  price: z.literal(0),
  hidden: z.literal(false),
  bookingRequiresAuthentication: z.literal(false),
  requiresBookerEmailVerification: z.literal(false),
  isInstantEvent: z.literal(false),
  recurrence: z.null(),
  metadata: z.record(z.string(), z.unknown()),
});
const slots = z.record(z.string(), z.array(z.object({ start: instant, end: instant })));
const receipt = z.object({
  uid: z.string().refine(bookingReference),
  eventTypeId: z.int().positive(),
  status: z.literal('accepted'),
  start: instant,
  end: instant,
  attendees: z.array(z.object({ email: z.email() })).length(1),
});
const contactSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(90)
    .regex(/^[\p{L}\p{M} .'’-]+$/u),
  email: z.email().max(254),
});

async function request(url: string, version?: string, body?: object) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(version && { 'cal-api-version': version }),
      ...(body && { 'content-type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
    cache: 'no-store',
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(body ? 10000 : 5000),
  });
  const type = version ? /^application\/json\b/i : /^text\/markdown\b/i;
  if (!response.ok || !response.body || !type.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 429)
      await calendarCooldown.limit(domain, response.headers.get('retry-after') ?? undefined);
    throw Error('Calendar response unavailable');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let limit = 256 * 1024;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((limit -= value.byteLength) < 0) {
      await reader.cancel();
      throw Error();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function data(path: string, version: string, body?: object): Promise<unknown> {
  const result = JSON.parse(await request(api + path, version, body));
  if (result?.status !== 'success') throw Error();
  return result.data;
}

// Treat Markdown as untrusted data. Require the exact first-party agent
// protocol and cross-check the separately published public event record.
// No URL or body supplied by the page will ever be executed.
function advertised(md: string, e: z.infer<typeof event>) {
  const lines = md.split(/\r?\n/);
  const one = (key: string) => {
    const matches = lines.filter((line) => line.startsWith(key));
    return matches.length === 1 ? matches[0].slice(key.length) : undefined;
  };
  const required = one('- Required fields: ')?.match(/`[^`]+`/g);
  return (
    one('- Booking page: ') === e.bookingUrl &&
    one('- Event type id: ') === String(e.id) &&
    one('- Confirmation: ') === 'Bookings are confirmed instantly.' &&
    one('- Duration: ') === e.lengthInMinutes + ' min' &&
    one('- Host: ') === e.users[0].name &&
    required?.join(',') === '`name`,`email`' &&
    one('GET ') ===
      api + '/slots?eventTypeId=' + e.id + '&start=YYYY-MM-DD&end=YYYY-MM-DD&timeZone=<IANA time zone>' &&
    one('POST ') === api + '/bookings' &&
    lines[lines.indexOf('POST ' + api + '/bookings') + 1] === 'cal-api-version: ' + bookingVersion &&
    lines.includes('cal-api-version: ' + slotVersion) &&
    lines.includes('  "eventTypeId": ' + e.id + ',')
  );
}

export async function discoverCal(
  url: string,
  window: SalonWindow,
  timeZone: string,
): Promise<CalOffer | undefined> {
  try {
    if (calLink(url) !== url) return;
    const [, username, eventSlug] = pattern.exec(url)!;
    const from = Math.max(Date.now(), Date.parse(instant.parse(window.from)));
    const until = Date.parse(instant.parse(window.until));
    if (!(until > from && until - from <= 31 * 86400000)) return;
    new Intl.DateTimeFormat('en', { timeZone });
    if (await calendarCooldown.blocked(domain)) return;
    const [md, events] = await Promise.all([
      request(url + '.md'),
      data('/event-types?' + new URLSearchParams({ username, eventSlug }), '2026-06-12'),
    ]);
    const [e] = z.array(event).length(1).parse(events);
    const owner = e.users[0];
    if (
      owner.username !== username ||
      e.ownerId !== owner.id ||
      e.slug !== eventSlug ||
      e.bookingUrl !== url ||
      !advertised(md, e) ||
      e.bookingFields.some(
        (f) => f.required && (!['name', 'email'].includes(f.slug) || f.field !== f.slug),
      ) ||
      /\b(?:deposit|fee|payment|charge|no[- ]?show|penalty|non[- ]?refundable|terms|price|cost|usd|eur|cad)\b|[$€£¥]/i.test(
        e.description ?? '',
      ) ||
      Object.keys(e.metadata).some((k) => /app|price|payment|duration|addon/i.test(k)) ||
      calendarCooldown.paused(domain)
    )
      return;
    const duration = e.lengthInMinutes * 60000;
    // Cal bounds whole appointments. Hugo's until is exclusive for the
    // *start*, including a one-minute request for an exact time.
    const query = new URLSearchParams({
      eventTypeId: String(e.id),
      start: new Date(from).toISOString(),
      end: new Date(until + duration).toISOString(),
      timeZone,
      format: 'range',
    });
    const available = slots.parse(await data('/slots?' + query, slotVersion));
    const slot = Object.values(available)
      .flat()
      .map((x) => ({ start: Date.parse(x.start), end: Date.parse(x.end) }))
      .filter(
        (x) => x.start >= from && x.start > Date.now() && x.start < until && x.end - x.start === duration,
      )
      .sort((a, b) => a.start - b.start)[0];
    if (!slot) return;
    const location = e.locations[0];
    return {
      url,
      title: e.title,
      host: owner.name,
      location: location.type === 'address' ? location.address : location.integration,
      eventTypeId: e.id,
      practice:
        /\b(?:sample|test|demo|practice|sandbox|mock|no real (?:booking|appointment|reservation))\b/i.test(
          [e.title, e.description, e.slug].join(' '),
        ),
      start: new Date(slot.start).toISOString(),
      end: new Date(slot.end).toISOString(),
      timeZone,
      termsHash: hash(JSON.stringify([md, e])),
    };
  } catch {
    return;
  }
}

export async function submitCal(
  offer: CalOffer,
  contact: { name: string; email: string },
  before: () => Promise<boolean>,
): Promise<{ status: 'confirmed'; reference: string } | { status: 'stopped' | 'uncertain' }> {
  let sent = false;
  try {
    if (offer.practice !== false) return { status: 'stopped' };
    const person = contactSchema.parse(contact);
    const fresh = await discoverCal(offer.url, { from: offer.start, until: offer.end }, offer.timeZone);
    if (
      !fresh ||
      fresh.practice ||
      !isDeepStrictEqual(offer, fresh) ||
      calendarCooldown.paused(domain) ||
      !(await before()) ||
      Date.parse(fresh.start) <= Date.now()
    )
      return { status: 'stopped' };
    const attendee = { ...person, timeZone: fresh.timeZone };
    sent = true;
    const created = receipt.parse(
      await data('/bookings', bookingVersion, {
        eventTypeId: fresh.eventTypeId,
        start: fresh.start,
        attendee,
      }),
    );
    const matches = (r: z.infer<typeof receipt>) =>
      r.eventTypeId === fresh.eventTypeId &&
      Date.parse(r.start) === Date.parse(fresh.start) &&
      Date.parse(r.end) === Date.parse(fresh.end) &&
      r.attendees[0].email.toLowerCase() === person.email.toLowerCase();
    if (!matches(created)) return { status: 'uncertain' };
    const verified = receipt.parse(await data('/bookings/' + created.uid, bookingVersion));
    if (!matches(verified) || verified.uid !== created.uid) return { status: 'uncertain' };
    // A booking UID can expose private data. Return a non-redeemable internal reference.
    return { status: 'confirmed', reference: 'CAL-' + hash(verified.uid).slice(0, 16) };
  } catch {
    return { status: sent ? 'uncertain' : 'stopped' };
  }
}
