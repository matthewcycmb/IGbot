import { isDeepStrictEqual } from 'node:util';
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import type { Page, Request } from 'playwright';
import { localZone } from '../zone';
import { bookingPageURL } from './booking-page';
import type { LocalBookingPlace } from './local-booking-places';
import { documentHtml } from './public-document';
import { calendarCooldown, calendarProvider, watchCalendar, setmoreProvider } from './public-calendar-guard';
import { findSquareSlots, squareSalonReady } from './salon-square';
import { salonVenues } from './salon-venues';
import { getSlots } from './salon-setmore';
import type { SalonWindow } from './salon-types';
import { tableBrowser } from './table-browser';

export type LocalOpening = {
  start: string;
  priceCents: number;
  staff?: string;
  bookingUrl: string;
  service: string;
  observedAt: string;
};

const zone = 'America/Vancouver';
const normalize = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[\u200b\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const plain = (s: string) =>
  normalize(s)
    .toLowerCase()
    .replace(/[^\p{L}\d]/gu, '');
const dayFor = (at: number, timezone: string) =>
  new Date(at).toLocaleDateString('sv-SE', { timeZone: timezone });
const setmore = /^https:\/\/[a-z0-9-]{1,63}\.setmore\.com\/(?:book)?$/;
const key = /^[\w-]{5,90}$/;
function period(w: SalonWindow) {
  const from = Date.parse(w.from),
    until = Date.parse(w.until),
    timeZone = localZone(zone, w.from);
  if (!(
    Number.isFinite(from) &&
    Number.isFinite(until) &&
    from < until &&
    until > Date.now() &&
    until - from <= 25 * 3600000
  ))
    return;
  const date = dayFor(from, timeZone);
  if (dayFor(until - 1, timeZone) !== date) return;
  return { from, until, date, timeZone };
}
function exactMoney(raw: unknown, place: LocalBookingPlace) {
  if (!['number', 'string'].includes(typeof raw) || !/^\d{1,3}(?:\.\d{1,2})?$/.test(String(raw))) return;
  const amount = Math.round(Number(raw) * 100);
  return amount > 0 && (!place.priceCents || place.priceCents === amount) ? amount : undefined;
}
const confirmedLabel = (name: string) =>
  typeof name === 'string' && /^[\p{L}][\p{L}\p{M} .'’\-]{0,43}$/u.test(name);
function eligible(start: number, w: NonNullable<ReturnType<typeof period>>) {
  return start > Date.now() && start >= w.from && start < w.until && start % 60000 === 0;
}

// First-party events with explicit bookable inventory. A listed price, an
// opening-hours block or a generic service description cannot imply a slot.
export function structuredOpenings(place: LocalBookingPlace, w: SalonWindow, html: string): LocalOpening[] {
  const interval = period(w);
  if (!interval || Buffer.byteLength(html) > 1536 * 1024 || html.split('<', 15002).length > 15000) return [];
  const out = new Map<number, LocalOpening>(),
    blocked = new Set<number>();
  const read = (record: unknown) => {
    if (!record || typeof record !== 'object') return;
    const o = record as Record<string, unknown>;
    if (
      o['@type'] !== 'Event' ||
      o.eventStatus !== 'https://schema.org/EventScheduled' ||
      typeof o.name !== 'string' ||
      plain(o.name) !== plain(place.service) ||
      typeof o.startDate !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::00(?:\.000)?)?(?:Z|[+-]\d\d:\d\d)$/.test(o.startDate)
    )
      return;
    const start = Date.parse(o.startDate);
    if (!eligible(start, interval)) return;
    const venue = o.location as Record<string, unknown> | undefined;
    if (
      typeof venue?.name !== 'string' ||
      plain(venue.name) !== plain(place.name) ||
      typeof venue.address !== 'string' ||
      plain(venue.address) !== plain(place.address)
    )
      return;
    const offer = o.offers as Record<string, unknown> | undefined;
    const priceCents = exactMoney(offer?.price, place);
    if (
      !priceCents ||
      offer?.['@type'] !== 'Offer' ||
      offer?.priceCurrency !== 'CAD' ||
      offer?.availability !== 'https://schema.org/InStock' ||
      offer?.url !== place.bookingUrl ||
      !Number.isSafeInteger(o.remainingAttendeeCapacity) ||
      Number(o.remainingAttendeeCapacity) < 1 ||
      out.has(start)
    ) {
      blocked.add(start);
      return;
    }
    out.set(start, {
      start: new Date(start).toISOString(),
      priceCents,
      bookingUrl: place.bookingUrl,
      service: place.service,
      observedAt: new Date().toISOString(),
    });
  };
  const visit = (n: Tree.ChildNode, depth: number) => {
    if (!('tagName' in n) || depth > 96) return;
    if (
      n.tagName === 'script' &&
      n.attrs.some((a) => a.name === 'type' && a.value === 'application/ld+json')
    ) {
      const child = n.childNodes[0];
      if (!child || !('value' in child) || child.value.length > 100000) return;
      const doc = JSON.parse(child.value);
      for (const block of Array.isArray(doc) ? doc : [doc]) {
        if (!['https://schema.org', 'https://schema.org/'].includes(block?.['@context'])) continue;
        if (Array.isArray(block['@graph'])) block['@graph'].forEach(read);
        else read(block);
      }
    } else n.childNodes.forEach((x) => visit(x, depth + 1));
  };
  try {
    parse(html).childNodes.forEach((n) => visit(n, 0));
  } catch {
    return [];
  }
  return [...out.entries()]
    .filter(([start]) => !blocked.has(start))
    .sort(([a], [b]) => a - b)
    .map(([, value]) => value);
}

type Selection = { product: string; staff: string; url: string };
function selection(href: string, origin: string, product: string) {
  const u = URL.parse(href);
  const staff = u?.searchParams.get('staff') ?? '';
  if (!key.test(product) || !key.test(staff)) return;
  const base = origin + '/book?step=time-slot&products=' + product + '&type=service&staff=' + staff;
  if (href !== base + '&staffSelected=true' && href !== base) return;
  return { product, staff, url: href };
}

function allowed(req: Request, entry: string, selected?: Selection) {
  const url = req.url();
  if (req.method() === 'GET') {
    return (
      (url === entry && req.isNavigationRequest()) ||
      /^https:\/\/cbpassets\.setmore\.com\/_next\/static\/chunks\/[\w.-]+\.(?:css|js)(?:\?dpl=[0-9a-f]+)?$/.test(
        url,
      )
    );
  }
  // Only the public calendar's own read request. No independent API calls,
  // slot interactions, login, cookie imports, customer data or cart writes.
  if (!selected || url !== 'https://cbphandlers.setmore.com/handlers/graphql?operation=GetSlots')
    return false;
  if (req.method() === 'OPTIONS') return true;
  if (req.method() !== 'POST') return false;
  try {
    const { query, variables: v } = req.postDataJSON();
    return (
      query.trim().replace(/\s+/g, ' ') === getSlots &&
      key.test(v.companyId) &&
      !v.allStaff &&
      v.timeZone === zone &&
      Number.isInteger(v.durationMins) &&
      v.durationMins > 0 &&
      v.durationMins <= 360 &&
      v.staffId === selected.staff &&
      v.serviceIds?.length === 1 &&
      v.serviceIds[0] === selected.product
    );
  } catch {
    return false;
  }
}
function extract(
  pageText: string,
  place: LocalBookingPlace,
  selected: Selection,
  serviceLabel: string,
  firstName?: string,
) {
  const text = normalize(pageText),
    name = plain(place.name);
  if (!name || !plain(text).includes(name) || !plain(text).includes(plain(place.area))) return;
  const service = normalize(serviceLabel).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [
    ...text.matchAll(
      new RegExp(
        '\\bSummary (?:Summary )?' +
          service +
          '(?: (?:[1-9][0-9]{0,2} mins?|[1-5] hrs?(?: [1-5]?[0-9] mins?)?) [·•])? With (.{1,44}?)(?: [1-9][0-9]{0,2} mins?)? \\$(\\d{1,3}(?:\\.\\d{1,2})?) Total to pay \\$\\2(?: |$)',
        'gi',
      ),
    ),
  ];
  if (matches.length !== 1) return;
  const publicLabel = matches[0][1];
  if (
    publicLabel.includes('@') &&
    (!firstName || !normalize(serviceLabel).toLowerCase().endsWith(publicLabel.toLowerCase()))
  )
    return;
  const staff = publicLabel
      .split('@')[0]
      .trim()
      .replace(/ \((?:(?:Senior|Junior) )?(?:Stylist|Barber)\)$/i, ''),
    priceCents = exactMoney(matches[0][2], place);
  if (!confirmedLabel(staff) || !priceCents || (firstName && plain(staff.split(' ')[0]) !== plain(firstName)))
    return;
  return {
    staff: plain(staff) === name ? undefined : staff,
    priceCents,
    bookingUrl: selected.url,
    service: place.service,
  };
}

// The only click selects a day. The customer gets the service calendar,
// never a fabricated deep link to an unchecked or preselected slot.
export async function readPublicSchedule(
  page: Page,
  place: LocalBookingPlace,
  w: SalonWindow,
): Promise<LocalOpening[]> {
  return watchCalendar(page, () => readSchedule(page, place, w));
}
async function readSchedule(page: Page, place: LocalBookingPlace, w: SalonWindow): Promise<LocalOpening[]> {
  const interval = period(w);
  if (!interval || !setmore.test(place.bookingUrl)) return [];
  const origin = new URL(place.bookingUrl).origin;
  let entry = origin + '/',
    selected: Selection | undefined;
  const context = page.context();
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.route('**/*', (route) =>
    !calendarCooldown.paused(setmoreProvider) && allowed(route.request(), entry, selected)
      ? route.continue()
      : route.abort(),
  );
  const load = async () => {
    const response = await page.goto(entry, { waitUntil: 'domcontentloaded', timeout: 6000 });
    if (!response?.ok() || page.url() !== entry || response.request().redirectedFrom())
      throw Error('Calendar unavailable');
  };
  await load();
  const services = page.locator('a[href*="products="]:visible');
  await services.first().waitFor();
  const links = await services.evaluateAll((els) =>
    els.map((e) => ({ href: (e as HTMLAnchorElement).href, label: (e as HTMLAnchorElement).innerText })),
  );
  const servicesByUrl = new Map(links.map((item) => [item.href, item]));
  const exact = [...servicesByUrl.values()].filter((l) => plain(l.label) === plain(place.service));
  let chosen = exact[0],
    firstName: string | undefined;
  if (exact.length > 1) return [];
  if (!chosen && plain(place.service) === 'haircut') {
    // A delegated haircut can name a provider like “Haircut by Lee @lee”.
    // Never reinterpret another service (children, colour, bundled beard,
    // styling or a specialised cut) as a standard haircut.
    for (const row of servicesByUrl.values()) {
      const named = /^hair ?cut by ([a-z]{2,25})\s*@[a-z0-9_.]{2,30}$/i.exec(normalize(row.label));
      if (!named) continue;
      firstName = named[1];
      chosen = row;
      break;
    }
  }
  if (!chosen) return [];
  const product = new URL(chosen.href).searchParams.get('products') ?? '';
  if (!key.test(product)) return [];
  let candidate = chosen.href;
  if (candidate === origin + '/book?step=staff&products=' + product + '&type=service') {
    entry = candidate;
    await load();
    const next = page.locator('a[href*="step=time-slot"]:not([href*="staffSelected=false"]):visible').first();
    await next.waitFor();
    candidate = await next.evaluate((n) => (n as HTMLAnchorElement).href);
  }
  selected = selection(candidate, origin, product);
  if (!selected) return [];
  entry = selected.url;
  await load();
  const cell = 'td[data-day="' + interval.date + '"]';
  const day = page.locator(cell + ' > button[type="button"]');
  await day.waitFor();
  if (!(await day.isEnabled())) return [];
  await day.click();
  await page.locator(cell + '[aria-selected=true]').waitFor();
  const label = new Date(interval.from).toLocaleDateString('en-GB', {
    timeZone: interval.timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  await page.getByText(label, { exact: true }).first().waitFor();
  const choices = page.locator(
    'a[data-component=button-link][href*="step=user-details"]:visible:not([aria-disabled=true])',
  );
  await choices.first().waitFor({ timeout: 3100 });
  const summary = extract(await page.locator('body').innerText(), place, selected, chosen.label, firstName);
  if (!summary || page.url() !== entry) return [];
  const offers = await choices.evaluateAll((nodes) =>
    nodes.map((n) => ({ url: (n as HTMLAnchorElement).href, time: (n as HTMLElement).innerText })),
  );
  const observedAt = new Date().toISOString();
  const found: LocalOpening[] = [];
  for (const offer of offers) {
    const stamp = URL.parse(offer.url)?.searchParams.get('slot');
    if (!stamp || !/^\d{13}$/.test(stamp)) return [];
    const start = Number(stamp),
      expected = new Date(start).toLocaleTimeString('en-US', {
        timeZone: interval.timeZone,
        hour: 'numeric',
        minute: '2-digit',
      });
    const href =
      origin +
      '/book?step=user-details&products=' +
      product +
      '&type=service&staff=' +
      selected.staff +
      '&slot=' +
      stamp +
      '&staffSelected=true&customer=';
    if (
      offer.url !== href ||
      dayFor(start, interval.timeZone) !== interval.date ||
      plain(offer.time) !== plain(expected)
    )
      return [];
    if (eligible(start, interval))
      found.push({ ...summary, observedAt, start: new Date(start).toISOString() });
  }
  return found.sort((a, b) => a.start.localeCompare(b.start));
}

export async function localAvailability(
  place: LocalBookingPlace,
  w: SalonWindow,
  signal?: AbortSignal,
): Promise<LocalOpening[]> {
  if (
    process.env.HUGO_WEB_ENABLED !== '1' ||
    process.env.HUGO_LOCAL_AVAILABILITY !== '1' ||
    !period(w) ||
    signal?.aborted
  )
    return [];
  const { localBookingPlaces } = await import('./local-booking-places');
  const verified = localBookingPlaces.find((v) => v.id === place.id);
  if (!verified || !isDeepStrictEqual(verified, place)) return [];
  const provider = calendarProvider(verified.bookingUrl);
  if (calendarCooldown.paused(provider)) return [];
  const deadline = AbortSignal.timeout(18000);
  const stop = signal ? AbortSignal.any([deadline, signal]) : deadline;
  try {
    const sellers = salonVenues().filter(
      (s) =>
        s.url === verified.bookingUrl &&
        s.currency === 'CAD' &&
        s.timeZone === zone &&
        plain(s.name) === plain(verified.name) &&
        plain(s.area) === plain(verified.area) &&
        squareSalonReady(s),
    );
    if (sellers.length === 1 && /^(?:hair ?cut|men['’]?s hair ?cut)$/i.test(verified.service)) {
      const slots = await findSquareSlots(sellers[0], w);
      const observedAt = new Date().toISOString();
      return stop.aborted
        ? []
        : slots
            .filter(
              (s) =>
                s.priceCents > 0 &&
                (!verified.priceCents || s.priceCents === verified.priceCents) &&
                eligible(Date.parse(s.start), period(w)!),
            )
            .map((s) => ({
              observedAt,
              start: s.start,
              priceCents: s.priceCents,
              bookingUrl: verified.bookingUrl,
              service: verified.service,
            }));
    }
    if (!setmore.test(verified.bookingUrl)) {
      const url = bookingPageURL(verified.bookingUrl);
      if (!url || url.origin !== URL.parse(verified.website)?.origin) return [];
      return structuredOpenings(
        verified,
        w,
        await documentHtml(url, undefined, stop, (retry) => calendarCooldown.limit(provider, retry)),
      );
    }
    const engine = tableBrowser({ ...process.env, IGBOT_TABLE_BROWSER: 'browserbase' });
    if (!engine || stop.aborted) return [];
    const session = await engine.open('setmore.com');
    const close = () => session.close().catch(() => {});
    try {
      if (stop.aborted) return [];
      stop.addEventListener('abort', close, { once: true });
      const page = await session.browser.newPage({
        timezoneId: zone,
        locale: 'en-US',
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      page.setDefaultTimeout(10000);
      const rows = await readPublicSchedule(page, verified, w);
      return stop.aborted ? [] : rows;
    } finally {
      stop.removeEventListener('abort', close);
      await close();
    }
  } catch {
    return [];
  }
}
