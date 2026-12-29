import assert from 'node:assert/strict';
import { Resolver } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import https, { type RequestOptions } from 'node:https';
import { Readable, Writable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { chromium } from 'playwright';
import { renderBookingPage } from '../src/server/web-agent-render';

const base = 'https://studio.ca/appointments';
const projectId = '228c1c19-3b96-4af5-9742-2c3343d386df';
const id = '8d9553cf-3fe6-4961-8770-a3e83ecc9382';
function setup(t: TestContext) {
  const old = process.env;
  process.env = {
    NODE_ENV: 'test',
    HUGO_WEB_AGENT: '1',
    HUGO_WEB_RENDER_HOSTS: 'studio.ca',
    BROWSERBASE_PROJECT_ID: projectId,
    BROWSERBASE_API_KEY: 'offline-browser-fixture',
  };
  t.after(() => {
    process.env = old;
  });
}
const scan = (raw: string) => renderBookingPage(new URL(raw), new AbortController().signal);
test('render requires an approved public page, public DNS, enabled agent and active signal', async (t) => {
  setup(t);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('no API'));
  const dns = t.mock.method(Resolver.prototype, 'resolve4', async () => ['127.0.0.1']);
  for (const url of [
    base + '?token=secret',
    base + '#secret',
    base + '/cancel',
    'https://studio.ca.evil.ca/',
    'https://sub.studio.ca/',
    'https://127.0.0.1/',
    'http://studio.ca/',
  ])
    assert.equal(await scan(url), undefined);
  assert.equal(await renderBookingPage(new URL(base), AbortSignal.abort()), undefined);
  process.env.HUGO_WEB_RENDER_HOSTS = '*.studio.ca';
  assert.equal(await scan('https://shop.studio.ca/'), undefined);
  process.env.HUGO_WEB_RENDER_HOSTS = 'studio.ca';
  delete process.env.HUGO_WEB_AGENT;
  assert.equal(await scan(base), undefined);
  assert.equal(dns.mock.callCount(), 0);
  process.env.HUGO_WEB_AGENT = '1';
  assert.equal(await scan(base), undefined);
  assert.equal(dns.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 0);
});
const chrome = ['/Applications/Google Chrome.app', '/opt/google/chrome/chrome'].some((p) => existsSync(p));
test(
  'offline Chromium renders public JS controls with no input, cookie, popup, off-site read or submission',
  { skip: !chrome && !existsSync(chromium.executablePath()) },
  async (t) => {
    const browser = await chromium.launch({
      headless: true,
      channel: chrome ? 'chrome' : undefined,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    });
    t.after(() => browser.close());
    setup(t);
    const reads: string[] = [];
    let releases = 0;
    t.mock.method(Resolver.prototype, 'resolve4', async () => ['93.184.216.34']);
    t.mock.method(chromium, 'connectOverCDP', async () => browser);
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      if (url.endsWith('/' + id)) {
        releases++;
        return Response.json({});
      }
      assert.deepEqual(JSON.parse(String(options.body)).browserSettings.allowedDomains, ['studio.ca']);
      return Response.json({
        projectId,
        id,
        status: 'RUNNING',
        keepAlive: false,
        region: 'us-west-2',
        connectUrl: 'wss://connect.usw2.browserbase.com/?sessionId=' + id,
      });
    });
    t.mock.method(https, 'request', (url: URL, opts: RequestOptions, reply: (r: Readable) => void) => {
      reads.push(url.href);
      assert.equal(opts.method, 'GET');
      assert.deepEqual(Object.keys(opts.headers ?? {}), ['Accept', 'User-Agent']);
      const doc = url.href === base;
      const content = doc
        ? '<main>Opening</main><script src="/assets/render.js"></script><script src="https://evil.ca/leak.js"></script>'
        : 'document.cookie="private=anything";window.open("/popup");' +
          'fetch("/services",{method:"POST"}).catch(()=>{});fetch("/services?token=secret").catch(()=>{});' +
          'document.querySelector("main").innerHTML=' +
          JSON.stringify(
            '<a href="/book">Book a class</a><a href="/redeem?token=secret">Other</a>' +
              '<form><label>Email address<input type="email" name="email" required value="guest@private.ca"></label>' +
              '<input type="hidden" value="private-token"><button>Reserve</button></form>' +
              '<p hidden>not-visible</p>',
          ) +
          '+document.cookie;';
      return new Writable({
        final(done) {
          reply(
            Object.assign(Readable.from([Buffer.from(content)]), {
              statusCode: 200,
              headers: {
                'content-type': doc ? 'text/html' : 'application/javascript',
                'set-cookie': ['private=other'],
              },
            }),
          );
          done();
        },
      });
    });
    const html = await scan(base);
    assert.deepEqual(reads, [base, 'https://studio.ca/assets/render.js']);
    assert.equal(releases, 1);
    assert.ok(html);
    assert.match(html, /href="https:\/\/studio.ca\/book"/);
    assert.match(html, /type="email".*required/);
    assert.match(html, /Email address/);
    assert.match(html, /Reserve/);
    assert.doesNotMatch(html, /anything|secret|private|not-visible|script|value=/);
  },
);
