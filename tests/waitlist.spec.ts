import { expect, test, type Page, type Request } from '@playwright/test';

const key = 'w'.repeat(43);
const digits = '0100';
const branchURL = 'https://gosnappy.io/lineup/?force=true&storeId=5065';
const details = { branch: 'Coquitlam', party: 5, url: branchURL, name: 'sample', prefix: '604555' };
const prefill = /Open prefilled form/i;

test.use({ serviceWorkers: 'block' });

// Catch popups as well as same-tab navigation. The only real network request
// is the local page itself. No click can reach Snappy or submit a signup.
async function fixture(page: Page, baseURL: string, result: typeof details | null = details) {
  const local = new URL('/waitlist', baseURL).href;
  const calls: unknown[] = [];
  const outgoing: Request[] = [];
  await page.context().route('**/*', async (route) => {
    const request = route.request();
    if (request.url() === local && request.method() === 'GET' && request.isNavigationRequest())
      return route.continue();
    if (request.url() === local && request.method() === 'POST') {
      calls.push(request.postDataJSON());
      return result ? route.fulfill({ json: result }) : route.fulfill({ status: 410, body: '' });
    }
    if (request.url() === new URL('/favicon.ico', local).href) return route.fulfill({ status: 204 });
    outgoing.push(request);
    return route.fulfill({ contentType: 'text/html', body: '<h1>Mock waitlist</h1>' });
  });
  return { local, calls, outgoing };
}

async function verify(page: Page) {
  await page.locator('input:visible').fill(digits);
  await page.getByRole('button', { name: /Check my details/i }).click();
}

for (const width of [375, 1280]) {
  test(
    'waitlist checks the last four digits before a separate prefill tap at ' + width + 'px',
    async ({ page, baseURL }) => {
      await page.setViewportSize({ width, height: 760 });
      const { local, calls, outgoing } = await fixture(page, baseURL!);
      await page.goto(local + '#' + key);
      await expect(page).toHaveURL(local);
      await expect(page.getByRole('button', { name: prefill })).toBeHidden();
      expect(calls).toHaveLength(0);
      expect(outgoing).toHaveLength(0);

      await verify(page);
      const open = page.getByRole('button', { name: prefill });
      await expect(open).toBeVisible();
      await expect(page).toHaveURL(local);
      await expect(page.locator('body')).toContainText(/Coquitlam/i);
      // Snappy starts at four guests. The customer still needs to select five.
      await expect(page.locator('body')).toContainText(
        /\b(?:choose|select|pick|tap|set|change)\b[^.!?]{0,100}\b5\b/i,
      );
      await expect(page.locator('a[href="' + branchURL + '"]')).toBeVisible();
      expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
      expect(calls).toEqual([{ key, digits }]);
      expect(outgoing).toHaveLength(0);

      await open.click();
      await expect.poll(() => outgoing.length).toBe(1);
      const [navigation] = outgoing;
      expect(navigation.method()).toBe('GET');
      expect(navigation.isNavigationRequest()).toBe(true);
      expect(navigation.headers().referer).toBeUndefined();
      const target = new URL(navigation.url());
      const expected = new URL(branchURL);
      expected.searchParams.set('name', details.name);
      expected.searchParams.set('telephone', details.prefix + digits);
      target.searchParams.sort();
      expected.searchParams.sort();
      expect(target.href).toBe(expected.href);
      expect(calls).toHaveLength(1);
    },
  );
}

test('the blank form link omits name and phone even after the details check', async ({ page, baseURL }) => {
  const { local, calls, outgoing } = await fixture(page, baseURL!);
  await page.goto(local + '#' + key);
  await verify(page);
  await expect(page.getByRole('button', { name: prefill })).toBeVisible();
  await page.locator('a[href="' + branchURL + '"]').click();
  await expect.poll(() => outgoing.length).toBe(1);
  expect(outgoing[0].method()).toBe('GET');
  expect(outgoing[0].url()).toBe(branchURL);
  expect(outgoing[0].headers().referer).toBeUndefined();
  expect(calls).toEqual([{ key, digits }]);
});

for (const [reason, response] of [
  ['expired invitation', null],
  ['lookalike host', { ...details, url: branchURL.replace('gosnappy.io', 'gosnappy.io.example') }],
  ['extra query fields', { ...details, url: branchURL + '&name=another' }],
] as const) {
  test('waitlist protects customer details on ' + reason, async ({ page, baseURL }) => {
    const { local, calls, outgoing } = await fixture(page, baseURL!, response);
    await page.goto(local + '#' + key);
    await verify(page);
    await expect(page.getByRole('heading', { name: /closed|expired|unavailable/i })).toBeVisible();
    await expect(page.getByRole('button', { name: prefill })).toBeHidden();
    await expect(page.locator('a[href*="gosnappy"]')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(details.prefix);
    await expect(page).toHaveURL(local);
    expect(calls).toEqual([{ key, digits }]);
    expect(outgoing).toHaveLength(0);
  });
}
