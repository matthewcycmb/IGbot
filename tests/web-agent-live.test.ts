import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { chromium, type Route } from 'playwright';
import { GET } from '../src/app/assist/route';
import { POST } from '../src/app/api/assist/route';
import { controlDb } from '../src/server/db';
import {
  createHandoff,
  redeemHandoff,
  releaseHandoff,
  openSnappyLive,
  snappyLiveAvailable,
} from '../src/server/web-agent-live';

const site = 'https://studio.ca/appointments';
const root = 'https://hugo.example.org';
const projectId = '228c1c19-3b96-4af5-9742-2c3343d386df';
const id = '8d9553cf-3fe6-4961-8770-a3e83ecc9382';
const frame =
  'https://www.browserbase.com/devtools-fullscreen/inspector.html?wss=connect.usw2.browserbase.com/debug/' +
  id +
  '/devtools/page/tab?debug=true';
const api = 'https://api.browserbase.com/v1/sessions';
const draft = {
  url: 'https://gosnappy.io/lineup/?force=true&storeId=5065',
  street: '2929 Barnet Hwy',
  fingerprint: 'b'.repeat(64),
  phone: '6045550100',
  party: '5',
  name: 'Sample Guest',
};

function fixture(t: TestContext, snappy = false) {
  const old = process.env;
  process.env = {
    NODE_ENV: 'test',
    APPROVED_SCOPE: 'bot',
    IGBOT_DIRECT_MESSAGES: '1',
    HUGO_WEB_ENABLED: '1',
    APP_SECRET: 'a'.repeat(32),
    APP_ORIGIN: root,
    DATABASE_URL: 'postgres://localhost/live_fixture_test',
    BROWSERBASE_PROJECT_ID: projectId,
    BROWSERBASE_API_KEY: 'offline-browser-fixture',
    HUGO_LIVE_VIEW_HOSTS: 'studio.ca, gosnappy.io',
  };
  t.after(() => {
    process.env = old;
  });
  const target = snappy ? draft.url : site;
  if (snappy) {
    process.env.HUGO_BIG_WAY_STORES = '5065';
    delete process.env.HUGO_LIVE_VIEW_HOSTS;
    // Keep this lifecycle suite independent of the separately tested DOM
    // adapter. No page interaction here can access a real waitlist.
    const mock = 'export const prepareSnappyLive = (page,...args) => page.prepare(...args)';
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (context.parentURL?.includes('web-agent-live.ts') && specifier.includes('snappy-browser'))
          return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mock) };
        return next(specifier, context);
      },
    });
    t.after(() => hooks.deregister());
  }
  const rows = new Map<string, Buffer>();
  t.mock.method(controlDb(), 'query', async (sql: string, [key, value]: [string, Buffer]) => {
    assert.match(key, /^[\w-]{43}$/);
    if (sql.includes('INSERT INTO bot_live_handoffs')) {
      assert.match(sql, /interval '5 minutes'/);
      rows.set(key, value);
      return { rowCount: 1 };
    }
    assert.match(
      sql,
      /^DELETE FROM bot_live_handoffs WHERE token_key=\$1 AND expires_at>clock_timestamp\(\) RETURNING payload/,
    );
    const payload = rows.get(key);
    rows.delete(key);
    return { rows: payload ? [{ payload }] : [] };
  });
  const state = {
    started: 0,
    released: 0,
    current: 'about:blank',
    connected: true,
    frame,
    redirected: false,
    debugPage: target,
    preparations: 0,
    confirm: undefined as (() => Promise<void>) | undefined,
  };
  let route: (r: Route) => Promise<void>;
  const page = Object.assign(new EventEmitter(), {
    url: () => state.current,
    prepare: async (values: typeof draft, current: () => Promise<boolean>, confirm: () => Promise<void>) => {
      assert.deepEqual(values, draft);
      assert.equal(state.current, 'about:blank');
      assert(await current());
      state.preparations++;
      state.current = values.url;
      state.confirm = confirm;
    },
    goto: async (url: string) => {
      assert.equal(url, site);
      state.current = url;
      return { ok: () => true, request: () => ({ redirectedFrom: () => (state.redirected ? {} : null) }) };
    },
  });
  const context = Object.assign(new EventEmitter(), {
    pages: () => [page],
    route: async (_s: string, handler: typeof route) => {
      route = handler;
    },
    routeWebSocket: async () => {},
  });
  const remote = Object.assign(new EventEmitter(), {
    contexts: () => [context],
    isConnected: () => state.connected,
    close: async () => {
      state.connected = false;
      remote.emit('disconnected');
    },
  });
  t.mock.method(chromium, 'connectOverCDP', async () => remote);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    if (url === api) {
      state.started++;
      const body = JSON.parse(String(init.body));
      assert.equal(body.keepAlive, false);
      assert.equal(body.proxies, false);
      assert.equal(body.timeout, 120);
      assert.deepEqual(body.browserSettings, {
        viewport: { width: 390, height: 720 },
        allowedDomains: snappy ? ['gosnappy.io', 'www.google.com', 'www.gstatic.com'] : ['studio.ca'],
        logSession: false,
        recordSession: false,
        solveCaptchas: false,
        verified: false,
        advancedStealth: false,
        ignoreCertificateErrors: false,
      });
      return Response.json({
        projectId,
        id,
        status: 'RUNNING',
        region: 'us-west-2',
        keepAlive: false,
        connectUrl: 'wss://connect.usw2.browserbase.com/?sessionId=' + id,
      });
    }
    if (url === api + '/' + id + '/debug?expiresIn=120')
      return Response.json({ pages: [{ url: state.debugPage, debuggerFullscreenUrl: state.frame }] });
    assert.equal(url, api + '/' + id);
    assert.deepEqual(JSON.parse(String(init.body)), { status: 'REQUEST_RELEASE' });
    state.released++;
    await remote.close();
    return Response.json({});
  });
  async function navigate(url: string) {
    let allowed = false;
    await route({
      request: () => ({ url: () => url, method: () => 'GET', isNavigationRequest: () => true }),
      continue: async () => {
        allowed = true;
      },
      abort: async () => {},
    } as unknown as Route);
    return allowed;
  }
  const tasks: Array<() => Promise<void>> = [];
  return {
    rows,
    state,
    tasks,
    navigate,
    start: (current: () => Promise<boolean>, values = draft, confirm = async () => {}) =>
      openSnappyLive(values, current, confirm, (cb) => {
        tasks.push(cb);
      }),
    redeem: (key: string) =>
      redeemHandoff(key, (cb) => {
        tasks.push(cb);
      }),
  };
}

async function invite() {
  const link = await createHandoff(site);
  assert.ok(link);
  assert.equal(link.split('#')[0], root + '/assist');
  const key = new URL(link).hash.slice(1);
  assert.match(key, /^[\w-]{43}$/);
  return key;
}

test('private Snappy sessions require an enabled exact branch, secure configuration and live approval', async (t) => {
  const { state, start, tasks, rows } = fixture(t, true);
  assert.equal(snappyLiveAvailable(), true);
  assert.equal(await createHandoff(draft.url), undefined);
  const env = process.env;
  for (const override of [
    { HUGO_SNAPPY_LIVE: '0' },
    { IGBOT_DIRECT_MESSAGES: '0' },
    { HUGO_WEB_ENABLED: '0' },
    { DEBUG: '1' },
    { PWDEBUG: '1' },
    { NODE_DEBUG: 'http' },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { APP_ORIGIN: 'http://localhost' },
    { APP_ORIGIN: root + '/extra' },
    { BROWSERBASE_API_KEY: '' },
    { BROWSERBASE_PROJECT_ID: 'not-a-project' },
  ]) {
    process.env = { ...env, ...override };
    assert.equal(snappyLiveAvailable(), false);
    assert.equal(await start(async () => true), undefined);
  }
  process.env = env;
  for (const change of [
    { url: draft.url + '&name=guest' },
    { url: site },
    { url: draft.url.replace('5065', '2979'), street: '4300 Kingsway' },
    { street: 'unverified' },
    { party: '11' },
    { party: '0' },
    { fingerprint: 'missing' },
    { phone: 'not a phone' },
  ])
    assert.equal(await start(async () => true, { ...draft, ...change }), undefined);
  assert.equal(await start(async () => false), undefined);
  assert.equal(
    await start(async () => {
      throw Error('offline');
    }),
    undefined,
  );
  assert.equal(state.started, 0);
  assert.equal(rows.size, 0);
  assert.equal(tasks.length, 0);
});

test('Snappy uses its own private page, no automatic confirmation and one-shot release', async (t) => {
  const { state, start, rows, tasks } = fixture(t, true);
  let confirmed = 0;
  const result = await start(
    async () => true,
    draft,
    async () => {
      confirmed++;
    },
  );
  assert.ok(result);
  assert.deepEqual(Object.keys(result).sort(), ['frame', 'handle', 'remainingMs']);
  assert.equal(state.preparations, 1);
  assert.equal(confirmed, 0);
  assert.equal(new URL(result.frame).searchParams.get('navbar'), 'false');
  assert.ok(result.remainingMs > 0 && result.remainingMs <= 120000);
  assert.equal(rows.size, 1);
  assert.equal(tasks.length, 1);
  for (const value of [draft.name, draft.phone, draft.fingerprint, draft.url]) {
    assert.ok(!JSON.stringify(result).includes(value));
    assert.ok(![...rows.values()][0].includes(value));
  }
  const waiting = tasks[0]();
  await state.confirm!();
  assert.equal(confirmed, 1);
  await Promise.all([releaseHandoff(result.handle), releaseHandoff(result.handle)]);
  await waiting;
  assert.equal(state.released, 1);
  assert.equal(state.connected, false);
  assert.equal(rows.size, 0);
});

test('End releases the browser immediately but waits for the verified receipt to be saved', async (t) => {
  const { state, start, tasks } = fixture(t, true);
  let save!: () => void;
  const saving = new Promise<void>((resolve) => {
    save = resolve;
  });
  const result = await start(
    async () => true,
    draft,
    () => saving,
  );
  assert.ok(result);
  let ended = false;
  const waiting = tasks[0]().then(() => {
    ended = true;
  });
  const receipt = state.confirm!();
  await releaseHandoff(result.handle);
  await nextTurn();
  assert.equal(state.released, 1);
  assert.equal(state.connected, false);
  assert.equal(ended, false);
  save();
  await Promise.all([receipt, waiting]);
  assert.equal(ended, true);
});

test('private Snappy control is withdrawn on revocation while the session is open', async (t) => {
  const { state, start, tasks, rows } = fixture(t, true);
  let allowed = true;
  assert.ok(await start(async () => allowed));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = tasks[0]();
  await nextTurn();
  assert(state.connected);
  allowed = false;
  t.mock.timers.tick(5000);
  await pending;
  assert.equal(rows.size, 0);
  assert.equal(state.released, 1);
  assert.equal(state.connected, false);
});

test('a stalled approval check cannot keep the Snappy page open', async (t) => {
  const { state, start, tasks, rows } = fixture(t, true);
  let stalled = false;
  assert.ok(await start(async () => (stalled ? new Promise<boolean>(() => {}) : true)));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  stalled = true;
  const pending = tasks[0]();
  t.mock.timers.tick(3000);
  await pending;
  assert.equal(state.connected, false);
  assert.equal(state.released, 1);
  assert.equal(rows.size, 0);
});

test('the Snappy deadline is measured from session creation, independent of provider disconnect', async (t) => {
  const { state, start, tasks, rows } = fixture(t, true);
  const time = Date.now();
  t.mock.method(Date, 'now', () => time);
  const live = await start(async () => true);
  assert.equal(live?.remainingMs, 120000);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = tasks[0]();
  await nextTurn();
  t.mock.timers.tick(120000);
  await pending;
  assert.equal(state.connected, false);
  assert.equal(state.released, 1);
  assert.equal(rows.size, 0);
});

test('no Snappy frame or fallback with details leaks on stale approval, changed page or foreign debugger', async (t) => {
  const { state, start, rows, tasks } = fixture(t, true);
  for (const change of [
    { current: 'https://evil.example/' },
    { debugPage: draft.url + '&telephone=' + draft.phone },
    { frame: frame.replace(id, projectId) },
    { frame: frame.replace('www.browserbase.com', 'evil.example') },
    {},
  ]) {
    Object.assign(state, { current: 'about:blank', debugPage: draft.url, connected: true, frame }, change);
    let count = 0;
    assert.equal(await start(async () => Object.keys(change).length > 0 || ++count <= 2), undefined);
    assert.equal(state.connected, false);
    assert.equal(state.released, state.started);
    assert.equal(tasks.length, 0);
    assert.equal(rows.size, 0);
  }
});

test('only approved public destinations get invitations, previews do not open a browser', async (t) => {
  const { rows, state, redeem } = fixture(t);
  for (const url of [
    'https://sub.studio.ca/book',
    'https://studio.ca.evil.ca/',
    site + '?email=user',
    site + '#private',
    site + '/cancel',
    'https://127.0.0.1/book',
    'open ' + site,
    'https://user@studio.ca/book',
  ])
    assert.equal(await createHandoff(url), undefined, url);
  assert.equal(rows.size, 0);
  const key = await invite();
  const res = GET();
  assert.match(res.headers.get('cache-control')!, /no-store/);
  assert.match(res.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
  const html = await res.text();
  assert(!html.includes(key) && !html.includes(site));
  assert(!rows.has(key));
  assert(![...rows.values()][0].includes(site));
  delete process.env.HUGO_LIVE_VIEW_HOSTS;
  assert.equal(await redeem(key), undefined);
  assert.equal(await createHandoff(site), undefined);
  assert.equal(state.started, 0);
});

test('one tap wins a race, origin confinement remains active until one-shot release', async (t) => {
  const { state, tasks, redeem, navigate, rows } = fixture(t);
  const key = await invite();
  const [first, replay] = await Promise.all([redeem(key), redeem(key)]);
  assert.equal(replay, undefined);
  assert.ok(first?.frame && first.handle);
  assert.equal(new URL(first.frame).searchParams.get('navbar'), 'false');
  assert.ok(first.remainingMs > 0 && first.remainingMs <= 120000);
  assert.equal(first.target, site);
  assert.equal(state.started, 1);
  assert.equal(tasks.length, 1);
  assert.equal(await navigate(site + '/more'), true);
  for (const url of [
    'https://sub.studio.ca/book',
    'http://studio.ca/',
    'https://evil.ca/',
    'https://studio.ca:444/',
  ])
    assert.equal(await navigate(url), false, url);
  const pending = tasks[0]();
  assert.equal(state.connected, true);
  await releaseHandoff(key);
  assert.equal(state.released, 0);
  assert.equal(await redeem(first.handle), undefined);
  await Promise.all([releaseHandoff(first.handle), releaseHandoff(first.handle)]);
  await pending;
  assert.equal(state.connected, false);
  assert.equal(state.released, 1);
  assert.equal(rows.size, 0);
});

test('after closes and releases a browser at the deadline even without a release request', async (t) => {
  const { state, tasks, redeem, rows } = fixture(t);
  const result = await redeem(await invite());
  assert.ok(result?.frame && state.connected);
  const later = Date.now() + 121_000;
  t.mock.method(Date, 'now', () => later);
  await tasks[0]();
  assert.equal(state.connected, false);
  assert.equal(state.released, 1);
  assert.equal(rows.size, 0);
});

test('expiry, navigation changes and untrusted live views can never expose a browser', async (t) => {
  const { state, tasks, redeem, rows } = fixture(t);
  const stale = await invite();
  rows.clear();
  assert.equal(await redeem(stale), undefined);
  for (const change of [
    { frame: frame.replace('www.browserbase.com', 'evil.ca') },
    { frame: frame.replace('connect.usw2.browserbase.com', 'evil.ca') },
    { frame: frame.replace(id, projectId) },
    { frame: frame + '&apiKey=private' },
    { debugPage: 'https://studio.ca/other' },
    { redirected: true },
  ]) {
    Object.assign(
      state,
      { frame, connected: true, current: 'about:blank', redirected: false, debugPage: site },
      change,
    );
    assert.deepEqual(await redeem(await invite()), { target: site });
    assert.equal(state.connected, false);
    assert.equal(state.released, state.started);
  }
  assert.equal(tasks.length, 0);
});

test('only a bounded same-origin POST can exchange the fragment', async (t) => {
  const { state, rows } = fixture(t);
  const key = await invite();
  const body = { action: 'start', token: key };
  const send = (value: object, origin = root) =>
    POST(
      new Request(root + '/api/assist', {
        method: 'POST',
        headers: { origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(value),
      }),
    );
  for (const response of [
    await send(body, 'https://evil.ca'),
    await send({ ...body, url: site }),
    await send({ ...body, token: 'a'.repeat(1000) }),
  ]) {
    assert.equal(response.status, 410);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert(!JSON.stringify(await response.json()).includes(key));
  }
  assert.equal(state.started, 0);
  assert.equal(rows.size, 1);
});

const chrome = ['/Applications/Google Chrome.app', '/opt/google/chrome/chrome'].some((p) => existsSync(p));
test(
  'offline phone viewport clears fragments and starts only on a tap',
  { skip: !chrome && !existsSync(chromium.executablePath()) },
  async (t) => {
    const browser = await chromium.launch({
      headless: true,
      channel: chrome ? 'chrome' : undefined,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      serviceWorkers: 'block',
    });
    const calls: string[] = [];
    const key = 'x'.repeat(43);
    await page.route('**/*', async (r) => {
      const req = r.request();
      if (req.url() === root + '/assist') {
        const res = GET();
        return r.fulfill({ headers: Object.fromEntries(res.headers), body: await res.text() });
      }
      if (req.url() === root + '/api/assist') {
        assert.equal(req.headers().origin, root);
        const body = req.postDataJSON();
        calls.push(body.action);
        assert.equal(body.token, body.action === 'start' ? key : 'y'.repeat(43));
        return r.fulfill({ json: { frame, handle: 'y'.repeat(43), target: site, remainingMs: 110000 } });
      }
      if (req.url() === frame) return r.fulfill({ contentType: 'text/html', body: '<p>Fixture</p>' });
      return r.abort();
    });
    page.setDefaultTimeout(3500);
    await page.goto(root + '/assist#' + key);
    assert.equal(page.url(), root + '/assist');
    assert.deepEqual(calls, []);
    await page.getByText('Open browser').tap();
    await page.frameLocator('iframe').getByText('Fixture').waitFor();
    assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
    assert.deepEqual(calls, ['start']);
    await page.getByText('End', { exact: true }).tap();
    await page.getByText('Browser closed').waitFor();
    await page.waitForLoadState('networkidle');
    assert.deepEqual(calls, ['start', 'release']);
  },
);

test('directory Live View is opt-in, pinned to exact official entry URLs and rechecked at redemption', async (t) => {
  const { state, redeem } = fixture(t);
  const { localBookingPlaces } = await import('../src/server/local-booking-places');
  assert.equal(await createHandoff(localBookingPlaces[0].website), undefined);
  process.env.HUGO_LOCAL_LIVE_VIEW = '1';
  for (const p of localBookingPlaces) {
    if (p.website === p.bookingUrl) {
      assert.equal(await createHandoff(p.website), undefined);
      continue;
    }
    const link = await createHandoff(p.website);
    assert(link, p.website);
    assert.equal(await createHandoff(p.website + 'other'), undefined);
    assert.equal(await createHandoff(p.bookingUrl), undefined);
    delete process.env.HUGO_LOCAL_LIVE_VIEW;
    assert.equal(await redeem(new URL(link).hash.slice(1)), undefined);
    process.env.HUGO_LOCAL_LIVE_VIEW = '1';
  }
  assert.equal(state.started, 0);
});

test('a reviewed guest checkout allows takeover at the exact entry point only and revokes pending links', async (t) => {
  const { state, redeem } = fixture(t);
  delete process.env.HUGO_LIVE_VIEW_HOSTS;
  process.env.HUGO_WEB_AGENT = '1';
  process.env.HUGO_CONCIERGE = '1';
  process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([
    {
      id: 'guest',
      name: 'Local Studio',
      area: 'Coquitlam',
      url: site,
      service: 'manicure',
      currency: 'CAD',
      durationMinutes: 30,
      timeZone: 'America/Vancouver',
      navigate: true,
      discoverSubmit: true,
    },
  ]);
  assert.equal(await createHandoff(site + '/account'), undefined);
  assert.equal(await createHandoff('https://other.studio.ca/appointments'), undefined);
  const key = await invite();
  delete process.env.HUGO_CONCIERGE_VENUES;
  assert.equal(await redeem(key), undefined);
  assert.equal(state.started, 0);
});
