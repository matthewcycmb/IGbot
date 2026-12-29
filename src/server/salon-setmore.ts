import type { Page, Request } from 'playwright';
import { localZone } from '../zone';
import { BrowserCapacityError, tableBrowser } from './table-browser';
import {
  calendarCooldown,
  CalendarLimited,
  setmoreProvider,
  PublicCalendarReads,
  watchCalendar,
} from './public-calendar-guard';
import type { SalonWindow, SalonSlot } from './salon-types';

const origin = 'https://100starsbarberampsalon.setmore.com';
export const staff = 'r2b36676715289c21804afd0b228d63ff7282d794-d';
export const product = 'sff5105da8d8a01477284b6010f85b5827cc1e301';
export const company = '1db49ffe-ffc6-4b8d-8388-d50cb00c9694';
const params = '&products=' + product + '&type=service&staff=' + staff;

export const setmoreShop = {
  name: '100 stars Barber shop & Salon',
  area: 'Coquitlam',
  url: origin + '/book?step=time-slot' + params + '&staffSelected=true',
  timeZone: 'America/Vancouver',
  durationMinutes: 30,
} as const;

export const guestShop = { ...setmoreShop, name: '100 Stars', id: 'setmore-guest', currency: 'CAD' } as const;
export function guestBookingEnabled() {
  return (
    process.env.HUGO_WEB_ENABLED === '1' &&
    process.env.HUGO_CONCIERGE === '1' &&
    process.env.HUGO_SALON_SETMORE === '1' &&
    process.env.HUGO_SETMORE_GUEST === '1'
  );
}

// Recreate only the exact link checked against the shop, staff and
// service below. Never put a customer or any other profile value in it.
export function setmoreSlotURL(slot: Pick<SalonSlot, 'id' | 'start'>) {
  if (!/^\d{13}$/.test(slot.id) || Number(slot.id) !== Date.parse(slot.start)) return;
  return origin + '/book?step=user-details' + params + '&slot=' + slot.id + '&staffSelected=true&customer=';
}

// This public calendar uses POST for a read-only GraphQL query. Pin the
// exact operation, tenant and service. Checkout has a separate network policy.
export const getSlots =
  `query GetSlots($allStaff: Boolean, $companyId: ID!, $durationMins: Int!, $endDateISO: String!, $serviceIds: [ID!]!, $staffId: ID, $startDateISO: String!, $timeZone: String!) {
 slots(
 where: {companyId: $companyId, durationMins: $durationMins, endDateISO: $endDateISO, serviceIds: $serviceIds, staffId: $staffId, startDateISO: $startDateISO, timeZone: $timeZone, allStaff: $allStaff}
 ) {
 ...Slot_props
 staffIds
 __typename
 }
}

fragment Slot_props on Slot {
 displayDateTime
 ms
 staffId
 duration
 isVideoEnabled
 __typename
}`.replace(/\s+/g, ' ');
function permitted(r: Request) {
  const url = r.url();
  if (r.method() === 'GET')
    return (
      url === setmoreShop.url ||
      /^https:\/\/cbpassets\.setmore\.com\/_next\/static\/chunks\/[\w.-]+\.(?:css|js)(?:\?dpl=[0-9a-f]+)?$/.test(
        url,
      )
    );
  if (url !== 'https://cbphandlers.setmore.com/handlers/graphql?operation=GetSlots') return false;
  if (r.method() === 'OPTIONS') return true;
  if (r.method() !== 'POST') return false;
  try {
    const { query, variables: v } = r.postDataJSON();
    return (
      query.trim().replace(/\s+/g, ' ') === getSlots &&
      v.companyId === company &&
      v.durationMins === 30 &&
      v.timeZone === setmoreShop.timeZone &&
      v.staffId === staff &&
      !v.allStaff &&
      Array.isArray(v.serviceIds) &&
      v.serviceIds.length === 1 &&
      v.serviceIds[0] === product
    );
  } catch {
    return false;
  }
}

export async function readSetmoreCalendar(page: Page, window: SalonWindow): Promise<SalonSlot[]> {
  // Checkout uses this uncached read directly in its own fresh browser.
  return watchCalendar(page, () => readCalendar(page, window));
}

async function readCalendar(page: Page, window: SalonWindow): Promise<SalonSlot[]> {
  const from = Date.parse(window.from),
    until = Date.parse(window.until);
  const timeZone = localZone(setmoreShop.timeZone, window.from);
  const date = new Date(from).toLocaleDateString('sv-SE', { timeZone });
  const day = new Date(from).toLocaleDateString('en-GB', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const cell = 'td[data-day="' + date + '"]';
  await page.context().routeWebSocket('**/*', (socket) => socket.close());
  await page
    .context()
    .route('**/*', (route) =>
      !calendarCooldown.paused(setmoreProvider) && permitted(route.request())
        ? route.continue()
        : route.abort(),
    );
  const response = await page.goto(setmoreShop.url, { waitUntil: 'domcontentloaded' });
  if (!response?.ok()) throw Error('Public calendar unavailable.');
  // This is the only UI interaction. The calendar exposes slots as links.
  const button = page.locator(cell + ' > button[type="button"]');
  await button.waitFor();
  if (!(await button.isEnabled())) throw Error();
  await button.click();
  await page.locator(cell + '[aria-selected=true]').waitFor();
  await page.getByText(day, { exact: true }).first().waitFor();
  const links = page.locator(
    'a[data-component=button-link][href*="step=user-details"]:visible:not([aria-disabled=true])',
  );
  await links.first().waitFor();
  const [text, offers] = await Promise.all([
    page.locator('body').innerText(),
    links.evaluateAll((a) =>
      a.map((x) => ({ url: (x as HTMLAnchorElement).href, time: (x as HTMLElement).innerText })),
    ),
  ]);
  const summary = /Hair Cut With Alex \$(\d{1,3}(?:\.\d\d)?) Total to pay \$\1(?: |$)/.exec(
    text.replace(/\s+/g, ' '),
  );
  if (
    page.url() !== setmoreShop.url ||
    !text.includes(setmoreShop.name) ||
    !text.includes('#403-100 schoolhouse st Coquitlam') ||
    !summary ||
    Number(summary[1]) <= 0
  )
    throw Error();
  const priceCents = Math.round(Number(summary[1]) * 100);
  const slots: SalonSlot[] = [];
  for (const offer of offers) {
    const stamp = new URL(offer.url).searchParams.get('slot');
    if (
      !stamp ||
      !/^\d{13}$/.test(stamp) ||
      offer.url !== setmoreSlotURL({ id: stamp, start: new Date(Number(stamp)).toISOString() })
    )
      throw Error();
    const start = new Date(Number(stamp));
    const expected = start.toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
    if (
      start.toLocaleDateString('sv-SE', { timeZone }) !== date ||
      expected.replace(/\s/g, '') !== offer.time.replace(/\s/g, '')
    )
      throw Error();
    if (+start >= from && +start < until && +start > Date.now())
      slots.push({ id: stamp, start: start.toISOString(), priceCents });
  }
  return slots;
}

const discovery = new PublicCalendarReads<SalonSlot>();
export async function publicHaircutSlots(
  window: SalonWindow,
  reserve = async (_count: number) => 1,
): Promise<SalonSlot[]> {
  if (process.env.HUGO_WEB_ENABLED !== '1' || (await calendarCooldown.blocked(setmoreProvider)))
    throw new CalendarLimited();
  return discovery.batch(
    [
      {
        key: JSON.stringify([setmoreShop.url, window.from, window.until]),
        read: () => loadHaircutSlots(window),
      },
    ],
    reserve,
  )[0];
}
async function loadHaircutSlots(window: SalonWindow): Promise<SalonSlot[]> {
  const engine = tableBrowser({ ...process.env, IGBOT_TABLE_BROWSER: 'browserbase' });
  if (
    !engine ||
    calendarCooldown.paused(setmoreProvider) ||
    process.env.HUGO_WEB_ENABLED !== '1' ||
    !(Date.parse(window.from) < Date.parse(window.until) && Date.parse(window.until) > Date.now())
  )
    throw Error();
  let expired = false;
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(Error());
    }, 7000);
  });
  const session = engine.open('setmore.com');
  try {
    const job = session.then(async ({ browser }) => {
      if (expired) throw Error();
      const page = await browser.newPage({
        timezoneId: setmoreShop.timeZone,
        locale: 'en-US',
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      page.setDefaultTimeout(6500);
      return readSetmoreCalendar(page, window);
    });
    return await Promise.race([job, timeout]);
  } catch (error) {
    if (error instanceof BrowserCapacityError || error instanceof CalendarLimited) throw error;
    throw Error('Public calendar unavailable.');
  } finally {
    clearTimeout(timer!);
    void session.then((s) => s.close()).catch(() => {});
  }
}
