import { test, expect } from '@playwright/test';

for (const width of [375, 1280]) {
  test(
    'private cart waits for a tap, removes the secret and opens checkout at ' + width + 'px',
    async ({ page }) => {
      await page.setViewportSize({ width, height: 760 });
      let requests = 0;
      const code = 'x'.repeat(43);
      const shop = 'https://merchant.example/cart/c/testcase?key=fixturekey';
      await page.route('**/cart', async (route) => {
        if (route.request().method() === 'GET') return route.continue();
        requests++;
        expect(route.request().postDataJSON()).toEqual(code);
        await route.fulfill({ json: { url: shop } });
      });
      await page.route('https://merchant.example/**', async (route) => {
        expect(route.request().headers().referer).toBeUndefined();
        await route.fulfill({ contentType: 'text/html', body: '<h1>Test checkout</h1>' });
      });
      await page.goto('/cart#' + code);
      await expect(page).toHaveURL(/\/cart$/);
      await expect(page.getByText('Your cart is ready')).toBeVisible();
      expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
      expect(requests).toBe(0);
      await page.getByRole('button', { name: /Continue to the store/ }).click();
      await expect(page.getByRole('heading', { name: 'Test checkout' })).toBeVisible();
      expect(requests).toBe(1);
    },
  );
}
test('a cart preview without a valid reference stays closed', async ({ page }) => {
  await page.goto('/cart');
  await expect(page.getByRole('heading', { name: 'This link is closed' })).toBeVisible();
  await expect(page.getByRole('button')).toBeHidden();
});
