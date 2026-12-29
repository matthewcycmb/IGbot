import { createElement as h, type CSSProperties, type ReactNode } from 'react';
import { z } from 'zod';
import { localZone } from '../zone';
import { bigWayBranches } from './big-way';
import type { SalonVenue } from './salon-types';

// Accept only public listing fields and verified facts, never the receipt, form,
// guest profile or a free-form description. Keep to the bundled font's coverage
// so the renderer never requests remote fonts or emoji.
const label = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[A-Za-zÀ-ÖØ-öø-ÿ0-9][A-Za-zÀ-ÖØ-öø-ÿ0-9 &'’.,()-]*$/)
  .refine(
    (s) =>
      s.replace(/\D/g, '').length < 7 &&
      !/\.[a-z]{2,}\b|\b(token|secret|password|receipt|reference|confirmation)\b/i.test(s),
  );
const party = z.int().min(1).max(99);
const schema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('snappy'),
    storeId: z.int(),
    partySize: party.max(10),
    practice: z.boolean(),
    confirmedAt: z.iso.datetime().optional(),
  }),
  z.strictObject({
    kind: z.literal('booking'),
    venue: label,
    area: label.optional(),
    service: label,
    start: z.iso.datetime({ offset: true }),
    timeZone: z
      .string()
      .min(1)
      .max(64)
      .refine((timeZone) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone });
          return true;
        } catch {
          return false;
        }
      }),
    partySize: party.optional(),
    practice: z.boolean(),
  }),
]);
export type ConfirmationImage = z.infer<typeof schema>;
export type ReceiptRecorder = (data: ConfirmationImage) => void;

// The producer has already verified the provider receipt. Project only the
// public offer, never the provider reference, staff, guest, URLs or slot IDs.
export async function recordVerifiedBooking(
  record: ReceiptRecorder | undefined,
  venue: Pick<SalonVenue, 'name' | 'timeZone'> & { area?: string },
  service: string,
  start: string,
  partySize?: number,
) {
  if (!record) return;
  const result = schema.safeParse({
    kind: 'booking',
    venue: venue.name,
    area: venue.area,
    timeZone: venue.timeZone,
    service,
    start,
    ...(partySize !== undefined && { partySize }),
    practice: false,
  });
  if (!result.success) return;
  try {
    await record(result.data);
  } catch {
    // An optional image must never change the confirmed outcome or encourage retries.
    console.warn('Hugo could not attach a booking confirmation image.');
  }
}

function details(input: ConfirmationImage) {
  if (input.kind === 'booking')
    return {
      venue: input.venue,
      area: input.area ?? '',
      service: input.service,
      instant: input.start,
      zone: input.timeZone,
    };
  const branch = bigWayBranches.find(([, , id]) => id === input.storeId);
  if (!branch) throw Error('Unknown waitlist branch');
  // Big Way's Canadian directory currently covers BC and Ontario.
  const eastern = [2983, 7057, 5157, 1250, 4573, 5871].includes(input.storeId);
  return {
    venue: 'Big Way Hot Pot',
    area: branch[0] + ' · ' + branch[1],
    service: 'Snappy',
    instant: input.confirmedAt,
    zone: eastern ? 'America/Toronto' : 'America/Vancouver',
  };
}

function localTime(instant: string, zone: string) {
  const timeZone = localZone(zone, instant);
  const date = new Date(instant);
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', { timeZone, ...options }).format(date);
  return (
    part({ month: 'short', day: 'numeric', year: 'numeric' }) +
    ' · ' +
    part({ hour: 'numeric', minute: '2-digit' })
  );
}

const box = (style: CSSProperties, ...children: ReactNode[]) =>
  h('div', { style: { display: 'flex', ...style } }, ...children);
const blue = '#265bef';
const ink = '#112852';
const muted = '#4d6081';

function brand() {
  const mark = h(
    'svg',
    { width: 64, height: 64, viewBox: '0 0 64 64', fill: 'white' },
    h('path', { d: 'M9 24 Q9 8 24 12 Q32 8 40 12 Q55 8 55 24 L55 34 Q55 55 32 55 Q9 55 9 34 Z' }),
    h('path', { d: 'M20 13 C4 5 -4 41 6 41 Q15 43 20 13 M44 13 C60 5 68 41 58 41 Q49 43 44 13', fill: ink }),
    h('circle', { cx: 23, cy: 28, r: 3, fill: ink }),
    h('circle', { cx: 41, cy: 28, r: 3, fill: ink }),
    h('path', { d: 'M26 36 Q32 32 38 36 Q38 41 32 43 Q26 41 26 36', fill: ink }),
  );
  return box(
    { alignItems: 'center', gap: 14, fontSize: 47, letterSpacing: -2, fontWeight: 700 },
    mark,
    'Hugo',
  );
}

function fact(title: string, value: string) {
  return box(
    { flexDirection: 'column', gap: 8 },
    box({ fontSize: 27, color: muted, letterSpacing: 2 }, title),
    box({ fontSize: 44, letterSpacing: -1 }, value),
  );
}

/** Only call after the provider's response has been independently verified. */
export function confirmationCard(input: ConfirmationImage) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw Error('Invalid confirmation details');
  const data = parsed.data;
  const { venue, area, service, instant, zone } = details(data);
  const waitlist = data.kind === 'snappy';
  const title = data.practice
    ? waitlist
      ? 'Waitlist preview'
      : 'Booking preview'
    : waitlist
      ? 'On the waitlist'
      : 'Booking confirmed';
  const label = data.practice ? 'PRACTICE ONLY' : 'CONFIRMED';
  const subtitle = waitlist
    ? area
    : service.charAt(0).toUpperCase() + service.slice(1) + (area ? ' · ' + area : '');
  const note = data.practice
    ? waitlist
      ? 'Test only. You haven’t joined the waitlist.'
      : 'Test only. No booking was made.'
    : waitlist
      ? 'Snappy waitlist only. Watch for a text.'
      : 'Times shown are local to the venue.';
  return box(
    { width: '100%', height: '100%', flexDirection: 'column', backgroundColor: '#ffffff', color: ink },
    box(
      { backgroundColor: blue, color: 'white', flexDirection: 'column', padding: '45px 64px 48px', gap: 32 },
      box(
        { alignItems: 'center', justifyContent: 'space-between' },
        brand(),
        box(
          {
            backgroundColor: data.practice ? '#ffdb88' : '#d4fae7',
            color: ink,
            borderRadius: 40,
            padding: '12px 26px',
            fontSize: 27,
            letterSpacing: 2,
            fontWeight: 700,
          },
          label,
        ),
      ),
      box({ fontSize: 88, letterSpacing: -4, fontWeight: 700 }, title),
    ),
    box(
      { padding: '0 64px', flexDirection: 'column', flexGrow: 1 },
      box(
        { flexDirection: 'column', height: 234, justifyContent: 'center', gap: 10 },
        box(
          {
            fontSize: venue.length > 48 ? 34 : venue.length > 27 ? 43 : 61,
            letterSpacing: -1.5,
            fontWeight: 700,
            wordBreak: 'break-word',
          },
          venue,
        ),
        box(
          {
            fontSize: subtitle.length > 75 ? 26 : subtitle.length > 42 ? 32 : 42,
            color: muted,
            wordBreak: 'break-word',
          },
          subtitle,
        ),
      ),
      box(
        {
          borderTop: '2px dashed #bccce5',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexGrow: 1,
        },
        instant &&
          fact(
            waitlist ? (data.practice ? 'SAMPLE TIME' : 'JOINED AT') : 'APPOINTMENT',
            localTime(instant, zone),
          ),
        data.partySize && fact('PARTY SIZE', data.partySize === 1 ? '1 guest' : data.partySize + ' guests'),
      ),
    ),
    box({ backgroundColor: data.practice ? '#fff0c9' : '#eef4ff', fontSize: 36, padding: '32px 64px' }, note),
  );
}

export async function confirmationImage(input: ConfirmationImage): Promise<Buffer> {
  const image = confirmationCard(input);
  const { ImageResponse } = await import('next/og');
  return Buffer.from(await new ImageResponse(image, { width: 1080, height: 820 }).arrayBuffer());
}

export function receiptDescription(input: ConfirmationImage) {
  const { venue, area, service, instant, zone } = details(schema.parse(input));
  const waitlist = input.kind === 'snappy';
  const what = waitlist ? 'waitlist' : 'booking';
  const status = input.practice
    ? 'Test only. No one joined the waitlist or made a booking.'
    : waitlist
      ? 'You’re on the waitlist. Watch for a text from the restaurant. A table isn’t reserved.'
      : 'Your booking is confirmed.';
  return {
    subject: venue + ' ' + what + (input.practice ? ' preview' : ' confirmation'),
    text: [
      status,
      '',
      venue,
      area,
      !waitlist && service,
      instant && localTime(instant, zone) + ' (' + zone + ')',
      input.partySize && 'Party of ' + input.partySize,
      '\nHugo · @hugothedog.co',
      !input.practice && 'To turn off receipt emails, DM Hugo “set up” and open your email settings.',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}
