import { randomBytes } from 'node:crypto';
import { clickReviewedButton } from './desktop-driver';
import { documentHtml, type Approval } from './public-document';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { tableBrowser } from './table-browser';
import type { ActionProvider, ActionRequest, bind as bindQuote } from './action-provider';

// A restaurant must opt into the form contract in docs/browser-tables.md.
// No selectors, destinations, diner details or automation instructions from chat.
const settings = z.strictObject({
  guest: z.strictObject({
    name: z
      .string()
      .trim()
      .min(1)
      .max(96)
      .regex(/^[^\p{Cc}]+$/u),
    email: z.email(),
  }),
  venues: z.record(
    z
      .string()
      .max(160)
      .regex(/^[^·,\p{Cc}]+, [^·\p{Cc}]+$/u),
    z
      .string()
      .max(512)
      .regex(/^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,63}(?:\/[\w-]+)+$/),
  ),
});
const exact = /^([^·]+?) · ([1-9]\d?) (?:person|people|guests) · (\d{4}-\d\d-\d\d) at (\d\d:\d\d)$/;
const terms = 'No deposit, booking fee, cancellation fee or no-show fee. Pay at the restaurant.';
const reference = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export function createBrowserTables(bind: typeof bindQuote, request?: string): ActionProvider | undefined {
  const { IGBOT_BROWSER_TABLES: raw, APP_SECRET: secret } = process.env;
  if (!raw || !secret || secret.length < 32) return;
  let config: z.infer<typeof settings>;
  try {
    config = settings.parse(JSON.parse(raw));
  } catch {
    return;
  }
  const { guest, venues } = config;
  const driver = tableBrowser();
  if (!driver) return;
  const engine = driver;
  if (!Object.keys(venues).length) return;

  function selection(text: string) {
    const match = exact.exec(text);
    if (!match || !Object.hasOwn(venues, match[1])) return;
    const [, venue, party_size, date, time] = match;
    try {
      const at = Temporal.ZonedDateTime.from(date + 'T' + time + '[America/Vancouver]', {
        disambiguation: 'reject',
      });
      if (at.epochMilliseconds <= Date.now()) return;
      return { endpoint: venues[venue], fields: { venue, party_size, date, time }, at: at.epochMilliseconds };
    } catch {
      return;
    }
  }
  if (request !== undefined && !selection(request)) return;

  async function review(input: ActionRequest, approval?: Approval) {
    const slot = selection(input.request);
    if (!slot || input.kind !== 'restaurant') throw Error();
    const { endpoint, fields, at } = slot;
    const { venue, party_size, date, time } = fields;
    const query = new URL(endpoint);
    query.search = new URLSearchParams({ party_size, date, time }).toString();
    const summary =
      input.request +
      ' · Vancouver time · ' +
      query.hostname +
      (engine.remote ? ' · Browserbase (US)' : engine.native ? ' · Isolated agent-desktop' : '');
    // Hosted and desktop browsers use placeholders. Only the
    // private server can substitute the real diner in the approved POST.
    const formGuest =
      engine.remote || engine.native ? { name: 'Guest', email: 'guest@example.invalid' } : guest;
    const expected = new URLSearchParams({ ...fields, ...formGuest, request_id: input.id }).toString();
    const heading = venue + ' ' + date + ' at ' + time + ' for ' + party_size;
    const html = await documentHtml(query);
    const session = await engine.open(query.hostname, !!approval);
    const { browser } = session;
    try {
      const page = await browser.newPage({
        offline: true,
        javaScriptEnabled: false,
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      page.setDefaultTimeout(2500);
      const content = (body: string) => ({
        body,
        contentType: 'text/html; charset=utf-8',
        headers: { 'Content-Security-Policy': "default-src 'none'; form-action 'self'; base-uri 'none'" },
      });
      let loaded = false;
      let blocked = false;
      let armed = false;
      let clicked: Promise<boolean> | undefined;
      await page.context().route('**/*', async (route) => {
        const req = route.request();
        try {
          if (!blocked && req.isNavigationRequest() && req.frame() === page.mainFrame()) {
            if (!loaded && req.method() === 'GET' && req.url() === query.href) {
              loaded = true;
              return await route.fulfill(content(html));
            }
            if (
              armed &&
              approval &&
              !approval.dispatched &&
              req.method() === 'POST' &&
              req.url() === endpoint &&
              req.postData() === expected &&
              Date.now() < Math.min(at, approval.expires)
            ) {
              armed = false;
              // Hold the browser POST offline until the CLI confirms one
              // semantic click. A failed or stale ref can never dispatch.
              if (engine.native && (!clicked || !(await clicked) || blocked)) throw Error();
              const receipt = await documentHtml(new URL(endpoint), {
                body: new URLSearchParams({ ...fields, ...guest, request_id: input.id }).toString(),
                id: input.id,
                approval,
              });
              return await route.fulfill(content(receipt));
            }
          }
        } catch {
          // After a dispatch the outcome is uncertain, even if loading the receipt failed.
        }
        blocked = true;
        await route.abort().catch(() => {});
      });
      await page.goto(query.href);
      const body = async () => (await page.locator('body').innerText()).trim().replace(/\s+/g, ' ');
      if (
        !loaded ||
        blocked ||
        (await body()) !== heading + ' ' + terms + ' Name Email Request ID Book table'
      )
        throw Error();
      const form = page.locator('form');
      if (
        !(await form.evaluate(
          (f) =>
            f instanceof HTMLFormElement &&
            f.action === location.origin + location.pathname &&
            f.method === 'post' &&
            !f.target &&
            f.enctype === 'application/x-www-form-urlencoded' &&
            f.elements.length === 8 &&
            !f.querySelector('[formaction],[formmethod],[formtarget],[formenctype],input[type=password]'),
        ))
      )
        throw Error();
      for (const [name, value] of Object.entries({ ...formGuest, request_id: input.id })) {
        await form.locator('input[name="' + name + '"]').fill(value);
      }
      const payload = await form.evaluate((f) =>
        f instanceof HTMLFormElement && f.checkValidity() ? Array.from(new FormData(f).entries()) : [],
      );
      const button = form
        .locator('button[type="submit"]')
        .and(form.getByRole('button', { name: 'Book table', exact: true }));
      if (
        blocked ||
        JSON.stringify(payload) !== JSON.stringify(Array.from(new URLSearchParams(expected))) ||
        !(await button.isVisible()) ||
        !(await button.isEnabled())
      )
        throw Error();
      if (!approval) {
        return {
          quote: {
            id: input.id,
            summary,
            terms,
            total: '0.00',
            currency: 'CAD',
            expiresAt: new Date(Math.min(at, Date.now() + 300_000)).toISOString(),
          },
        };
      }
      if (engine.native) {
        const pid = session.pid;
        if (
          !pid ||
          page.url() !== query.href ||
          (await page.locator('button').count()) !== 1 ||
          (await button.innerText()).trim() !== 'Book table'
        )
          throw Error();
        const title = 'Hugo review ' + randomBytes(16).toString('hex');
        await page.evaluate((title) => {
          document.title = title;
        }, title);
        if (blocked || (await page.title()) !== title || Date.now() >= Math.min(at, approval.expires))
          throw Error();
        armed = true;
        clicked = clickReviewedButton({ pid, title, label: 'Book table' }).then(
          () => true,
          () => false,
        );
        if (!(await clicked)) throw Error();
        await page.waitForURL(endpoint, { waitUntil: 'domcontentloaded', timeout: 11000 });
      } else {
        armed = true;
        await button.click({ timeout: 11000 });
      }
      const code = (await page.locator('output').innerText()).trim();
      if (
        blocked ||
        !approval.dispatched ||
        !reference.test(code) ||
        (await body()) !== 'Confirmed ' + heading + ' ' + terms + ' ' + input.id + ' ' + code
      )
        throw Error();
      return { code };
    } finally {
      await session.close();
    }
  }

  return bind(secret, JSON.stringify(['browser-tables-v2', engine.binding, config, terms]), {
    async quote(input) {
      const { quote } = await review(input);
      if (!quote) throw Error();
      return quote;
    },
    async commit(input, quote) {
      const approval = { expires: Date.parse(quote.expiresAt), dispatched: false };
      try {
        const { code } = await review(input, approval);
        if (!code) throw Error();
        return { status: 'confirmed', reference: code };
      } catch {
        return { status: approval.dispatched ? 'unknown' : 'failed' };
      }
    },
    async status() {
      return { status: 'unknown' };
    },
  });
}
