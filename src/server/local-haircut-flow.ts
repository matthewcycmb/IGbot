import { localZone } from '../zone';
import { localHaircuts, type LocalBookingPlace } from './local-booking-places';
import { localAvailability, type LocalOpening } from './local-availability';
import { reserveBrowserJobs } from './computer-use';
import {
  calendarCooldown,
  calendarProvider,
  PublicCalendarReads,
  setmoreProvider,
} from './public-calendar-guard';
import type { SalonWindow } from './salon-types';
import type { Thread } from './db';
import type { SalonAnswer } from './salon-flow';

const discovery = new PublicCalendarReads<LocalOpening>();

// A public listing can offer a link. It cannot create an executable draft,
// spend a stored profile, initiate a call or write a calendar event.
export function nearbyShops(thread: Thread, barber?: string, area?: string) {
  if (
    thread.is_group ||
    !thread.id.startsWith('meta:') ||
    process.env.HUGO_WEB_ENABLED !== '1' ||
    process.env.HUGO_CONCIERGE !== '1' ||
    process.env.HUGO_LOCAL_HAIRCUTS !== '1'
  )
    return [];
  return localHaircuts(barber ?? 'haircut', area);
}

function currentOpening(p: LocalBookingPlace, o: LocalOpening, window: SalonWindow, now: number) {
  const at = Date.parse(o.start);
  const age = now - Date.parse(o.observedAt);
  const url = URL.parse(o.bookingUrl);
  return (
    at >= Date.parse(window.from) &&
    at < Date.parse(window.until) &&
    at > now &&
    age >= 0 &&
    age < 60000 &&
    o.service === p.service &&
    Number.isSafeInteger(o.priceCents) &&
    o.priceCents >= 100 &&
    o.priceCents <= 100000 &&
    (p.priceCents === undefined || p.priceCents === o.priceCents) &&
    (!o.staff || /^[\p{L}][\p{L}\p{M} .’'-]{0,43}$/u.test(o.staff)) &&
    (o.bookingUrl === p.bookingUrl ||
      (url &&
        url.origin === new URL(p.bookingUrl).origin &&
        /^https:\/\/[a-z0-9-]+\.setmore\.com\/book\?step=time-slot&products=[\w-]{5,90}&type=service&staff=[\w-]{5,90}(?:&staffSelected=true)?$/.test(
          o.bookingUrl,
        )))
  );
}

export async function nearbyOpening(
  thread: Thread,
  actor: string,
  places: LocalBookingPlace[],
  window: SalonWindow,
  read = localAvailability,
  reserve = reserveBrowserJobs,
): Promise<SalonAnswer> {
  const first = places[0];
  const direct: SalonAnswer = {
    text:
      first.name +
      ' is at ' +
      first.address +
      '. I couldn’t verify a time. Check openings here. Nothing booked.\n' +
      first.bookingUrl,
    browserPage: first.website,
  };
  if (process.env.HUGO_LOCAL_AVAILABILITY !== '1') return direct;
  // A shared checkout provider without an authorized reader is link-only.
  const candidates = places
    .filter(
      (p) =>
        new URL(p.website).origin === new URL(p.bookingUrl).origin ||
        new URL(p.bookingUrl).hostname.endsWith('.setmore.com') ||
        (process.env.HUGO_SALON_SQUARE_ENV === 'production' &&
          new URL(p.bookingUrl).hostname.endsWith('squareup.com')),
    )
    .slice(0, 2);
  if (!candidates.length) return direct;
  const providers = new Set(candidates.map((p) => calendarProvider(p.bookingUrl)));
  const holds = new Map(
    await Promise.all(
      Array.from(
        providers,
        async (provider) => [provider, await calendarCooldown.blocked(provider)] as const,
      ),
    ),
  );
  const ready = candidates.filter((p) => !holds.get(calendarProvider(p.bookingUrl)));
  if (!ready.length) return direct;
  const stop = AbortSignal.timeout(16000);
  const jobs = discovery.batch(
    ready.map((place) => {
      const isPublic =
        calendarProvider(place.bookingUrl) === setmoreProvider ||
        new URL(place.website).origin === new URL(place.bookingUrl).origin;
      return {
        key: isPublic
          ? JSON.stringify([place.id, place.bookingUrl, place.service, window.from, window.until])
          : undefined,
        read: () => read(place, window, stop),
      };
    }),
    (count) => reserve(thread, actor, count),
  );
  const choices = await Promise.all(
    ready.map(async (place, index) => {
      const rows = await jobs[index].catch(() => []);
      return rows.map((opening) => ({ place, opening }));
    }),
  );
  const now = Date.now();
  const best = choices
    .flat()
    .filter(({ place, opening }) => currentOpening(place, opening, window, now))
    .sort(
      (a, b) =>
        Date.parse(a.opening.start) - Date.parse(b.opening.start) ||
        a.opening.priceCents - b.opening.priceCents,
    )[0];
  if (!best) return direct;
  const { place, opening: o } = best;
  const timeZone = localZone('America/Vancouver', o.start);
  const when = new Date(o.start);
  const day = when.toLocaleDateString('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const clock = when
    .toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' })
    .replace(':00', '')
    .replace(/\s/g, '')
    .toLowerCase();
  const price = (o.priceCents / 100).toFixed(2).replace(/\.00$/, '');
  return {
    text:
      'Found a spot for ' +
      place.service.replace(/\.$/, '').replace(/\( +/g, '(').replace(/ +\)/g, ')').toLowerCase() +
      ' at ' +
      place.name +
      ' in ' +
      place.area +
      ' on ' +
      day +
      ' at ' +
      clock +
      (o.staff ? ' with ' + o.staff : '') +
      ' for $' +
      price +
      ' CAD. Finish here to book it. Nothing reserved yet.\n' +
      o.bookingUrl,
    browserPage: place.website,
  };
}
