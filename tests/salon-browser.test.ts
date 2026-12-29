import assert from 'node:assert/strict';
import { Resolver } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import https, { type RequestOptions } from 'node:https';
import { Readable, Writable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { chromium, type BrowserContextOptions, type Page } from 'playwright';
import { bookSalonSlot, findSalonSlots, salonBrowserReady } from '../src/server/salon-browser';

const venue = {
  id: 'test-cuts',
  name: 'Test Cuts',
  area: 'Vancouver',
  url: 'https://fixture-hair.ca/book',
  durationMinutes: 30,
  currency: 'CAD' as const,
  timeZone: 'America/Vancouver',
};
const window = { from: '2099-01-02T20:00:00.000Z', until: '2099-01-03T00:00:00.000Z' };
const slot = { id: 'abc', start: '2099-01-02T22:00:00.000Z', priceCents: 3500 };
const contact = { name: 'Lee Wilson', phone: '+16045550199' };
const header = '<h1>Test Cuts, Vancouver · Haircut · 2099-01-02 · 30 min · America/Vancouver</h1>';
const form =
  header +
  `
<p>Pay at the salon. No deposit, booking fee, cancellation fee or no-show fee.</p>
<form method="post" action="/book">
<fieldset>
<label><input type="radio" name="slot" value="abc"><time datetime="2099-01-02T15:00:00-07:00">3:00 PM</time> · CAD $35.00</label>
<label><input type="radio" name="slot" value="def"><time datetime="2099-01-02T17:00:00-07:00">17:00</time> · CAD $40.00</label>
</fieldset>
<label>Name <input name="name" required></label>
<label>Phone <input type="tel" name="phone" required></label>
<button type="submit">Book haircut</button>
</form>`;
const projectId = '228c1c19-3b96-4af5-9742-2c3343d386df';
const id = '8d9553cf-3fe6-4961-8770-a3e83ecc9382';
const api = 'https://api.browserbase.com/v1/sessions';
const stagehand = 'https://api.stagehand.browserbase.com/v1/sessions/';
function configure(t: TestContext) {
  const settings = {
    BROWSERBASE_PROJECT_ID: projectId,
    BROWSERBASE_API_KEY: 'test-browserbase-key-only',
    HUGO_WEB_ENABLED: '1',
    HUGO_SALON_VENUES: JSON.stringify([venue]),
    HUGO_SALON_STAGEHAND: '1',
    HUGO_SNAPPY_BROWSER: 'serverless',
    HUGO_CLOUD: '1',
    VERCEL: '1',
    IGBOT_TABLE_BROWSER: '',
    DEBUG: '',
    PWDEBUG: '',
    NODE_DEBUG: '',
    NODE_TLS_REJECT_UNAUTHORIZED: '1',
  };
  const old = { ...process.env };
  Object.assign(process.env, settings);
  t.after(() => {
    for (const k of Object.keys(settings)) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  });
}

test('salon access requires a complete browser configuration and the exact approved merchant', async (t) => {
  configure(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw Error();
  });
  const dns = t.mock.method(Resolver.prototype, 'resolve4', async () => {
    throw Error();
  });
  assert.equal(salonBrowserReady(), true);
  for (const fake of [
    { ...venue, url: venue.url + '/other' },
    { ...venue, id: 'another' },
    { ...venue, currency: 'USD' as const },
    {
      ...venue,
      square: { locationId: 'abc', serviceVariationId: 'abc', teamMemberId: 'abc', noDeposit: true as const },
    },
  ]) {
    await assert.rejects(findSalonSlots(fake, window));
    assert.deepEqual(await bookSalonSlot(fake, slot, contact, async () => true), { status: 'failed' });
  }
  assert.deepEqual(await bookSalonSlot(venue, slot, { ...contact, phone: 'not a phone' }, async () => true), {
    status: 'failed',
  });
  delete process.env.BROWSERBASE_API_KEY;
  assert.equal(salonBrowserReady(), false);
  await assert.rejects(findSalonSlots(venue, window));
  assert.equal(fetch.mock.callCount() + dns.mock.callCount(), 0);
});

const chrome = ['/Applications/Google Chrome.app', '/opt/google/chrome/chrome'].some((p) => existsSync(p));
test(
  'salon offline Chrome runs discovery, Stagehand extraction, guarded click, and verified receipt',
  {
    skip: (!chrome && !existsSync(chromium.executablePath())) || !!process.env.DEBUG,
  },
  async (t) => {
    configure(t);
    let html = form,
      wrongReceipt = false;
    const seen: string[] = [];
    const posts: URLSearchParams[] = [];
    let guesses = [{ index: 1, time: '15:00', priceCents: 3500 }];
    let extractionUnavailable = false;
    const prompts: string[] = [];
    let starts = 0,
      releases = 0,
      clicks = 0,
      claims = 0;
    let privateAddress = false;
    t.mock.method(Resolver.prototype, 'resolve4', async () => [
      privateAddress ? '127.0.0.1' : '93.184.216.34',
    ]);
    t.mock.method(https, 'request', (url: URL, options: RequestOptions, respond: (res: Readable) => void) => {
      let body = '';
      return new Writable({
        write(chunk, _, done) {
          body += chunk.toString();
          done();
        },
        final(done) {
          let data = html;
          if (options.method === 'POST') {
            const received = new URLSearchParams(body);
            posts.push(received);
            assert.equal(url.href, venue.url);
            assert.equal(
              (options.headers as Record<string, string>)['Idempotency-Key'],
              received.get('request_id'),
            );
            data =
              '<h1>Confirmed test-cuts haircut abc ' +
              slot.start +
              ' 30 CAD ' +
              (wrongReceipt ? '4500' : '3500') +
              ' ' +
              received.get('request_id') +
              '</h1><output>HAIR-72</output>';
          } else {
            assert.equal(options.method, 'GET');
            assert.equal(url.href, venue.url + '?date=2099-01-02');
          }
          respond(
            Object.assign(Readable.from([Buffer.from(data)]), {
              statusCode: 200,
              headers: { 'content-type': 'text/html' },
            }),
          );
          done();
        },
      });
    });
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(init.method, 'POST');
      assert.equal(init.redirect, 'error');
      assert.equal(new Headers(init.headers).get('x-bb-api-key'), 'test-browserbase-key-only');
      const body = init.body && JSON.parse(String(init.body));
      if (url === api) {
        starts++;
        assert.deepEqual(body.browserSettings.allowedDomains, ['fixture-hair.ca']);
        return Response.json({
          id,
          projectId,
          region: 'us-west-2',
          status: 'RUNNING',
          keepAlive: false,
          connectUrl: 'wss://connect.usw2.browserbase.com/?signingKey=synthetic',
        });
      }
      if (url === api + '/' + id) {
        releases++;
        return Response.json({});
      }
      assert(url.startsWith(stagehand));
      seen.push(url.slice(stagehand.length));
      prompts.push(String(init.body));
      if (url === stagehand + 'start') {
        assert.equal(body.browserbaseSessionID, id);
        return Response.json({ success: true, data: { sessionId: id, available: true } });
      }
      if (url === stagehand + id + '/extract') {
        assert(body.frameId);
        assert.equal(body.options.selector, 'fieldset');
        assert.equal(body.options.screenshot, false);
        if (extractionUnavailable) return Response.json({ success: false }, { status: 429 });
        return Response.json({ success: true, data: { result: { slots: guesses } } });
      }
      assert.equal(url, stagehand + id + '/end');
      return Response.json({ success: true });
    });
    // Only the cloud connection and DNS/TLS boundaries are replaced. Chromium
    // performs the actual label reads, form interactions and offline POST.
    const browser = await chromium.launch({
      channel: chrome ? 'chrome' : undefined,
      headless: true,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    });
    t.after(() => browser.close());
    const submissions: string[] = [];
    t.mock.method(chromium, 'connectOverCDP', async () => {
      let page: Page;
      return {
        async newPage(opts: BrowserContextOptions) {
          assert.equal(opts.offline, true);
          assert.equal(opts.javaScriptEnabled, false);
          page = await browser.newPage(opts);
          page.on('request', (r) => {
            if (r.method() === 'POST') {
              clicks++;
              submissions.push(r.postData() ?? '');
            }
          });
          return page;
        },
        async close() {
          await page?.context().close();
        },
      };
    });
    const claim = async () => {
      claims++;
      return true;
    };
    assert.deepEqual(await findSalonSlots(venue, window), [slot]);
    assert.equal(starts, 1);
    assert.deepEqual(seen, []);
    assert.equal(clicks + posts.length, 0);
    html = form.replace(/<time [^>]+>([^<]+)<\/time>/g, '$1');
    assert.deepEqual(await findSalonSlots(venue, window), [slot]);
    assert.deepEqual(seen, ['start', id + '/extract', id + '/end']);
    guesses = [
      { index: 1, time: '15:00', priceCents: 500 },
      { index: 1, time: '16:00', priceCents: 3500 },
    ];
    assert.deepEqual(await findSalonSlots(venue, window), []);
    extractionUnavailable = true;
    await assert.rejects(findSalonSlots(venue, window));
    assert.deepEqual(seen.slice(-3), ['start', id + '/extract', id + '/end']);
    process.env.HUGO_SALON_STAGEHAND = '0';
    assert.deepEqual(await findSalonSlots(venue, window), []);
    assert.equal(seen.length, 9);
    assert.deepEqual(await bookSalonSlot(venue, slot, contact, async () => false), { status: 'failed' });
    assert.equal(clicks, 1);
    for (html of [
      form.replace('35.00', '36.00'),
      form.replace('3:00 PM', '4:00 PM'),
      form.replace('Vancouver', 'Another place'),
      form.replace('No deposit', 'Deposit'),
      form.replace('action="/book"', 'action="https://other.example/book"'),
      form.replace('<button', '<input name="payment"><button'),
      form.replace('value="def"', 'value="abc"'),
      form.replace('value="abc"', 'value="abc" disabled'),
    ]) {
      assert.match((await bookSalonSlot(venue, slot, contact, claim)).status, /^(?:failed|unavailable)$/);
    }
    assert.equal(clicks, 1);
    assert.equal(posts.length + claims, 0);
    html = form;
    assert.deepEqual(await bookSalonSlot(venue, slot, contact, claim), {
      status: 'confirmed',
      reference: 'HAIR-72',
    });
    assert.equal(claims, 1);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].get('phone'), contact.phone);
    assert.equal(posts[0].get('name'), contact.name);
    assert.equal(posts[0].get('slot'), slot.id);
    wrongReceipt = true;
    assert.deepEqual(await bookSalonSlot(venue, slot, contact, claim), { status: 'uncertain' });
    assert.equal(posts.length, 2);
    assert.equal(claims, 2);
    assert.equal(clicks, 3);
    assert.equal(seen.length, 9);
    assert.doesNotMatch([...prompts, ...submissions].join(' '), /Lee|6045550199/);
    privateAddress = true;
    await assert.rejects(findSalonSlots(venue, window));
    assert.equal(starts, releases);
  },
);
