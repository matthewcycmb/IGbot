import { explorer, type ExploreBooking } from './agent-reason';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Browser, Page } from 'playwright';
import { tableBrowser } from './table-browser';
import { agentSite, agentPage, type AgentSite } from './agent-policy';
import {
  type AgentContact,
  type AgentForm,
  type AgentRequest,
  type AgentSelection,
  type AgentDecide,
} from './agent-types';
import { navigateBooking } from './agent-navigation';
import { inspectBooking, submitBooking } from './agent-checkout';
import { type SalonSlot, type SalonReceipt, type SalonWindow } from './salon-types';
import { calendarCooldown } from './public-calendar-guard';
import { documentHtml, publicBookingAsset } from './public-document';

type Session = { browser: Browser; close: () => Promise<void> };
type Tools = {
  open: (host: string) => Promise<Session>;
  read: typeof documentHtml;
  asset: typeof publicBookingAsset;
  decide?: (signal: AbortSignal) => AgentDecide;
  explore?: (signal: AbortSignal) => ExploreBooking;
};
const live: Tools = {
  async open(host) {
    const driver = tableBrowser({ ...process.env, IGBOT_TABLE_BROWSER: 'browserbase' });
    if (!driver?.remote) throw Error('No isolated browser');
    return driver.open(host);
  },
  read: documentHtml,
  asset: publicBookingAsset,
  explore: (signal) => explorer(signal),
  decide: (signal) => {
    let asked = false;
    return async (goal, labels) => {
      if (asked || signal.aborted) return;
      asked = true;
      // A model can rank safe public navigation controls. The navigator owns
      // the actual click, re-observes the live DOM and checks the outcome.
      const { menu, browserUseChoice } = await import('./web-agent-browser-use');
      if (!menu(labels, goal)) return;
      const { stagehandChoice } = await import('./web-agent-stagehand');
      const stage = await stagehandChoice(labels, goal, AbortSignal.any([signal, AbortSignal.timeout(5500)]));
      if (stage !== undefined || signal.aborted) return stage;
      return browserUseChoice(labels, goal, AbortSignal.any([signal, AbortSignal.timeout(4200)]));
    };
  },
};
export type AgentOffer = { selection: AgentSelection; form: AgentForm; finalPage: string; slot: SalonSlot };
type Commit = { approved: AgentOffer; id: string; contact: AgentContact; before: () => Promise<boolean> };
const prohibited =
  /(?:payment|checkout|sign(?:in|up)|login|password|captcha|challenge|verify|authorize|consent|secure|oauth|account|billing|settings|callback|logout|paypal|stripe)/i;
const policy = [
  "default-src 'none'",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  'img-src data:',
].join('; ');

// A fresh context per quote/approval. No existing customer login, cookies,
// saved values or provider credentials ever enter this page. Keep Chromium
// offline. Only the server's pinned, scope-checked reads reach the merchant.
async function observeSite(page: Page, req: AgentRequest, entry: string, tools: Tools, signal: AbortSignal) {
  const ctx = page.context();
  let violation = false,
    requests = 0,
    total = 0;
  const host = new URL(req.url).hostname;
  const assets = new Map<string, Promise<string>>();
  const pages: string[] = [];
  const safe = () => !violation && !signal.aborted && !calendarCooldown.paused(host);
  ctx.on('page', (extra) => {
    if (extra !== page) {
      violation = true;
      void extra.close().catch(() => {});
    }
  });
  await ctx.routeWebSocket('**/*', (ws) => {
    violation = true;
    void ws.close().catch(() => {});
  });
  await ctx.route('**/*', async (route) => {
    const r = route.request();
    try {
      const url = new URL(r.url());
      const kind = r.resourceType();
      if (['image', 'font', 'media', 'manifest', 'other'].includes(kind)) return await route.abort();
      if (
        !safe() ||
        ++requests > 28 ||
        r.method() !== 'GET' ||
        r.frame() !== page.mainFrame() ||
        !agentPage(url, req) ||
        prohibited.test(url.pathname)
      )
        throw Error();
      const limited = (value?: string) => calendarCooldown.limit(host, value);
      let contentType: string, body: string;
      if (kind === 'document' && r.isNavigationRequest()) {
        if (pages.length >= 10 || (!pages.length && url.href !== req.url)) throw Error();
        body = pages.length === 0 ? entry : await tools.read(url, undefined, signal, limited);
        pages.push(url.href);
        contentType = 'text/html; charset=utf-8';
      } else if (['script', 'stylesheet', 'fetch', 'xhr'].includes(kind)) {
        const type = kind === 'script' ? 'js' : kind === 'stylesheet' ? 'css' : 'json';
        if (type !== 'json' && !url.pathname.endsWith('.' + type)) return await route.abort();
        const key = kind + ':' + url.href;
        if (!assets.has(key)) assets.set(key, tools.asset(url, type, signal, limited));
        body = await assets.get(key)!;
        contentType =
          type === 'js' ? 'application/javascript' : type === 'css' ? 'text/css' : 'application/json';
      } else throw Error();
      total += Buffer.byteLength(body);
      if (!safe() || total > 3_000_000) throw Error();
      await route.fulfill({
        body,
        contentType,
        headers: {
          'content-security-policy': policy,
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        },
      });
    } catch {
      violation = true;
      await route.abort().catch(() => {});
    }
  });
  page.setDefaultTimeout(2300);
  page.setDefaultNavigationTimeout(5200);
  await page.goto(req.url, { waitUntil: 'domcontentloaded' });
  const result = await navigateBooking(page, req, {
    signal,
    decide: tools.decide?.(signal),
    explore: tools.explore?.(signal),
  });
  const current = () => safe() && pages.length > 0 && agentPage(new URL(page.url()), req);
  if (!current() || !result) return;
  const start = Date.parse(result.start);
  if (
    !Number.isSafeInteger(start) ||
    start <= Date.now() ||
    start < Date.parse(req.window.from) ||
    start >= Date.parse(req.window.until) ||
    !Number.isSafeInteger(result.priceCents) ||
    result.priceCents < 0 ||
    result.priceCents > 1_000_000
  )
    return;
  const form = await inspectBooking(page, req, result);
  if (!current() || !form) return;
  const finalPage = page.url();
  const id = createHash('sha256')
    .update(JSON.stringify([req, result, form, finalPage]))
    .digest('hex');
  const offer: AgentOffer = {
    selection: result,
    form,
    finalPage,
    slot: { id, start: result.start, priceCents: result.priceCents },
  };
  return { offer, current: () => current() && page.url() === finalPage };
}

async function visit(
  site: AgentSite,
  window: SalonWindow,
  party: number | undefined,
  tools: Tools,
  commit?: Commit,
  initial?: string,
) {
  const { venue: v } = site;
  const req: AgentRequest = {
    url: v.url,
    prefix: site.prefix,
    name: v.name,
    area: v.area,
    durationMinutes: v.durationMinutes,
    service: v.service,
    timeZone: v.timeZone,
    currency: v.currency,
    window,
    party,
  };
  if (
    (v.service === 'table') !== !!party ||
    (party !== undefined && (!Number.isInteger(party) || party < 1 || party > 30)) ||
    !(Date.parse(window.from) < Date.parse(window.until))
  )
    return;
  const first = new URL(req.url);
  if (!agentPage(first, req) || (await calendarCooldown.blocked(first.hostname))) return;
  const signal = AbortSignal.timeout(24000);
  const entry =
    initial !== undefined && !commit
      ? initial
      : await tools.read(first, undefined, signal, (value) => calendarCooldown.limit(first.hostname, value));
  const fresh = agentSite(v.url, entry, v.service);
  if (!fresh || !isDeepStrictEqual(site, fresh)) return;
  const session = await tools.open(first.hostname);
  let dispatched = false;
  // Never log browser exceptions, URLs, form values or receipt contents.
  // A phase and elapsed time distinguish navigation from a rejected approval.
  const started = Date.now();
  let phase = 'page';
  let complete = false;
  try {
    const page = await session.browser.newPage({
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
      timezoneId: req.timeZone,
      locale: 'en-CA',
    });
    phase = 'navigation';
    const observed = await observeSite(page, req, entry, tools, signal);
    if (!observed) return;
    if (!commit) {
      complete = true;
      return { offer: observed.offer };
    }
    const { offer, current } = observed;
    phase = 'offer_changed';
    if (!isDeepStrictEqual(offer, commit.approved)) return;
    const lastCheck = () =>
      current() &&
      isDeepStrictEqual(site, agentSite(v.url, entry, v.service)) &&
      Date.parse(offer.slot.start) > Date.now();
    let claimed = false,
      authorized = false;
    const receipt = await submitBooking(
      page,
      req,
      offer.selection,
      offer.form,
      commit.contact,
      async () => {
        if (claimed || !lastCheck()) return false;
        claimed = true;
        phase = 'claim';
        const ok = await commit.before();
        if (ok) phase = 'last_check';
        authorized = ok && lastCheck();
        return authorized;
      },
      async (url, body) => {
        if (
          !authorized ||
          dispatched ||
          !lastCheck() ||
          url.href !== offer.form.action ||
          url.origin !== first.origin ||
          !url.pathname.startsWith(site.prefix) ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        )
          throw Error();
        dispatched = true;
        phase = 'dispatch';
        return tools.read(url, {
          body,
          id: commit.id,
          approval: { expires: Date.now() + 4500, dispatched: false },
        });
      },
      (stage) => {
        phase = stage;
      },
    );
    if (receipt.status === 'confirmed' && !dispatched) throw Error();
    complete = receipt.status === 'confirmed';
    return { receipt };
  } catch {
    if (dispatched) return { receipt: { status: 'uncertain' } as SalonReceipt };
    return;
  } finally {
    if (!complete && tools === live)
      console.warn(
        JSON.stringify({
          service: 'hugo',
          code: 'agent_stopped',
          phase,
          dispatched,
          ms: Date.now() - started,
        }),
      );
    await session.close().catch(() => {});
  }
}
export async function quoteAgent(
  site: AgentSite,
  window: SalonWindow,
  party?: number,
  html?: string,
  tools = live,
) {
  return (await visit(site, window, party, tools, undefined, html))?.offer;
}
export async function bookAgent(
  site: AgentSite,
  window: SalonWindow,
  party: number | undefined,
  commit: Commit,
  tools = live,
): Promise<SalonReceipt> {
  return (await visit(site, window, party, tools, commit))?.receipt ?? { status: 'unavailable' };
}
