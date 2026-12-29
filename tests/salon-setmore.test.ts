import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { chromium, type BrowserContextOptions, type Page } from 'playwright';
import { setmoreShop, publicHaircutSlots } from '../src/server/salon-setmore';

const chrome = ['/Applications/Google Chrome.app', '/opt/google/chrome/chrome'].some((p) => existsSync(p));
test(
  'public Setmore calendar reads a matching Alex slot without following its link',
  {
    skip: (!chrome && !existsSync(chromium.executablePath())) || !!process.env.DEBUG,
  },
  async (t) => {
    const id = '1282758f-be9e-4754-89ca-b728a052b92c';
    const env = {
      HUGO_WEB_ENABLED: '1',
      BROWSERBASE_API_KEY: 'fixture-browserbase-key',
      BROWSERBASE_PROJECT_ID: id,
    };
    const old = { ...process.env };
    Object.assign(process.env, env);
    t.after(() => {
      for (const key of Object.keys(env)) {
        if (old[key] === undefined) delete process.env[key];
        else process.env[key] = old[key];
      }
    });
    const browser = await chromium.launch({
      channel: chrome ? 'chrome' : undefined,
      headless: true,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    });
    t.after(() => browser.close());
    const window = { from: '2099-01-02T19:00:00Z', until: '2099-01-03T00:00:00Z' };
    const start = '2099-01-02T22:00:00.000Z';
    const stamp = String(Date.parse(start));
    const link = setmoreShop.url
      .replace('time-slot', 'user-details')
      .replace('&staffSelected=true', '&slot=' + stamp + '&staffSelected=true&customer=');
    const day = new Date(start).toLocaleDateString('en-GB', {
      timeZone: setmoreShop.timeZone,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });
    const fixture = `<h1>100 stars Barber shop & Salon</h1>
 <p>#403-100 schoolhouse st Coquitlam, British Columbia</p>
 <div>Hair Cut With Alex $27.50 Total to pay $27.50</div>
 <table><tr><td data-day="2099-01-02"><button type="button" onclick="this.parentElement.setAttribute('aria-selected','true')">2</button></td></tr></table>
 <p>${day}</p><a data-component="button-link" href="${link}">3:00 PM</a>`;
    let html = fixture;
    const requests: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      if (url === 'https://api.browserbase.com/v1/sessions/' + id) return Response.json({});
      assert.equal(url, 'https://api.browserbase.com/v1/sessions');
      assert.deepEqual(JSON.parse(String(init.body)).browserSettings.allowedDomains, ['setmore.com']);
      return Response.json({
        id,
        projectId: id,
        status: 'RUNNING',
        keepAlive: false,
        region: 'us-west-2',
        connectUrl: 'wss://connect.browserbase.com/?sessionId=' + id,
      });
    });
    t.mock.method(chromium, 'connectOverCDP', async () => {
      let page: Page;
      return {
        async newPage(opts: BrowserContextOptions) {
          page = await browser.newPage({ ...opts, offline: true });
          page.on('request', (r) => requests.push(r.method() + ' ' + r.url()));
          await page.route(setmoreShop.url, (route) =>
            route.fulfill({ contentType: 'text/html', body: html }),
          );
          return page;
        },
        async close() {
          await page?.context().close();
        },
      };
    });
    assert.deepEqual(await publicHaircutSlots(window), [{ id: stamp, start, priceCents: 2750 }]);
    for (html of [
      fixture.replace('With Alex', 'With Sam'),
      fixture.replace('pay $27', 'pay $28'),
      fixture.replace('3:00 PM', '4:00 PM'),
      fixture.replace('Coquitlam', 'Another'),
      fixture.replace('staff=r2', 'staff=r3'),
    ]) {
      await assert.rejects(publicHaircutSlots(window));
    }
    assert.deepEqual(requests, Array(6).fill('GET ' + setmoreShop.url));
  },
);
