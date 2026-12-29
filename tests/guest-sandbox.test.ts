import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright';
import { GET, POST } from '../src/app/guest/[shop]/[step]/route';
import { confirmation, listing, readBookingForm, rehearseBooking } from '../src/server/concierge-browser';
import { discoverGuest, guestRequestURL } from '../src/server/guest-discovery';
import { navigateBooking } from '../src/server/web-agent';

const base = 'https://hugo-instagram.vercel.app/guest/';
const context = (shop: string, step: string) => ({ params: Promise.resolve({ shop, step }) });
const date = '2099-07-01';
const guest = { name: 'Hugo Tester', phone: '+12025550148' };
const get = (shop: string, step: string, query = '') =>
  GET(new Request(base + shop + '/' + step + query), context(shop, step));
const post = (shop: string, body: URLSearchParams, key = randomUUID().toString(), step = 'book') =>
  POST(
    new Request(base + shop + '/' + step, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body,
    }),
    context(shop, step),
  );

test('practice merchants reject unrecognized routes, invalid inventory and any other contact', async () => {
  const body = new URLSearchParams({ ...guest, date, slot: '15:00' });
  for (const shop of ['other', 'constructor', '__proto__']) {
    assert.equal((await get(shop, 'services')).status, 404);
    assert.equal((await post(shop, body)).status, 404);
  }
  assert.equal((await get('cedar', 'book')).status, 404);
  assert.equal((await post('cedar', body, randomUUID(), 'slots')).status, 404);
  for (const query of ['?date=b', '?date=2099-02-29', '?date=a&date=b', '?date=' + date + '&party_size=1'])
    assert.equal((await get('cedar', 'slots', query)).status, 400);
  assert.equal((await get('birch', 'slots', '?date=' + date + '&party_size=9')).status, 400);
  assert.equal((await post('cedar', body, '')).status, 400);
  assert.equal((await post('fern', body)).status, 400);
  for (const [field, value] of [
    ['name', 'Other Person'],
    ['phone', '+12025550149'],
    ['date', '2099-02-29'],
    ['slot', '15:30'],
    ['email', 'other@example.com'],
    ['name', 'X'.repeat(513)],
  ]) {
    const invalid = new URLSearchParams(body);
    invalid.set(field, value);
    const response = await post('cedar', invalid);
    assert.equal(response.status, 400);
    assert.equal(await response.text(), '');
  }
  body.append('name', 'Other Person');
  assert.equal((await post('cedar', body)).status, 400);
});

const chrome = ['/Applications/Google Chrome.app', '/opt/google/chrome/chrome'].some((p) => existsSync(p));
test(
  'the three practice merchants publish navigable slots and verifiable idempotent receipts in offline Chrome',
  { skip: (!chrome && !existsSync(chromium.executablePath())) || !!process.env.DEBUG },
  async (t) => {
    const env = process.env;
    t.after(() => {
      process.env = env;
    });
    process.env = { ...env, HUGO_WEB_AGENT: '1', HUGO_WEB_ENABLED: '1' };
    const browser = await chromium.launch({
      channel: chrome ? 'chrome' : undefined,
      headless: true,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    });
    t.after(() => browser.close());
    const references = new Set<string>();
    for (const [id, name, service, durationMinutes, party, priceCents, type] of [
      ['cedar', 'Cedar Studio', 'haircut', 30, undefined, 2500, 'select-one'],
      ['birch', 'Birch Bistro', 'table', 60, 4, 0, 'radio'],
      ['fern', 'Fern Cycles', 'bike repair', 45, undefined, 3500, 'submit'],
    ] as const) {
      const url = base + id + '/services';
      const submitUrl = base + id + '/book';
      const services = await (await get(id, 'services')).text();
      const request =
        'hugo book me a ' + service + (party ? ' for 4 tomorrow evening ' : ' tomorrow afternoon ') + url;
      assert.equal(guestRequestURL(request), url);
      const venue = await discoverGuest(url, async (page) => {
        assert.equal(page.href, url);
        return services;
      });
      assert(venue);
      assert.match(venue.id, /^guest-/);
      assert.deepEqual(venue, {
        id: venue.id,
        name,
        service,
        durationMinutes,
        url,
        submitUrl,
        navigate: true,
        area: 'Vancouver',
        currency: 'CAD',
        timeZone: 'America/Vancouver',
      });
      const pageUrl = base + id + '/slots';
      const result = await navigateBooking(new URL(url), {
        goal: 'availability',
        service,
        target: submitUrl,
        read: async (link) => {
          assert([url, pageUrl].includes(link.href));
          return link.href === url ? services : (await get(id, 'slots')).text();
        },
        render: async () => assert.fail('Unexpected rendering'),
      });
      assert.equal(result?.url.href, pageUrl);
      const query = '?date=' + date + (party ? '&party_size=' + party : '');
      const html = await (await get(id, 'slots', query)).text();
      const page = await browser.newPage({
        offline: true,
        serviceWorkers: 'block',
        javaScriptEnabled: false,
      });
      await page.route('**/*', (route) =>
        route.request().url() === pageUrl + query
          ? route.fulfill({ body: html, contentType: 'text/html' })
          : route.abort(),
      );
      await page.goto(pageUrl + query);
      const view = await page.evaluate(readBookingForm, submitUrl);
      await page.close();
      const availability = listing(view, venue, date, party, pageUrl, submitUrl);
      assert.equal(availability.controls.slot.type, type);
      assert.equal(availability.slots.length, 2);
      for (const { slot } of availability.slots) {
        assert.equal(slot.priceCents, priceCents);
        const rehearsal = rehearseBooking(view, availability, slot);
        assert(rehearsal);
        const { body, controls } = rehearsal;
        body.set(controls.name.name, guest.name);
        body.set(controls.phone.name, guest.phone);
        const key = randomUUID();
        const receipt = await (await post(id, body, key)).text();
        assert.equal(await (await post(id, body, key)).text(), receipt);
        assert.match(receipt, /Practice only/);
        assert.match(receipt, /data-hugo-practice="v1"/);
        assert(!receipt.includes(guest.phone) && !receipt.includes(guest.name));
        const reference = confirmation(receipt, venue, slot, party, guest);
        assert.match(reference, /^HX[A-F0-9]{20}$/);
        assert.throws(() =>
          confirmation(receipt.replace('data-hugo-practice="v1"', ''), venue, slot, party, guest),
        );
        assert.throws(() => confirmation(receipt.replace(reference, 'R123'), venue, slot, party, guest));
        const other = {
          ...venue,
          url: 'https://different.ca/services',
          submitUrl: 'https://different.ca/book',
        };
        assert.throws(() => confirmation(receipt, other, slot, party, guest));
        references.add(reference);
      }
    }
    assert.equal(references.size, 6);
  },
);
