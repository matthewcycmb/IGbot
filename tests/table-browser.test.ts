import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import type { ChromiumBrowser } from 'playwright';
import { BrowserCapacityError, tableBrowser } from '../src/server/table-browser';

const projectId = 'bb33d8b7-c66a-4a97-872b-65bf26f0abf3';
const id = '1282758f-be9e-4754-89ca-b728a052b92c';
const host = 'venue.example';
const api = 'https://api.browserbase.com/v1/sessions';
const config = {
  NODE_ENV: 'test' as const,
  IGBOT_TABLE_BROWSER: 'browserbase',
  BROWSERBASE_API_KEY: 'synthetic-test-key-only',
  BROWSERBASE_PROJECT_ID: projectId,
};
const created = {
  id,
  projectId,
  region: 'us-west-2',
  keepAlive: false,
  status: 'RUNNING',
  connectUrl: 'wss://connect.us-west-2.browserbase.com/?sessionId=' + id + '&apiKey=synthetic',
};

test('serverless Chrome is opt-in for Snappy only and never inherits the operator environment', async (t) => {
  const env = {
    NODE_ENV: 'test' as const,
    HUGO_CLOUD: '1',
    VERCEL: '1',
    HUGO_SNAPPY_BROWSER: 'serverless',
    SECRET: 'never-expose',
  };
  const pack = (await import('@sparticuz/chromium')).default;
  const path = t.mock.method(pack, 'executablePath', async () => '/tmp/test-chromium');
  const homes: string[] = [];
  let closed = 0;
  const injected = {
    async launch(options?: import('playwright').LaunchOptions) {
      assert.equal(options?.executablePath, '/tmp/test-chromium');
      assert.equal(options?.headless, true);
      assert.equal(options?.channel, undefined);
      assert(options?.args?.includes('--host-resolver-rules=MAP * ~NOTFOUND'));
      assert.doesNotMatch(
        options.args!.join(' '),
        /web-security|insecure-content|ignore-certificate|user-data-dir/,
      );
      assert.deepEqual(Object.keys(options.env!).sort(), [
        'FONTCONFIG_PATH',
        'HOME',
        'LD_LIBRARY_PATH',
        'TMPDIR',
      ]);
      const home = options.env!.HOME!;
      assert.equal(options.env!.TMPDIR, home);
      assert(existsSync(home));
      homes.push(home);
      if (homes.length === 2) throw Error('internal failure details');
      return {
        close: async () => {
          closed++;
        },
      } as unknown as ChromiumBrowser;
    },
    async connectOverCDP(): Promise<never> {
      throw Error('Unexpected remote session');
    },
  };
  assert.equal(tableBrowser(env, injected), undefined);
  for (const invalid of [
    { HUGO_CLOUD: '0' },
    { VERCEL: '0' },
    { HUGO_SNAPPY_BROWSER: '' },
    { HUGO_SNAPPY_BROWSER: 'unknown' },
    { ...config },
    { DEBUG: '*' },
    { NODE_DEBUG: 'child_process' },
    { PWDEBUG: '1' },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
  ])
    assert.equal(tableBrowser({ ...env, ...invalid }, injected, 'snappy'), undefined);
  const browser = tableBrowser(env, injected, 'snappy');
  assert.equal(browser?.binding, 'serverless/chromium-v1');
  assert(browser?.remote);
  await assert.rejects(browser.open('gosnappy.io.example'));
  assert.equal(path.mock.callCount(), 0);
  const session = await browser.open('gosnappy.io');
  await session.close();
  assert.equal(closed, 1);
  await assert.rejects(browser.open('gosnappy.io'), /^Error: Waitlist browser unavailable\.$/);
  assert.equal(path.mock.callCount(), 1);
  assert.equal(new Set(homes).size, 2);
  assert(!homes.some((home) => existsSync(home)));
});

test('remote browsing is opt-in, explicit and requires private, validated settings', () => {
  assert.equal(tableBrowser({ ...config, IGBOT_TABLE_BROWSER: '' })?.remote, false);
  for (const invalid of [
    { IGBOT_TABLE_BROWSER: 'unknown' },
    { BROWSERBASE_API_KEY: '' },
    { BROWSERBASE_PROJECT_ID: '' },
    { BROWSERBASE_PROJECT_ID: 'project' },
    { BROWSERBASE_API_KEY: 'key\nwith a newline' },
    { PWDEBUG: '1' },
    { DEBUG: '*' },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
  ])
    assert.equal(tableBrowser({ ...config, ...invalid }), undefined);
});

test('a busy remote browser reports capacity without leaking the upstream body or retrying', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ message: 'private-provider-data' }, { status: 429 }),
  );
  const engine = tableBrowser(config, {
    async connectOverCDP() {
      throw Error('Unexpected session');
    },
    async launch() {
      throw Error('Unexpected local fallback');
    },
  })!;
  await assert.rejects(
    engine.open(host),
    (e) => e instanceof BrowserCapacityError && e.message === 'Remote browser busy.',
  );
  assert.equal(request.mock.callCount(), 1);
});

test('one isolated session on the venue domain with no recordings, proxies, or challenge solving', async (t) => {
  const calls: { url: string; body: unknown }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    assert.equal(opts.redirect, 'error');
    assert(opts.signal instanceof AbortSignal);
    assert.equal(opts.method, 'POST');
    assert.equal(new Headers(opts.headers).get('x-bb-api-key'), config.BROWSERBASE_API_KEY);
    calls.push({ url, body: JSON.parse(String(opts.body)) });
    return Response.json(url === api ? created : {});
  });
  let disconnected = 0;
  const engine = tableBrowser(config, {
    async connectOverCDP(url) {
      assert.equal(url, created.connectUrl);
      return {
        close: async () => {
          disconnected++;
        },
      } as unknown as ChromiumBrowser;
    },
    async launch() {
      throw Error('Unexpected desktop launch');
    },
  });
  assert(engine?.remote);
  assert(!engine.binding.includes(config.BROWSERBASE_API_KEY));
  const session = await engine.open(host);
  await session.close();
  await session.close();
  assert.equal(disconnected, 1);
  assert.deepEqual(calls, [
    {
      url: api,
      body: {
        projectId,
        region: 'us-west-2',
        timeout: 60,
        keepAlive: false,
        proxies: false,
        browserSettings: {
          allowedDomains: [host],
          recordSession: false,
          logSession: false,
          solveCaptchas: false,
          verified: false,
          ignoreCertificateErrors: false,
        },
      },
    },
    { url: api + '/' + id, body: { status: 'REQUEST_RELEASE' } },
  ]);
});

test('reject wrong hosts, sessions and cloud settings, release failed connections and never retry locally', async (t) => {
  let response = { ...created },
    releases = 0,
    launches = 0,
    connects = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === api) return Response.json(response);
    assert.equal(url, api + '/' + id);
    releases++;
    return Response.json({});
  });
  const engine = tableBrowser(config, {
    async launch() {
      launches++;
      throw Error();
    },
    async connectOverCDP() {
      connects++;
      throw Error('private-session-token');
    },
  })!;
  await assert.rejects(engine.open('https://venue.example/path'));
  const bad = [
    { connectUrl: 'ws://connect.browserbase.com' },
    { connectUrl: 'wss://connect.browserbase.com.example/' },
    { connectUrl: 'wss://connect.browserbase.com:444/path' },
    { connectUrl: 'wss://secret@connect.browserbase.com/' },
    { connectUrl: 'wss://connect.browserbase.com/?sessionId=wrong' },
    { connectUrl: 'wss://connect.browserbase.com/?apiKey=synthetic' },
    { connectUrl: 'wss://127.0.0.1/' },
    { keepAlive: true },
    { region: 'eu-central-1' },
    { status: 'ERROR' },
  ];
  for (const invalid of bad) {
    response = { ...created, ...invalid };
    await assert.rejects(engine.open(host), /^Error: Remote browser unavailable\.$/);
  }
  assert.equal(connects, 0);
  assert.equal(releases, bad.length);
  response = { ...created };
  await assert.rejects(engine.open(host), /^Error: Remote browser unavailable\.$/);
  assert.equal(connects, 1);
  assert.equal(releases, bad.length + 1);
  assert.equal(launches, 0);
});

test('agent-desktop requires an explicit isolated machine and disallows diagnostics or weak TLS', () => {
  const selected = { NODE_ENV: 'test' as const, IGBOT_TABLE_BROWSER: 'agent-desktop' };
  assert.equal(tableBrowser(selected), undefined);
  const native = { ...selected, HUGO_ISOLATED_DESKTOP: '1' };
  const driver = tableBrowser(native);
  assert.equal(driver?.native, true);
  assert.equal(driver?.remote, false);
  assert.notEqual(driver?.binding, tableBrowser({ NODE_ENV: 'test' })?.binding);
  assert.notEqual(driver?.binding, tableBrowser(config)?.binding);
  for (const invalid of [
    { HUGO_ISOLATED_DESKTOP: 'true' },
    { DEBUG: '*' },
    { NODE_DEBUG: 'child_process' },
    { PWDEBUG: '1' },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { IGBOT_TABLE_BROWSER: 'agent-desktop+browserbase' },
  ]) {
    assert.equal(tableBrowser({ ...native, ...invalid }), undefined);
  }
});

test('hosted waitlists restrict the browser to Snappy and its verification resources', async (t) => {
  const calls: Record<string, any>[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    calls.push(JSON.parse(String(opts.body)));
    return Response.json(url === api ? created : {});
  });
  const browser = tableBrowser(
    { ...config, HUGO_CLOUD: '1' },
    {
      async connectOverCDP() {
        return { close: async () => {} } as unknown as ChromiumBrowser;
      },
      async launch() {
        throw Error('Unexpected local browser');
      },
    },
    'snappy',
  );
  assert(browser?.remote);
  await assert.rejects(browser.open('wrong.example'));
  assert.equal(calls.length, 0);
  const session = await browser.open('gosnappy.io');
  await session.close();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].browserSettings, {
    allowedDomains: ['gosnappy.io', 'www.google.com', 'www.gstatic.com'],
    recordSession: false,
    logSession: false,
    solveCaptchas: false,
    verified: false,
    ignoreCertificateErrors: false,
  });
});
