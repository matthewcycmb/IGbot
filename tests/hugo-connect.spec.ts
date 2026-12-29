import { expect, test, type Page } from '@playwright/test';

const token = 'T'.repeat(43);
const start = '/connect#' + token;
const tag = 'x'.repeat(43);
const pending = { state: 'pending', code: '012345', tag };
const ready = {
  state: 'ready',
  tag,
  name: '',
  email: '',
  phone: '',
  area: '',
  calendar: false,
  calendarAvailable: true,
  calendarConnected: false,
  receiptEmailAvailable: false,
  receipts: 'off',
};
const finished = { state: 'expired' };
type Body = { action: string; [name: string]: unknown };

async function mock(page: Page, reply: (body: Body) => object) {
  const calls: Body[] = [];
  await page.route('https://**', (route) => route.abort());
  await page.route('**/api/hugo-connect', async (route) => {
    const req = route.request();
    expect(req.method()).toBe('POST');
    expect(req.headers()['content-type']).toBe('application/json');
    expect(req.headers().origin).toBe(new URL(req.url()).origin);
    expect(req.url()).not.toContain(token);
    const body = req.postDataJSON();
    calls.push(body);
    const json = reply(body);
    await route.fulfill({ json, status: 'error' in json ? 400 : 200 });
  });
  return calls;
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test.describe('Private setup', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test('phone pairs the chat, resumes on return, then saves and ends the private session', async ({
    page,
  }) => {
    let verified = false;
    const calls = await mock(page, ({ action }) =>
      !verified ? pending : action === 'finish' ? finished : ready,
    );
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (value: string) => {
            document.body.dataset.copied = value;
          },
        },
      });
    });
    await page.goto(start);
    await expect(page.locator('code')).toHaveText('link 012345');
    await expect(page).toHaveURL(/\/connect$/);
    await fits(page);
    await expect(page.getByRole('link', { name: 'Copy & open Instagram' })).toHaveAttribute(
      'href',
      'https://ig.me/m/hugothedog.co',
    );
    await page.getByRole('button', { name: 'Copy' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied', 'link 012345');
    verified = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.getByLabel('Name').fill('  Lee  ');
    await page.getByLabel('Email').fill('lee@example.org');
    await page.getByLabel('Phone number').fill('6045550199');
    await page.getByLabel('City or neighbourhood').fill('Coquitlam');
    await fits(page);
    await page.getByRole('button', { name: 'Save and finish' }).click();
    await expect(page.getByRole('heading', { name: 'You’re all set!' })).toBeVisible();
    expect(calls[0]).toEqual({ action: 'begin', token });
    expect(calls.slice(-3)).toEqual([
      { action: 'status', tag },
      {
        action: 'save',
        tag,
        name: 'Lee',
        email: 'lee@example.org',
        phone: '6045550199',
        area: 'Coquitlam',
        calendar: false,
      },
      { action: 'finish', tag },
    ]);
    await expect(page.locator('input')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Back to Instagram' })).toBeVisible();
    await expect(page.locator('body')).not.toContainText('6045550199');
    await expect(page.locator('body')).not.toContainText('lee@example.org');
  });

  test('pairing copies only the challenge and opens Hugo without sending the challenge in a URL', async ({
    page,
  }) => {
    await mock(page, () => pending);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text: string) => {
            document.body.dataset.copied = text;
          },
        },
      });
    });
    await page.goto(start);
    const handoff = page.getByRole('link', { name: 'Copy & open Instagram' });
    await handoff.evaluate((a) => a.addEventListener('click', (e) => e.preventDefault(), { once: true }));
    await handoff.click();
    await expect(page.locator('body')).toHaveAttribute('data-copied', 'link 012345');
    await expect(handoff).toHaveAttribute('href', 'https://ig.me/m/hugothedog.co');
    await expect(handoff).toHaveAttribute('rel', /noreferrer/);
  });

  test('contact Autofill without change events is read once on submit and never includes extra fields', async ({
    page,
  }) => {
    const calls = await mock(page, ({ action }) => (action === 'finish' ? finished : ready));
    await page.goto('/connect');
    await expect(page.getByLabel('Name')).toHaveAttribute('autocomplete', 'name');
    await expect(page.getByLabel('Phone number')).toHaveAttribute('autocomplete', 'tel');
    await expect(page.getByLabel('Email')).toHaveAttribute('autocomplete', 'email');
    await expect(page.getByLabel('City or neighbourhood')).toHaveAttribute('autocomplete', 'address-level2');
    await page.getByText('Use Autofill or 1Password').click();
    await expect(page.getByText(/choose an Identity/)).toBeVisible();
    await page.locator('form').evaluate((form) => {
      for (const [name, value] of Object.entries({
        name: 'Lee Test',
        email: 'lee@example.org',
        phone: '6045550199',
        city: 'Burnaby',
      })) {
        form.querySelector<HTMLInputElement>('input[name="' + name + '"]')!.value = value;
      }
      const extra = document.createElement('input');
      extra.name = 'unexpected';
      extra.value = 'not part of setup';
      form.append(extra);
    });
    await page.getByRole('button', { name: 'Save and finish' }).click();
    await expect(page.getByRole('heading', { name: 'You’re all set!' })).toBeVisible();
    expect(calls).toEqual([
      { action: 'status' },
      {
        action: 'save',
        tag,
        name: 'Lee Test',
        phone: '6045550199',
        email: 'lee@example.org',
        area: 'Burnaby',
        calendar: false,
      },
      { action: 'finish', tag },
    ]);
  });

  test('Calendar connect validates and saves the profile before leaving for the provider', async ({
    page,
  }) => {
    const url = 'https://connect.composio.dev/link/ln_saved';
    const calls = await mock(page, ({ action }) => (action === 'connectCalendar' ? { url } : ready));
    await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body: 'Calendar consent' }));
    await page.goto('/connect');
    await page.getByLabel('Email').fill('invalid');
    await page.getByRole('button', { name: 'Save & connect Google Calendar' }).click();
    await expect(page.getByLabel('Email')).toBeFocused();
    expect(calls).toEqual([{ action: 'status' }]);
    await page.getByLabel('Email').fill('lee@example.org');
    await page.getByRole('button', { name: 'Save & connect Google Calendar' }).click();
    await expect(page).toHaveURL(url);
    expect(calls).toEqual([
      { action: 'status' },
      { action: 'save', tag, name: '', phone: '', email: 'lee@example.org', area: '', calendar: false },
      { action: 'connectCalendar', tag },
    ]);
  });

  test('stale or forwarded link cannot display a previously saved profile', async ({ page }) => {
    const calls = await mock(page, ({ action }) => (action === 'status' ? pending : finished));
    await page.goto('/connect#bad');
    await expect(page.getByRole('heading', { name: 'Get a fresh link' })).toBeVisible();
    expect(calls).toHaveLength(0);
    await page.goto('/connect?mock=expired#' + token);
    await expect(page.getByRole('heading', { name: 'Get a fresh link' })).toBeVisible();
    await expect(page).toHaveURL(/\/connect$/);
    await expect(page.locator('input')).toHaveCount(0);
    expect(calls).toEqual([{ action: 'begin', token }]);
  });

  test('a failed save keeps edits, and pressing Enter never starts Google sign-in', async ({ page }) => {
    const calls = await mock(page, ({ action }) =>
      action === 'save' ? { error: 'Check your number.' } : ready,
    );
    await page.goto('/connect');
    await page.getByLabel('Phone number').fill('555');
    await page.getByLabel('Phone number').press('Enter');
    await expect(page.getByRole('main').getByRole('alert')).toHaveText('Check your number.');
    await expect(page.getByLabel('Phone number')).toHaveValue('555');
    expect(calls.map((c) => c.action)).toEqual(['status', 'save']);
  });

  test('receipts require a saved address and an explicit email verification, and can be switched off', async ({
    page,
  }) => {
    const email = 'rae@example.org';
    let current = { ...ready, receiptEmailAvailable: true };
    const calls = await mock(page, ({ action, code }) => {
      if (action === 'save') current = { ...current, email };
      if (action === 'sendReceiptCode') current = { ...current, receipts: 'pending' };
      if (action === 'verifyReceiptCode') {
        if (code !== '012345') return { error: 'That code didn’t work.' };
        current = { ...current, receipts: 'enabled' };
      }
      if (action === 'disableReceipts') current = { ...current, receipts: 'off' };
      return current;
    });
    await page.goto('/connect');
    const receipt = page.getByRole('region', { name: 'Email receipts' });
    await receipt.getByRole('button', { name: 'Save & send a code' }).click();
    await expect(page.getByLabel('Email', { exact: true })).toBeFocused();
    await page.getByLabel('Email', { exact: true }).fill(email);
    expect(calls).toEqual([{ action: 'status' }]);
    await receipt.getByRole('button', { name: 'Save & send a code' }).click();
    await expect(receipt.getByText(/Check rae@example.org/)).toBeVisible();
    expect(calls.at(-2)).toMatchObject({ action: 'save', tag, email });
    expect(calls.at(-1)).toEqual({ action: 'sendReceiptCode', tag, email });
    const pin = page.getByLabel('Email code');
    await expect(pin).toHaveAttribute('autocomplete', 'one-time-code');
    await pin.fill('111111');
    await pin.press('Enter');
    await expect(page.getByRole('main').getByRole('alert')).toContainText('didn’t work');
    await expect(pin).toHaveValue('');
    await pin.fill('012345');
    await page.getByRole('button', { name: 'Verify & turn on receipts' }).click();
    await expect(receipt.getByText('Verified')).toBeVisible();
    expect(calls.at(-1)).toEqual({ action: 'verifyReceiptCode', tag, email, code: '012345' });
    await expect(pin).toHaveCount(0);
    await expect(page).toHaveURL(/\/connect$/);
    await page.getByLabel('Email', { exact: true }).fill('new@example.org');
    await expect(receipt.getByText('Verified')).toHaveCount(0);
    await expect(receipt.getByText(/turns receipts off/)).toBeVisible();
    await expect(receipt.getByRole('button', { name: 'Save & send a code' })).toBeVisible();
    await receipt.getByRole('button', { name: 'Turn off email receipts' }).click();
    await expect(receipt.getByRole('button', { name: 'Save & send a code' })).toBeVisible();
    expect(calls.at(-1)).toEqual({ action: 'disableReceipts', tag });
    await fits(page);
  });

  test('saving an email never sends a code automatically', async ({ page }) => {
    const calls = await mock(page, ({ action }) =>
      action === 'finish' ? finished : { ...ready, receiptEmailAvailable: true },
    );
    await page.goto('/connect');
    await page.getByLabel('Email', { exact: true }).fill('new@example.org');
    await page.getByRole('button', { name: 'Save and finish' }).click();
    await expect(page.getByRole('heading', { name: 'You’re all set!' })).toBeVisible();
    expect(calls.map((c) => c.action)).toEqual(['status', 'save', 'finish']);
  });

  test('a receipt invitation pairs the chat and verifies only the email, leaving other settings alone', async ({
    page,
  }) => {
    const email = 'lee@example.org';
    const existing = {
      ...ready,
      name: 'Lee',
      phone: '6045550123',
      area: 'Coquitlam',
      calendarConnected: true,
      calendar: true,
      receiptEmailAvailable: true,
    };
    let current = { ...existing, receiptPending: true };
    const calls = await mock(page, ({ action, code }) => {
      if (action === 'begin') return { ...pending, receiptPending: true };
      if (action === 'saveReceiptEmail') current = { ...current, email };
      if (action === 'sendReceiptCode') current = { ...current, receipts: 'pending' };
      if (action === 'verifyReceiptCode') {
        if (code !== '012345') return { error: 'That code didn’t work.' };
        return { ...existing, email, receipts: 'enabled' };
      }
      if (action === 'finish') return finished;
      return current;
    });
    await page.goto(start);
    await expect(page.getByRole('heading', { name: 'Link your chat for receipts' })).toBeVisible();
    await expect(page.locator('code')).toHaveText('link 012345');
    await expect(page.locator('input')).toHaveCount(0);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByRole('heading', { name: 'Get your receipt by email' })).toBeVisible();
    await expect(page.getByText(/this receipt and future booking receipts automatically/)).toBeVisible();
    await expect(page.locator('input')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Save email & send a code' })).toBeInViewport();
    await expect(page.locator('body')).not.toContainText(existing.phone);
    const address = page.getByLabel('Email', { exact: true });
    await address.fill(email);
    await address.press('Enter');
    const pin = page.getByLabel('Email code');
    await expect(pin).toHaveAttribute('autocomplete', 'one-time-code');
    expect(calls.slice(-2)).toEqual([
      { action: 'saveReceiptEmail', tag, email },
      { action: 'sendReceiptCode', tag, email },
    ]);
    await pin.fill('999999');
    await pin.press('Enter');
    await expect(page.getByRole('main').getByRole('alert')).toContainText('didn’t work');
    await expect(pin).toHaveValue('');
    await pin.fill('012345');
    await page.getByRole('button', { name: 'Verify & send my receipt' }).click();
    await expect(page.getByRole('heading', { name: 'Email receipts are on' })).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText(/sent|delivered/i);
    await expect(page.getByRole('main')).toContainText(email);
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('main')).not.toContainText(email);
    await expect(page.getByRole('link', { name: 'Back to Instagram' })).toBeVisible();
    expect(calls.map((r) => r.action)).not.toContain('save');
    expect(calls.at(-1)).toEqual({ action: 'finish', tag });
    await fits(page);
  });

  test('an expiring receipt offer stops promising the current copy and can be skipped', async ({ page }) => {
    const email = 'lee@example.org';
    const calls = await mock(page, ({ action }) => {
      if (action === 'finish') return finished;
      return {
        ...ready,
        email,
        receiptEmailAvailable: true,
        ...(action === 'status' ? { receiptPending: true } : { receipts: 'pending' }),
      };
    });
    await page.goto('/connect');
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue(email);
    await page.getByRole('button', { name: 'Save email & send a code' }).click();
    await expect(page.getByText(/offer expired/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Verify for future receipts' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Verify & send my receipt' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Maybe later' }).click();
    await expect(page.getByRole('heading', { name: 'Setup closed' })).toBeVisible();
    expect(calls).toEqual([
      { action: 'status' },
      { action: 'sendReceiptCode', email, tag },
      { action: 'finish', tag },
    ]);
  });

  test('a confirmed calendar is opt-in and server state overrides callback text', async ({ page }) => {
    const calls = await mock(page, ({ action }) =>
      action === 'finish' ? finished : { ...ready, calendarConnected: true },
    );
    await page.goto('/connect?calendar=connected');
    await expect(page).toHaveURL(/\/connect$/);
    const consent = page.getByRole('checkbox', { name: 'Add confirmed haircuts automatically' });
    await expect(consent).not.toBeChecked();
    await consent.check();
    await page.getByRole('button', { name: 'Save and finish' }).click();
    await expect(page.getByRole('heading', { name: 'You’re all set!' })).toBeVisible();
    expect(calls[1]).toMatchObject({ action: 'save', tag, calendar: true });
  });

  test('calendar sign-in follows an explicit action and uses a verified provider link', async ({ page }) => {
    const url = 'https://connect.composio.dev/link/ln_test';
    const calls = await mock(page, ({ action }) => (action === 'connectCalendar' ? { url } : ready));
    await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body: 'Calendar consent' }));
    await page.goto('/connect');
    await page.getByRole('button', { name: 'Save & connect Google Calendar' }).click();
    await expect(page).toHaveURL(url);
    expect(calls).toEqual([{ action: 'status' }, { action: 'connectCalendar', tag }]);
  });

  test('a stale tab clears the form if its session has changed', async ({ page }) => {
    const calls = await mock(page, ({ action }) =>
      action === 'status' ? { ...ready, name: 'Lee' } : finished,
    );
    await page.goto('/connect');
    await page.getByLabel('Name').fill('Lee Wilson');
    await page.getByRole('button', { name: 'Save and finish' }).click();
    await expect(page.getByRole('heading', { name: 'Get a fresh link' })).toBeVisible();
    await expect(page.locator('input')).toHaveCount(0);
    expect(calls.at(-1)).toMatchObject({ action: 'save', tag });
  });

  test('a forged callback never enables calendar access and unknown redirects never open', async ({
    page,
  }) => {
    await mock(page, ({ action }) =>
      action === 'connectCalendar' ? { url: 'https://connect.composio.dev.bad.example/link/ln_fake' } : ready,
    );
    await page.goto('/connect?calendar=connected');
    await page.getByRole('button', { name: 'Save & connect Google Calendar' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText('couldn’t verify');
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    await expect(page).toHaveURL(/\/connect$/);
  });

  test('calendar disconnect and forgetting saved details are separate, intentional actions', async ({
    page,
  }) => {
    const calls = await mock(page, ({ action }) =>
      action === 'forget'
        ? { state: 'forgotten' }
        : { ...ready, name: 'Lee', calendarConnected: action === 'status' },
    );
    await page.goto('/connect');
    await page.getByRole('button', { name: 'Disconnect calendar' }).click();
    await expect(page.getByRole('button', { name: 'Save & connect Google Calendar' })).toBeVisible();
    await page.getByRole('button', { name: 'Forget my details' }).click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    expect(calls.map((c) => c.action)).toEqual(['status', 'disconnectCalendar']);
    await page.getByRole('button', { name: 'Forget my details' }).click();
    await page.getByRole('button', { name: 'Remove my setup' }).click();
    await expect(page.getByRole('heading', { name: 'Setup removed' })).toBeVisible();
    expect(calls.at(-1)).toEqual({ action: 'forget', tag });
  });
});

test.describe('Embedded Instagram browser', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPhone) Instagram 380.0', viewport: { width: 320, height: 640 } });
  test('offers a full-browser handoff before consuming the token, and allows skipping Calendar', async ({
    page,
  }) => {
    const calls = await mock(page, () => ready);
    await page.goto(start);
    await expect(page.getByRole('button', { name: 'Copy setup link' })).toBeVisible();
    expect(calls).toHaveLength(0);
    await fits(page);
    await page.getByRole('button', { name: 'Continue here without Calendar' }).click();
    await expect(page.getByRole('heading', { name: 'Make Hugo yours' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save & connect Google Calendar' })).toHaveCount(0);
    expect(calls).toEqual([{ action: 'begin', token }]);
    await fits(page);
  });
  test('receipt setup fits the Instagram browser and never silently subscribes anyone', async ({ page }) => {
    const calls = await mock(page, ({ action }) =>
      action === 'finish' ? finished : { ...ready, receiptEmailAvailable: true, receiptPending: true },
    );
    await page.goto(start);
    await page.getByRole('button', { name: 'Continue here without Calendar' }).click();
    await expect(page.getByRole('button', { name: 'Save email & send a code' })).toBeInViewport();
    await fits(page);
    await page.getByRole('button', { name: 'Maybe later' }).click();
    await expect(page.getByRole('heading', { name: 'Setup closed' })).toBeVisible();
    expect(calls).toEqual([
      { action: 'begin', token },
      { action: 'finish', tag },
    ]);
  });
});

test('receipt offer on desktop keeps profile and calendar settings accessible', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const calls = await mock(page, () => ({
    ...ready,
    name: 'Lee',
    email: 'lee@example.org',
    calendarConnected: true,
    calendar: true,
    receiptEmailAvailable: true,
    receiptPending: true,
  }));
  await page.goto('/connect');
  await expect(page.getByRole('button', { name: 'Save email & send a code' })).toBeInViewport();
  await expect(page.locator('input')).toHaveCount(1);
  await page.getByRole('button', { name: 'Other settings' }).click();
  await expect(page.getByLabel('Name')).toHaveValue('Lee');
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('lee@example.org');
  await expect(page.getByRole('checkbox')).toBeChecked();
  expect(calls).toEqual([{ action: 'status' }]);
  await fits(page);
});

test('desktop dark mode still works when Calendar is unavailable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const calls = await mock(page, ({ action }) =>
    action === 'finish' ? finished : { ...ready, calendarAvailable: false },
  );
  await page.goto('/connect');
  await expect(page.getByText(/Calendar setup is unavailable/)).toBeVisible();
  await fits(page);
  await page.getByRole('button', { name: 'Close setup' }).click();
  await expect(page.getByRole('heading', { name: 'Setup closed' })).toBeVisible();
  expect(calls).toEqual([{ action: 'status' }, { action: 'finish', tag }]);
});
