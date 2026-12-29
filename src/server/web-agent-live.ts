import type { Browser } from 'playwright';
import { z } from 'zod';
import { localBookingPlaces } from './local-booking-places';
import { conciergeVenues } from './concierge-browser';
import { bookingPageURL } from './booking-page';
import { directMessages, mac, open, origin, seal, token } from './config';
import { controlDb } from './db';

const api = 'https://api.browserbase.com/v1/sessions';
const seconds = 120;
const id = z.uuid();
const socketHosts = new Set([
  'connect.browserbase.com',
  'connect.usw2.browserbase.com',
  'connect.us-west-2.browserbase.com',
]);
type Settings = { key: string; project: string };
type After = (task: () => Promise<void>) => void;

function credentials(): Settings | undefined {
  const key = process.env.BROWSERBASE_API_KEY;
  const project = process.env.BROWSERBASE_PROJECT_ID;
  if (key && /^[!-~]{16,512}$/.test(key) && project && id.safeParse(project).success) return { key, project };
}

function destination(raw: string) {
  const site = bookingPageURL(raw);
  const base = URL.parse(origin());
  if (
    !directMessages() ||
    process.env.HUGO_WEB_ENABLED !== '1' ||
    !base ||
    base.protocol !== 'https:' ||
    base.origin !== origin() ||
    process.env.DEBUG ||
    process.env.NODE_DEBUG ||
    process.env.PWDEBUG ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
    !site ||
    (site.href !== raw && site.href !== raw + '/') ||
    site.origin === base.origin ||
    !(
      process.env.HUGO_LIVE_VIEW_HOSTS?.split(',').some((h) => h.trim().toLowerCase() === site.hostname) ||
      // Approved single-merchant guest sites need no second domain list.
      // A deployed change must revoke even pending invitations at redemption.
      conciergeVenues().some((v) => v.discoverSubmit && v.url === site.href) ||
      (process.env.HUGO_LOCAL_LIVE_VIEW === '1' &&
        localBookingPlaces.some((p) => p.website !== p.bookingUrl && p.website === site.href))
    )
  )
    return;
  return site;
}

// Separate, one-way capabilities. A leaked invitation can't be replayed
// to reconnect to a running session or terminate someone else's session.
type Purpose = 'start' | 'release';
async function issue(purpose: Purpose, value: string, project: string) {
  const raw = token();
  const key = mac('live-' + purpose, raw);
  await controlDb().query(
    'WITH swept AS (DELETE FROM bot_live_handoffs WHERE expires_at<=now()) ' +
      "INSERT INTO bot_live_handoffs(token_key,payload,expires_at) VALUES($1,$2,now()+interval '5 minutes')",
    [key, seal('live:' + key, { value, project })],
  );
  return raw;
}

async function take(purpose: Purpose, raw: string, project: string) {
  if (!/^[\w-]{43}$/.test(raw)) return;
  const key = mac('live-' + purpose, raw);
  const row = (
    await controlDb().query<{ payload: Buffer }>(
      'DELETE FROM bot_live_handoffs WHERE token_key=$1 AND expires_at>clock_timestamp() RETURNING payload',
      [key],
    )
  ).rows[0];
  if (!row) return;
  const data = open<{ value: string; project: string }>('live:' + key, row.payload);
  if (data.project === project) return data.value;
}

// Generate only an invitation. A preview fetch or an ignored DM must
// never start a metered browser or visit a merchant.
export async function createHandoff(url: string): Promise<string | undefined> {
  try {
    const target = destination(url);
    const settings = credentials();
    if (settings && target)
      return origin() + '/assist#' + (await issue('start', target.href, settings.project));
  } catch {
    // The caller can still provide the original merchant link.
  }
}

async function request(settings: Settings, path: string, body?: object) {
  const response = await fetch(api + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-BB-API-Key': settings.key, 'Content-Type': 'application/json', Accept: 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(path ? 4000 : 8000),
    cache: 'no-store',
    redirect: 'error',
  });
  if (!response.ok || (path && body)) {
    await response.body?.cancel().catch(() => {});
    if (!response.ok) throw Error();
    return;
  }
  if (!response.body || !/^application\/json\b/i.test(response.headers.get('content-type') ?? ''))
    throw Error();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let budget = 32768;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((budget -= value.byteLength) < 0) {
      await reader.cancel();
      throw Error();
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function trustedSocket(url: URL) {
  return (
    url.protocol === 'wss:' &&
    socketHosts.has(url.hostname) &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.hash
  );
}
function debugFrame(raw: string, session: string, settings: Settings) {
  const frame = new URL(raw);
  const wss = frame.searchParams.getAll('wss');
  if (wss.length !== 1) throw Error();
  const socket = new URL('wss://' + wss[0]);
  const visibleId = /^\/debug\/([a-f0-9-]{36})(?:\/|$)/i.exec(socket.pathname)?.[1];
  if (
    frame.origin !== 'https://www.browserbase.com' ||
    frame.username ||
    frame.password ||
    frame.hash ||
    frame.pathname !== '/devtools-fullscreen/inspector.html' ||
    !trustedSocket(socket) ||
    socket.pathname.startsWith('/v1/sessions/') ||
    (visibleId && visibleId !== session) ||
    socket.searchParams.getAll('sessionId').some((s) => s !== session) ||
    /api[-_]?key/i.test(decodeURIComponent(raw)) ||
    raw.includes(settings.key) ||
    wss[0].includes(settings.key)
  )
    throw Error();
  frame.searchParams.set('navbar', 'false');
  return frame.href;
}

async function release(settings: Settings, session: string) {
  await request(settings, '/' + id.parse(session), { status: 'REQUEST_RELEASE' });
}

export async function releaseHandoff(raw: string) {
  const settings = credentials();
  if (!settings) return;
  const session = await take('release', raw, settings.project);
  if (session) await release(settings, session);
}

// Free sessions end on CDP disconnect. Next's after() keeps the connection
// open only until the user leaves or the provider timeout fires. The
// independent Browserbase timeout also applies if the worker is interrupted.
function hold(browser: Browser, until: number) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      browser.off('disconnected', finish);
      resolve();
    };
    const timer = setTimeout(finish, Math.max(0, until - Date.now()));
    browser.once('disconnected', finish);
    if (!browser.isConnected()) finish();
  });
}

export async function redeemHandoff(raw: string, after: After) {
  const config = credentials();
  if (!config) return;
  const url = await take('start', raw, config.project);
  const target = url && destination(url);
  if (!target) return;
  let session: string | undefined;
  let browser: Browser | undefined;
  const expires = Date.now() + seconds * 1000;
  try {
    const created = await request(config, '', {
      projectId: config.project,
      region: 'us-west-2',
      timeout: seconds,
      keepAlive: false,
      proxies: false,
      browserSettings: {
        viewport: { width: 390, height: 720 },
        allowedDomains: [target.hostname],
        recordSession: false,
        logSession: false,
        solveCaptchas: false,
        verified: false,
        advancedStealth: false,
        ignoreCertificateErrors: false,
      },
    });
    if (created?.projectId !== config.project) throw Error();
    session = id.parse(created.id);
    const socket = new URL(created.connectUrl);
    if (
      created.region !== 'us-west-2' ||
      !['RUNNING', 'PENDING'].includes(created.status) ||
      created.keepAlive !== false ||
      created.contextId ||
      !trustedSocket(socket) ||
      !['/', '/v1/sessions/' + session].includes(socket.pathname) ||
      (socket.pathname === '/' &&
        !socket.searchParams.get('sessionId') &&
        !socket.searchParams.get('signingKey')) ||
      socket.searchParams.getAll('sessionId').some((s) => s !== session)
    )
      throw Error();
    const { chromium } = await import('playwright');
    const remote = (browser = await chromium.connectOverCDP(socket.href, { timeout: 8000 }));
    const [context] = remote.contexts();
    if (!context || remote.contexts().length !== 1 || context.pages().length > 1) throw Error();
    const page = context.pages()[0] ?? (await context.newPage());
    if (page.url() !== 'about:blank') throw Error();
    let handedOff = false;
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      void remote.close().catch(() => {});
    };
    // Browserbase's domain setting covers top-level navigation, including
    // subdomains. Narrow the browser to this exact HTTPS origin too. No
    // page content, submitted fields or keystrokes are read or forwarded.
    context.on('page', stop);
    context.on('serviceworker', stop);
    page.on('close', stop);
    page.on('framenavigated', (frame) => {
      const next = frame.url();
      if (next !== 'about:blank' && URL.parse(next)?.origin !== target.origin) stop();
    });
    await context.routeWebSocket('**/*', (ws) => ws.close());
    await context.route('**/*', (route) => {
      const req = route.request();
      const current = URL.parse(req.url());
      const ok =
        !stopped &&
        current?.origin === target.origin &&
        !current.username &&
        !current.password &&
        (handedOff ||
          (req.method() === 'GET' && (!req.isNavigationRequest() || current.href === target.href)));
      return (ok ? route.continue() : route.abort()).catch(stop);
    });
    const loaded = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 10000 });
    if (!loaded?.ok() || loaded.request().redirectedFrom() || page.url() !== target.href) throw Error();
    const debug = await request(config, '/' + session + '/debug?expiresIn=' + seconds);
    const pages = debug?.pages;
    if (!Array.isArray(pages) || pages.length !== 1 || pages[0]?.url !== target.href) throw Error();
    const frame = debugFrame(pages[0].debuggerFullscreenUrl, session, config);
    const handle = await issue('release', session, config.project);
    if (
      stopped ||
      !remote.isConnected() ||
      page.url() !== target.href ||
      !destination(target.href) ||
      credentials()?.project !== config.project ||
      Date.now() >= expires
    )
      throw Error();
    handedOff = true;
    after(async () => {
      await hold(remote, expires);
      await Promise.allSettled([remote.close(), releaseHandoff(handle)]);
    });
    return { target: target.href, frame, handle, remainingMs: expires - Date.now() };
  } catch {
    await Promise.allSettled([browser?.close(), session && release(config, session)]);
    if (destination(target.href)) return { target: target.href };
  }
}
