// Explicit manual public checks only. No profiles, merchant keys, customer
// details, slot clicks or API submissions. Print one relevant result per request.
import { chromium } from 'playwright';
import { appointmentInstant } from '../src/server/appointment-plan';
import { localBookingPlaces } from '../src/server/local-booking-places';
import { readPublicSchedule, structuredOpenings, type LocalOpening } from '../src/server/local-availability';
import { documentHtml } from '../src/server/public-document';
import { bookingPageURL } from '../src/server/booking-page';
import { calendarCooldown, CalendarLimited, calendarProvider } from '../src/server/public-calendar-guard';

async function main() {
  const [mode, date, ...ids] = process.argv.slice(2);
  if (
    mode !== '--public-read-only' ||
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    !ids.length ||
    ids.length > 15 ||
    new Set(ids).size !== ids.length ||
    process.env.CI ||
    process.env.NODE_TEST_CONTEXT
  )
    throw Error(
      'Specify --public-read-only YYYY-MM-DD and one to fifteen distinct reviewed venue IDs for a manual check',
    );
  const from = appointmentInstant(date, '12:00', 'America/Vancouver');
  const until = appointmentInstant(date, '17:00', 'America/Vancouver');
  const aim = appointmentInstant(date, '15:00', 'America/Vancouver');
  if (!from || !until || !aim || Date.parse(from) <= Date.now())
    throw Error('Provide a future local afternoon');
  const window = { from, until };
  const places = ids.map((id) => {
    const place = localBookingPlaces.find((v) => v.id === id);
    if (!place) throw Error('Unknown reviewed venue ' + id);
    return place;
  });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const place of places) {
      const start = Date.now();
      let status = 'unverified';
      const rows: LocalOpening[] = [];
      const publicUrl = bookingPageURL(place.bookingUrl);
      let source = 'unsupported';
      const provider = calendarProvider(place.bookingUrl);
      if (calendarCooldown.paused(provider)) {
        status = 'provider rate limited, skipped';
        source = 'cooldown';
      } else if (/^https:\/\/[a-z0-9-]+\.setmore\.com\/(?:book)?$/.test(place.bookingUrl)) {
        source = 'public calendar';
        const page = await browser.newPage({
          timezoneId: 'America/Vancouver',
          locale: 'en-US',
          serviceWorkers: 'block',
          acceptDownloads: false,
        });
        let navigations = 0;
        page.on('request', (r) => {
          if (r.isNavigationRequest() && r.method() === 'GET') navigations++;
        });
        try {
          page.setDefaultTimeout(11500);
          rows.push(...(await readPublicSchedule(page, place, window)));
          if (!rows.length)
            status =
              navigations < 2
                ? 'service or calendar link not verified'
                : 'calendar, time or price not verified';
        } catch (error) {
          status = error instanceof CalendarLimited ? 'provider rate limited' : 'calendar unavailable';
        } finally {
          await page.context().close();
        }
      } else if (publicUrl && publicUrl.origin === URL.parse(place.website)?.origin) {
        source = 'first-party offers';
        try {
          rows.push(
            ...structuredOpenings(
              place,
              window,
              await documentHtml(publicUrl, undefined, AbortSignal.timeout(4000), (retry) =>
                calendarCooldown.limit(provider, retry),
              ),
            ),
          );
        } catch {
          status = calendarCooldown.paused(provider) ? 'provider rate limited' : 'page unavailable';
        }
      } else status = 'provider access required';
      const distance = (r: LocalOpening) => Math.abs(Date.parse(r.start) - Date.parse(aim));
      const best = rows.sort((a, b) => distance(a) - distance(b))[0];
      const evidence = best
        ? { start: best.start, observedAt: best.observedAt, priceCents: best.priceCents, staff: best.staff }
        : undefined;
      console.log(
        JSON.stringify({
          id: place.id,
          source,
          status: best ? 'observed' : status,
          evidence,
          elapsedMs: Date.now() - start,
        }),
      );
    }
  } finally {
    await browser.close();
  }
}
main().catch((err) => {
  process.exitCode = 1;
  console.error(String(err?.message).slice(0, 130));
});
