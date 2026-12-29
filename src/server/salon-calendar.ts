import { createHash } from 'node:crypto';
import { z } from 'zod';
import { controlDb } from './db';
import { readPreferences } from './personal-setup';
import { appointmentInstant } from './appointment-plan';
import type { ConciergeCall } from './concierge-vapi';
import type { SalonSlot, SalonVenue, SalonWindow } from './salon-types';

const api = 'https://backend.composio.dev/api/v3';
const google = 'https://www.googleapis.com/calendar/v3';
const events = google + '/calendars/primary/events';
const connections = z.object({
  items: z
    .array(
      z.object({
        id: z.string().regex(/^ca_[\w-]{1,128}$/),
        user_id: z.string(),
        toolkit: z.object({ slug: z.literal('googlecalendar') }),
        auth_config: z.object({
          id: z.string(),
          auth_scheme: z.literal('OAUTH2'),
          is_disabled: z.literal(false),
        }),
        status: z.literal('ACTIVE'),
        is_disabled: z.literal(false),
        experimental: z.object({ account_type: z.literal('PRIVATE').optional() }).optional(),
      }),
    )
    .length(1),
  next_cursor: z.literal('').nullish(),
  total_items: z.literal(1).optional(),
});
const instant = z.iso.datetime({ offset: true });
const busyReceipt = z.object({
  kind: z.literal('calendar#freeBusy'),
  timeMin: instant,
  timeMax: instant,
  calendars: z.object({
    primary: z.object({
      errors: z.array(z.never()).optional(),
      busy: z.array(z.object({ start: instant, end: instant })),
    }),
  }),
});
const eventTime = z.object({ dateTime: instant });
const eventReceipt = z.object({
  kind: z.literal('calendar#event'),
  status: z.literal('confirmed'),
  visibility: z.literal('private'),
  id: z.string(),
  summary: z.string(),
  start: eventTime,
  end: eventTime,
  attendees: z.array(z.never()).optional(),
  recurrence: z.array(z.never()).optional(),
  transparency: z.enum(['transparent', 'opaque']).optional(),
});
const proxyReceipt = z.object({
  status: z.number().int(),
  data: z.unknown(),
  successful: z.literal(true).optional(),
  error: z.null().optional(),
});

function digest(...values: string[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

// Only accept the worker's authenticated mac('reservation-actor', senderId).
// Give Composio its own identifier so it cannot correlate ledger keys.
export function salonCalendarOwner(actorKey: string) {
  if (!/^[\w-]{43}$/.test(actorKey)) throw Error('Invalid calendar actor');
  return 'hugo-salon-' + digest('calendar-owner-v1', actorKey);
}

async function calendar(actorKey: string) {
  const key = process.env.HUGO_SALON_COMPOSIO_API_KEY;
  const auth = process.env.HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID;
  if (!key || !/^[!-~]{1,512}$/.test(key) || !auth || !/^ac_[\w-]{1,128}$/.test(auth)) return;
  const selfServe = process.env.HUGO_PERSONAL_SETUP === '1';
  const binding = selfServe ? (await readPreferences(controlDb(), actorKey))?.connection : undefined;
  if (selfServe && !binding) return;
  const user = salonCalendarOwner(binding?.ownerKey ?? actorKey);
  const signal = AbortSignal.timeout(6000);
  const headers = { 'x-api-key': key, 'content-type': 'application/json' };
  async function request(path: string, body?: object) {
    const result = await fetch(api + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      redirect: 'error',
      signal,
    });
    if (result.status === 409 && body) return { status: 409 };
    if (!result.ok || !/^application\/json\b/i.test(result.headers.get('content-type') ?? '')) throw Error();
    return result.json();
  }

  // Resolve at use time. Neither a default account nor a shared connection may be used.
  const query = new URLSearchParams({
    user_ids: user,
    auth_config_ids: auth,
    toolkit_slugs: 'googlecalendar',
    account_type: 'PRIVATE',
    statuses: 'ACTIVE',
    limit: '2',
  });
  const [account] = connections.parse(await request('/connected_accounts?' + query)).items;
  if ((binding && binding.id !== account.id) || account.user_id !== user || account.auth_config.id !== auth)
    return;
  return async (endpoint: string, body?: object) => {
    if (
      process.env.HUGO_SALON_COMPOSIO_API_KEY !== key ||
      process.env.HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID !== auth
    )
      throw Error();
    const result = await request('/tools/execute/proxy', {
      user_id: user,
      connected_account_id: account.id,
      endpoint,
      method: body ? 'POST' : 'GET',
      body,
    });
    if (result.status === 409) return { status: 409, data: undefined };
    return proxyReceipt.parse(result);
  };
}

// Only on an explicit private request. A missing or partial answer is never an empty calendar.
export async function salonBusy(actorKey: string, window: SalonWindow): Promise<SalonWindow[] | undefined> {
  try {
    const from = Date.parse(instant.parse(window.from)),
      until = Date.parse(instant.parse(window.until));
    if (!(from < until)) return;
    const execute = await calendar(actorKey);
    if (!execute) return;
    const { status, data } = await execute(google + '/freeBusy', {
      timeMin: new Date(from).toISOString(),
      timeMax: new Date(until).toISOString(),
      items: [{ id: 'primary' }],
    });
    if (status !== 200) return;
    const result = busyReceipt.parse(data);
    if (Date.parse(result.timeMin) !== from || Date.parse(result.timeMax) !== until) return;
    return result.calendars.primary.busy.map(({ start, end }) => {
      if (!(Date.parse(start) < Date.parse(end))) throw Error();
      return { from: new Date(start).toISOString(), until: new Date(end).toISOString() };
    });
  } catch {
    return;
  }
}

// Invoke only for a verified reservation when this requester also asked for a calendar entry.
export async function addSalonEvent(
  actorKey: string,
  venue: SalonVenue,
  slot: SalonSlot,
  bookingId: string,
  current?: () => Promise<boolean>,
): Promise<boolean> {
  const service = 'service' in venue && typeof venue.service === 'string' ? venue.service : 'haircut';
  if (!service) return false;
  return writeEvent(
    actorKey,
    service[0].toUpperCase() + service.slice(1) + ' at ' + venue.name,
    venue.timeZone,
    slot.start,
    venue.durationMinutes,
    bookingId,
    current,
  );
}

// The host verifies a start time, never a duration. Mark only that minute,
// leave the user free, and keep guest contact information out of the event.
export async function addPhoneEvent(
  actorKey: string,
  request: Pick<ConciergeCall, 'place' | 'service' | 'date' | 'time' | 'party'>,
  bookingId: string,
  current: () => Promise<boolean>,
) {
  const zone = 'America/Vancouver';
  const when = appointmentInstant(request.date, request.time, zone);
  if (!when || !bookingId) return false;
  const subject =
    request.service === 'haircut'
      ? 'Haircut'
      : request.service === 'repair'
        ? 'Repair'
        : 'Table for ' + request.party;
  return writeEvent(
    actorKey,
    subject + ' at ' + request.place + ' (start time only)',
    zone,
    when,
    1,
    'call:' + bookingId,
    current,
    true,
  );
}

async function writeEvent(
  actorKey: string,
  title: string,
  timeZone: string,
  when: string,
  duration: number,
  bookingId: string,
  current?: () => Promise<boolean>,
  marker = false,
): Promise<boolean> {
  try {
    const start = Date.parse(instant.parse(when));
    const minutes = z.number().int().min(1).max(1440).parse(duration);
    const end = start + 60000 * minutes;
    const summary = z
      .string()
      .trim()
      .min(1)
      .max(240)
      .regex(/^[^\p{Cc}]+$/u)
      .parse(title);
    const id = digest('salon-event-v1', actorKey, z.string().trim().min(1).max(512).parse(bookingId));
    new Intl.DateTimeFormat('en', { timeZone });
    const time = (at: number) => ({ dateTime: new Date(at).toISOString(), timeZone });
    const execute = await calendar(actorKey);
    if (!execute || (current && !(await current())) || start <= Date.now()) return false;
    let result = await execute(events, {
      id,
      summary,
      visibility: 'private',
      ...(marker && { transparency: 'transparent' }),
      start: time(start),
      end: time(end),
    });
    // A replay can report a duplicate. Verify the existing event without another write.
    if (result.status === 409) result = await execute(events + '/' + id);
    if (result.status !== 200 && result.status !== 201) return false;
    const saved = eventReceipt.parse(result.data);
    return (
      saved.id === id &&
      saved.summary === summary &&
      (!marker || saved.transparency === 'transparent') &&
      Date.parse(saved.start.dateTime) === start &&
      Date.parse(saved.end.dateTime) === end
    );
  } catch {
    return false;
  }
}
