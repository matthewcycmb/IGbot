import { expect, test, type Page, type Request } from '@playwright/test';
import { GET } from '../src/app/waitlist/live/route';

const origin = 'https://hugo.example';
const local = origin + '/waitlist/live';
const key = 'x_-'.repeat(14) + 'y';
const handle = 'r'.repeat(43);
const frame =
  'https://www.browserbase.com/devtools-fullscreen/inspector.html?wss=connect.usw2.browserbase.com/debug/session/devtools/page/tab&navbar=false';
const venue = { branch: 'Coquitlam', party: 5 };
const ready = { ...venue, state: 'ready', frame, handle, remainingMs: 110000 };
const fallback = { ...venue, state: 'fallback', url: 'https://gosnappy.io/lineup/?force=true&storeId=5065' };
const release = { action: 'release', token: handle };
const start = 'Open private browser';

test.use({
  serviceWorkers: 'block',
  hasTouch: true,
  viewport: { width: 375, height: 720 },
  channel: process.env.CHROME_CHANNEL || undefined,
});

// Serve the actual GET handler to an isolated browser. Intercept the entire
// context, including frames, navigations and any unexpected popup.
async function fixture(page: Page, ...results: unknown[]) {
  const calls: unknown[] = [];
  const outgoing: Request[] = [];
  await page.context().addCookies([{ name: 'device', value: 'fixture', url: origin, httpOnly: true }]);
  await page.context().route('**/*', async (route) => {
    const req = route.request();
    if (req.url() === local && req.method() === 'GET') {
      const response = GET();
      return route.fulfill({ headers: Object.fromEntries(response.headers), body: await response.text() });
    }
    if (req.url() === origin + '/favicon.ico') return route.fulfill({ status: 204 });
    if (req.url() === origin + '/api/waitlist/live' || req.url() === origin + '/api/assist') {
      const headers = await req.allHeaders();
      expect(req.method()).toBe('POST');
      expect(headers.origin).toBe(origin);
      expect(headers['content-type']).toBe('application/json');
      calls.push(req.postDataJSON());
      if (req.url().endsWith('/assist')) return route.fulfill({ status: 204 });
      expect(headers.cookie).toContain('device=fixture');
      const response = await results.shift();
      return response ? route.fulfill({ json: response }) : route.fulfill({ status: 410, body: '' });
    }
    outgoing.push(req);
    return route.fulfill({ contentType: 'text/html', body: '<p>Private browser fixture</p>' });
  });
  return { calls, outgoing };
}
const tap = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).tap();
const hide = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('pagehide')));

test('a live invitation is inert, stripped immediately and can open the local flow without redemption', async ({
  page,
}) => {
  const { calls, outgoing } = await fixture(page);
  const response = await page.goto(local + '#' + key);
  expect(response?.headers()['cache-control']).toContain('no-store');
  expect(response?.headers()['referrer-policy']).toBe('no-referrer');
  expect(response?.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  await expect(page).toHaveURL(local);
  await expect(page.getByRole('status')).toContainText('Browserbase in the US');
  await expect(page.getByRole('status')).toContainText('name, mobile number and party size');
  await expect(page.locator('a[href]')).toHaveCount(0);
  expect(await page.content()).not.toContain(key);
  await page.locator('#start').evaluate((el) => (el as HTMLButtonElement).click());
  await tap(page, 'Use my browser instead');
  await expect(page).toHaveURL(origin + '/waitlist#' + key);
  expect(calls).toEqual([]);
  expect(outgoing.map((r) => r.url())).toEqual([origin + '/waitlist']);
  expect(outgoing[0].headers().referer).toBeUndefined();
});

for (const remember of [false, true]) {
  test(
    'a new device gets one last-four check and browser memory is opt-in: ' + remember,
    async ({ page }) => {
      const { calls, outgoing } = await fixture(page, { state: 'verify' }, ready);
      await page.goto(local + '#' + key);
      await tap(page, start);
      const digits = page.getByLabel('Last 4 digits of your mobile number');
      const box = page.getByRole('checkbox', { name: 'Remember this browser for 30 days' });
      await expect(box).not.toBeChecked();
      await expect(page.getByRole('button', { name: 'Use my browser instead' })).toBeHidden();
      if (remember) await box.check();
      await digits.fill('001');
      await tap(page, 'Verify and open Snappy');
      expect(calls).toEqual([{ key }]);
      await digits.fill('0017');
      await tap(page, 'Verify and open Snappy');
      await expect(page.frameLocator('iframe').getByText('Private browser fixture')).toBeVisible();
      await expect(page.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin');
      await expect(page.locator('#session')).toContainText('Big Way Coquitlam · Party of 5');
      await expect(page.locator('#digits')).toHaveValue('');
      expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
      expect(outgoing.map((r) => r.url())).toEqual([frame]);
      expect(outgoing[0].headers().referer).toBeUndefined();
      expect(calls).toEqual([{ key }, { key, digits: '0017', remember }]);
      // An unrelated window cannot close the session.
      await page.evaluate(() => window.postMessage('browserbase-disconnected', '*'));
      if (remember) await hide(page);
      else await tap(page, 'End');
      await expect(page.locator('iframe')).toHaveCount(0);
      await expect(page.getByRole('status')).toContainText(/check your texts for confirmation/i);
      await hide(page);
      await expect.poll(() => calls).toEqual([{ key }, { key, digits: '0017', remember }, release]);
    },
  );
}

test('a remembered device skips digits and the frame closes after at most two minutes', async ({ page }) => {
  await page.clock.install();
  const { calls } = await fixture(page, { ...ready, remainingMs: 600000 });
  await page.goto(local + '#' + key);
  await tap(page, start);
  await expect(page.locator('iframe')).toBeVisible();
  await expect(page.locator('time')).toHaveText('2:00');
  await page.clock.fastForward(120001);
  await expect(page.getByRole('heading', { name: 'Browser closed' })).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect.poll(() => calls).toEqual([{ key }, release]);
});

test('only the matching blank form can open on fallback, after a separate tap', async ({ page }) => {
  const { calls, outgoing } = await fixture(page, fallback);
  await page.goto(local + '#' + key);
  await tap(page, start);
  const link = page.getByRole('link', { name: 'Open blank form on Snappy' });
  await expect(link).toHaveAttribute('href', fallback.url);
  await expect(page.getByRole('status')).toContainText('select 5');
  expect(outgoing).toHaveLength(0);
  await link.tap();
  await expect(page).toHaveURL(fallback.url);
  expect(calls).toEqual([{ key }]);
  expect(outgoing.map((r) => r.url())).toEqual([fallback.url]);
  expect(outgoing[0].headers().referer).toBeUndefined();
});

test('a native-only fallback key is private and usable only after a separate tap', async ({ page }) => {
  const nativeKey = 'n'.repeat(43);
  const { calls, outgoing } = await fixture(page, { ...fallback, nativeKey });
  await page.goto(local + '#' + key);
  await tap(page, start);
  await expect(page.getByRole('link')).toHaveAttribute('href', fallback.url);
  expect(await page.content()).not.toContain(nativeKey);
  expect(outgoing).toHaveLength(0);
  await tap(page, 'Prefill in my browser');
  await expect(page).toHaveURL(origin + '/waitlist#' + nativeKey);
  expect(outgoing.map((r) => r.url())).toEqual([origin + '/waitlist']);
  expect(outgoing[0].headers().referer).toBeUndefined();
  expect(calls).toEqual([{ key }]);
});

test('invalid, expired or failed checks never display details or allow another attempt', async ({ page }) => {
  const { calls, outgoing } = await fixture(page, { state: 'verify' }, null);
  await page.goto(local + '#short');
  const closed = page.getByRole('heading', { name: 'This link is closed' });
  await expect(closed).toBeVisible();
  expect(calls).toEqual([]);
  await page.goto('about:blank');
  await page.goto(local + '#' + key);
  await tap(page, start);
  await page.getByLabel('Last 4 digits of your mobile number').fill('0024');
  await tap(page, 'Verify and open Snappy');
  await expect(closed).toBeVisible();
  await expect(page.locator('#digits')).toHaveValue('');
  await expect(page.getByRole('button')).toHaveCount(0);
  expect(calls).toEqual([{ key }, { key, digits: '0024', remember: false }]);
  expect(outgoing).toHaveLength(0);
});

test('unsafe inspector and blank form responses cannot open a frame or navigate', async ({ page }) => {
  const bad = [
    { ...ready, frame: frame.replace('www.browserbase.com', 'www.browserbase.com.example') },
    { ...ready, frame: frame.replace('inspector.html', 'other.html') },
    { ...ready, frame: frame.replace('connect.usw2.browserbase.com', 'connect.example') },
    { ...ready, frame: frame + '&wss=evil.example' },
    { ...ready, remainingMs: 0 },
    { ...fallback, url: fallback.url.replace('gosnappy.io', 'gosnappy.io.example') },
    { ...fallback, url: fallback.url + '&name=private' },
    { ...fallback, branch: 'UBC' },
  ];
  const { calls, outgoing } = await fixture(page, ...bad);
  for (const _ of bad) {
    await page.goto('about:blank');
    await page.goto(local + '#' + key);
    await tap(page, start);
    await expect(page.getByRole('heading', { name: 'This link is closed' })).toBeVisible();
    await expect(page.locator('iframe, a[href]')).toHaveCount(0);
  }
  expect(outgoing).toHaveLength(0);
  await expect
    .poll(() => calls)
    .toEqual(bad.flatMap((r) => (r.state === 'ready' ? [{ key }, release] : [{ key }])));
});

test('leaving while a browser is starting cannot reopen the page on a late response', async ({ page }) => {
  const pending = Promise.withResolvers<typeof ready>();
  const { calls, outgoing } = await fixture(page, pending.promise);
  await page.goto(local + '#' + key);
  await tap(page, start);
  await expect.poll(() => calls).toEqual([{ key }]);
  await hide(page);
  pending.resolve(ready);
  await expect(page.getByRole('heading', { name: 'This link is closed' })).toBeVisible();
  await expect(page.locator('iframe, a[href]')).toHaveCount(0);
  expect(outgoing).toHaveLength(0);
});
