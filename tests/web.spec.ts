import { test, expect, type Page } from '@playwright/test';
import type { PlanCard, SetupState } from '../src/shared';

for (const width of [390, 1440]) {
  test('Setup and privacy on a ' + width + 'px screen', async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto('/');
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(
      /An assistant that.*remembers your plans/,
    );
    const connect = main.getByRole('button', { name: 'Connect Instagram' });
    await expect(connect).toBeInViewport();
    await expect(main.locator('figure')).toHaveCount(4);
    await expect(main.locator('.dm--invite')).toContainText('❤️ to confirm');
    await expect(main.locator('.dm--invite')).not.toContainText('✅');
    for (const scene of ['invite', 'confirmed', 'checkin', 'change'])
      await expect(main.locator('.dm--' + scene)).toContainText('The Keg');
    await expect(main.locator('.dm--change .dm__out')).toContainText('Sam says ok');
    await expect(main.locator('.dm--change .dm__assistant').last()).toContainText('4pm');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.getByRole('link', { name: 'Privacy', exact: true }).click();
    await expect(page.getByRole('article')).toContainText('Unipile');
    await page.getByRole('link', { name: 'Home', exact: true }).click();
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page.getByRole('dialog')).toContainText('isn’t configured');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await page.getByRole('link', { name: 'How it works' }).click();
    await expect(page.getByRole('article')).toContainText('❤️');
    await page.getByRole('link', { name: 'Home', exact: true }).click();
    await connect.click();
    await expect(page.getByRole('dialog')).toContainText('isn’t configured');
    await page.getByText('View setup guide').click();
    await expect(page).toHaveURL(/\/setup$/);
    await page.getByText('Return to IG bot').click();
    await expect(main.getByText('Connect Instagram')).toBeVisible();
  });
}

const friend = { id: '1', name: 'Maya', group: false };
const timezone = 'Europe/Paris';
const pairingCode = 'ABCD-EFGH-2345';

function activeProfile(name = ''): NonNullable<SetupState['profile']> {
  return {
    account: '@pilot',
    name,
    timezone,
    active: true,
    paused: false,
    worker: true,
    calendar: null,
    all: false,
    allowGroups: false,
    allowAll: false,
    chats: [],
    plans: [],
  };
}

async function mockPilot(page: Page, restore = false) {
  const state: SetupState = { signedIn: true, ready: true, ai: false };
  const calls: unknown[] = [];
  await page.route('https://**', (route) => route.abort());
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/status') return route.fulfill({ json: state });
    if (path === '/api/chats') {
      expect(state.profile?.active).toBe(true);
      return route.fulfill({ json: { items: [friend] } });
    }
    expect(path).toBe('/api/control');
    expect(request.method()).toBe('POST');
    const body = request.postDataJSON();
    calls.push(body);
    if (body.action === 'connect') {
      if (restore && state.profile) {
        state.profile.active = true;
        return route.fulfill({ json: { restored: true } });
      }
      expect(body.method).toBe('pair');
      if (body.restoreOnly) return route.fulfill({ json: { restored: false } });
      state.pendingApprovalUntil = new Date(Date.now() + 300000).toISOString();
      return route.fulfill({ json: { code: pairingCode, expiresAt: state.pendingApprovalUntil } });
    }
    if (body.action === 'style') state.profile!.promptStyle = body.style;
    if (body.action === 'cancel-handoff') delete state.pendingApprovalUntil;
    if (body.action === 'select') state.profile!.chats.push({ ...friend, muted: false, syncFailed: false });
    return route.fulfill({ json: { ok: true } });
  });
  return { state, calls };
}

const connect = (method: string) => ({ action: 'connect', method, timezone, consent: true });
const inbox = 'https://www.instagram.com/direct/inbox/';
const iPhoneSafari =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

test.describe('Signed-in pilot', () => {
  test.use({ timezoneId: timezone });

  for (const mobile of [true, false])
    test(
      'All chats by default on ' + (mobile ? 'phone' : 'desktop') + ' with optional exclusions after setup',
      async ({ browser, baseURL }) => {
        const page = await browser.newPage({
          baseURL,
          timezoneId: timezone,
          viewport: { width: mobile ? 375 : 1340, height: mobile ? 754 : 820 },
          ...(mobile ? { userAgent: iPhoneSafari } : {}),
        });
        const state: SetupState = { signedIn: true, ready: true, ai: true, inboxDefault: true };
        const outgoing: string[] = [];
        let muted = false;
        await page.route('https://**', (route) => route.abort());
        await page.route('**/api/**', (route) => {
          const url = new URL(route.request().url());
          if (url.pathname === '/api/status') return route.fulfill({ json: state });
          if (url.pathname === '/api/chats') {
            outgoing.push('chats');
            return route.fulfill({
              json: {
                items: [
                  { ...friend, muted },
                  { id: '2', name: 'Team', group: true, muted: true, stopped: true },
                ],
              },
            });
          }
          const body = route.request().postDataJSON();
          outgoing.push(body.action);
          if (body.action === 'connect') {
            expect(body).toMatchObject({ method: 'pair', inbox: true, consent: true });
            state.profile = { ...activeProfile('Matthew'), all: true, allowAll: true, excludedCount: 1 };
            return route.fulfill({
              json: { code: pairingCode, expiresAt: new Date(Date.now() + 60000).toISOString() },
            });
          }
          muted = body.action === 'mute';
          expect(body.chatId).toBe(friend.id);
          state.profile!.excludedCount = muted ? 2 : 1;
          return route.fulfill({ json: { ok: true } });
        });
        try {
          await page.goto('/');
          await expect(page.getByText(/all eligible DMs and groups/i).first()).toBeVisible();
          await expect(page.locator('.connection-hint a')).toHaveCount(0);
          const firstURL = page.url();
          await page.getByRole('button', { name: 'Connect Instagram' }).click();
          await expect(page.getByRole('link', { name: 'Open Instagram DMs' })).toBeVisible({ timeout: 8500 });
          await expect(page.getByRole('dialog')).toHaveCount(0);
          await expect(page.getByText(/Pick one friend|Choose a conversation/i)).toHaveCount(0);
          expect(outgoing).toEqual(['connect']);
          await expect(page).toHaveURL(firstURL);
          await expect(page.getByRole('link', { name: 'Open Instagram DMs' })).toHaveAttribute('href', inbox);
          await page.getByRole('button', { name: /Conversations.*1 off/ }).click();
          const row = page.getByRole('switch', { name: friend.name });
          await expect(row).toBeChecked();
          await expect(page.getByRole('switch', { name: 'Team' })).toBeDisabled();
          await row.click();
          await expect(row).not.toBeChecked();
          await expect(row).toBeEnabled();
          await row.click();
          await expect(row).toBeChecked();
          expect(outgoing).toEqual(['connect', 'chats', 'mute', 'unmute']);
        } finally {
          await page.close();
        }
      },
    );

  test('Desktop approval keeps the setup page open and never requests an Instagram password', async ({
    page,
  }) => {
    const { state, calls } = await mockPilot(page);
    await page.goto('/');
    const original = page.url();
    await page.getByRole('button', { name: 'Connect Instagram' }).click();
    const panel = page.getByRole('dialog');
    await expect(panel).toContainText(pairingCode);
    await expect(panel.locator('input, a[href*="unipile"], a[href*="unilogin"]')).toHaveCount(0);
    await expect(panel).toContainText('this browser');
    await expect(page).toHaveURL(original);
    expect(calls).toEqual([connect('pair')]);
    state.profile = activeProfile();
    await expect(panel.getByRole('button', { name: friend.name })).toBeVisible({ timeout: 8500 });
    await expect(page).toHaveURL(original);
  });

  test('How it works offers one personal approval action', async ({ page }) => {
    const { calls } = await mockPilot(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'How it works' }).click();
    const panel = page.getByRole('dialog');
    await panel.getByRole('button', { name: 'Connect Instagram' }).click();
    await expect(panel).toContainText(pairingCode);
    await expect(page.locator('input[type=password]')).toHaveCount(0);
    expect(calls).toEqual([connect('pair')]);
  });

  test('A stale response containing a hosted link cannot navigate away from personal setup', async ({
    page,
  }) => {
    await mockPilot(page);
    await page.route('**/api/control', (r) =>
      r.fulfill({ json: { url: 'https://auth.unipile.com/unused' } }),
    );
    await page.goto('/');
    const original = page.url();
    await page.getByRole('button', { name: 'Connect Instagram' }).click();
    await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
    await expect(page).toHaveURL(original);
    await expect(page.getByRole('link', { name: 'Open Instagram DMs' })).toHaveCount(0);
  });

  test.describe('iPad Safari with a desktop user agent', () => {
    test.use({
      viewport: { width: 820, height: 1180 },
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    });

    test('How it works explains the private build and stays on iPad for approval', async ({ page }) => {
      const { calls } = await mockPilot(page);
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
        Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
      });
      await page.goto('/');
      await page.getByRole('button', { name: 'How it works' }).click();
      const panel = page.getByRole('dialog');
      await expect(panel).toContainText('private IGbot Approval build');
      await expect(panel).toContainText('UniLogin enabled in Safari');
      await expect(panel).not.toContainText(/computer|desktop/i);
      await panel.getByRole('button', { name: 'Connect Instagram' }).click();
      await expect(panel).toContainText(pairingCode);
      await expect(panel).toContainText('Safari’s page menu');
      expect(calls).toEqual([connect('pair')]);
    });
  });

  for (const [name, userAgent] of [
    ['Chrome on iPhone', iPhoneSafari.replace('Version/18.0', 'CriOS/133.0.0.0')],
    [
      'Instagram in-app browser on iPhone',
      iPhoneSafari.split('Version/')[0] + 'Mobile/15E148 Instagram 360.0',
    ],
  ]) {
    test.describe(name, () => {
      test.use({ viewport: { width: 375, height: 667 }, userAgent });

      test('a personal invite stays private in the wrong browser', async ({ page }) => {
        const { state, calls } = await mockPilot(page);
        state.signedIn = false;
        let unlocks = 0;
        await page.route('**/api/unlock', (route) => {
          unlocks++;
          return route.fulfill({ json: { ok: true } });
        });
        await page.goto('/#invite=test-only-invite');
        await expect(page.getByRole('dialog')).toContainText('Continue in Safari');
        expect(new URL(page.url()).hash).toBe('');
        await expect(page.locator('body')).not.toContainText('test-only-invite');
        expect(unlocks).toBe(0);
        expect(calls).toEqual([]);
      });

      for (const renewed of [false, true]) {
        test(
          'checks a ' + (renewed ? 'renewed' : 'revoked') + ' grant without creating a code',
          async ({ page }) => {
            const { state, calls } = await mockPilot(page, renewed);
            state.profile = { ...activeProfile('Matthew'), active: false, all: true, allowAll: true };
            await page.goto('/');
            await page.getByRole('button', { name: 'Reconnect Instagram' }).click();
            if (renewed) {
              await expect(page.getByRole('link', { name: 'Open Instagram DMs' })).toBeVisible();
            } else {
              await expect(page.getByRole('dialog')).toContainText('Continue in Safari');
            }
            expect(state.pendingApprovalUntil).toBeUndefined();
            expect(calls).toEqual([{ ...connect('pair'), restoreOnly: true }]);
          },
        );
      }

      test('explains how to reopen the original invite in Safari before requesting a code', async ({
        page,
      }) => {
        const { calls } = await mockPilot(page);
        await page.goto('/');
        await expect(page.locator('.connection-hint')).toContainText(
          'Open your private IG bot invite in Safari',
        );
        await page.getByRole('button', { name: 'Connect Instagram' }).click();
        const panel = page.getByRole('dialog');
        await expect(panel).toContainText('Continue in Safari');
        await expect(panel).toContainText('original invite');
        await expect(panel).toContainText('private IGbot Approval build');
        await expect(panel).not.toContainText(/computer|desktop/i);
        await expect(panel.locator('input, code, a')).toHaveCount(0);
        expect(calls).toEqual([]);
      });
    });
  }

  test.describe('Firefox for Android', () => {
    test.use({
      viewport: { width: 390, height: 844 },
      userAgent: 'Mozilla/5.0 (Android 15; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0',
    });

    test('preserves the experimental same-browser add-on instructions', async ({ page }) => {
      const { calls } = await mockPilot(page);
      await page.goto('/');
      await expect(page.locator('.connection-hint')).toContainText('Approve once in this browser');
      await page.getByRole('button', { name: 'Connect Instagram' }).click();
      const panel = page.getByRole('dialog');
      await expect(panel).toContainText(pairingCode);
      await expect(panel).toContainText('Use this browser');
      await panel.getByText('Need help approving?').click();
      await expect(panel).toContainText('Firefox for Android is experimental');
      await expect(panel).not.toContainText('IGbot Approval');
      expect(calls).toEqual([connect('pair')]);
    });
  });

  test.describe('Phone', () => {
    test.use({
      viewport: { width: 390, height: 844 },
      userAgent: iPhoneSafari,
    });

    test('An invite signs in without a password and a single tap starts full inbox approval', async ({
      page,
    }) => {
      const { state, calls } = await mockPilot(page);
      state.signedIn = false;
      state.inboxDefault = true;
      state.ai = true;
      await page.route('**/api/unlock', (r) => {
        expect(r.request().postDataJSON()).toEqual({ invite: 'test-only-invite' });
        state.signedIn = true;
        return r.fulfill({ json: { ok: true } });
      });
      await page.goto('/#invite=test-only-invite');
      const hint = page.locator('.connection-hint');
      await expect(hint).toBeInViewport();
      await expect(hint).toContainText(
        /experimental.*private IGbot Approval build.*UniLogin enabled in Safari/i,
      );
      await expect(hint).toContainText('Unipile gets access to your Instagram session');
      await expect(hint).toContainText('all eligible DMs and groups');
      await expect(hint).toContainText('OpenAI checks masked excerpts');
      await expect(hint).not.toContainText(/computer|desktop|app store/i);
      await expect(page.getByRole('button', { name: 'Log in' })).toHaveCount(0);
      expect(new URL(page.url()).hash).toBe('');
      await expect(page.locator('input')).toHaveCount(0);
      expect(calls).toEqual([]);
      await page.getByRole('button', { name: 'Connect Instagram' }).click();
      await expect(page.getByRole('dialog')).toContainText(pairingCode);
      await expect(page.locator('a[href*="auth.unipile.com"],input')).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Open Instagram DMs' })).toHaveCount(0);
      state.profile = { ...activeProfile(), all: true, allowAll: true };
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(page.getByRole('link', { name: 'Open Instagram DMs' })).toHaveAttribute('href', inbox);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(calls).toEqual([{ ...connect('pair'), inbox: true }]);
    });

    test('Safari shows a single private code and waits for approval in the same tab', async ({ page }) => {
      const { state, calls } = await mockPilot(page);
      await page.addInitScript(() => {
        let copied = '';
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (value: string) => {
              copied = value;
            },
            readText: async () => copied,
          },
        });
      });
      await page.goto('/');
      const original = page.url();
      await page.getByRole('button', { name: 'Connect Instagram' }).click();
      const panel = page.getByRole('dialog');
      const copy = panel.getByRole('button', { name: 'Copy pairing code' });
      await expect(copy).toHaveText('Copy code');
      await expect(copy).toBeInViewport();
      await copy.click();
      await expect(panel.getByRole('button', { name: 'Code copied' })).toHaveText('Copied');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(pairingCode);
      await expect(panel).toContainText('Sign in only at Instagram.com in the same Safari profile');
      await expect(panel.getByRole('listitem')).toHaveText([
        /Safari’s page menu.*UniLogin/,
        /Link a profile.*paste your code/,
        /Check the Instagram username.*approve.*return to this tab/,
      ]);
      await expect(panel).not.toContainText(/private link|computer|desktop|app store/i);
      await expect(panel.locator('a, input')).toHaveCount(0);
      await expect(panel).toContainText('Approval gives Unipile access to your Instagram session');
      await expect(panel.getByRole('timer')).toBeVisible();
      await expect(page).toHaveURL(original);
      expect(calls).toEqual([connect('pair')]);
      state.profile = activeProfile();
      await expect(panel.getByRole('button', { name: friend.name })).toBeVisible({ timeout: 8000 });
      expect(calls).toEqual([connect('pair')]);
    });

    test('a small iPhone can still use the code with clipboard access blocked', async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 568 });
      const { calls } = await mockPilot(page);
      await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
      await page.goto('/');
      await page.getByRole('button', { name: 'Connect Instagram' }).click();
      const panel = page.getByRole('dialog');
      await panel.getByRole('button', { name: 'Copy pairing code' }).click();
      await expect(panel).toContainText('Touch and hold the code');
      await expect(panel.locator('code')).toHaveText(pairingCode);
      await expect(panel.getByRole('button', { name: 'Code copied' })).toHaveCount(0);
      await panel.getByText('Need help approving?').click();
      await expect(panel).toContainText('Safari’s extension settings');
      expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(calls).toEqual([connect('pair')]);
    });

    test('Closing pairing cancels the pending request', async ({ page }) => {
      const { calls } = await mockPilot(page);
      await page.goto('/');
      await page.getByRole('button', { name: 'Connect Instagram' }).click();
      const panel = page.getByRole('dialog');
      await expect(panel).toContainText(pairingCode);
      await panel.getByRole('button', { name: 'Close' }).click();
      await expect(panel).toHaveCount(0);
      await expect.poll(() => calls).toEqual([connect('pair'), { action: 'cancel-handoff' }]);
    });

    test('A code expires and can be replaced without a login form', async ({ page }) => {
      const { calls } = await mockPilot(page);
      await page.clock.install();
      await page.goto('/');
      await page.getByRole('button', { name: 'Connect Instagram' }).click();
      const panel = page.getByRole('dialog');
      await expect(panel).toContainText(pairingCode);
      await page.clock.fastForward(310000);
      await expect(panel).not.toContainText(pairingCode);
      await expect(panel).toContainText('code expired');
      await page.clock.setSystemTime(new Date());
      await panel.getByRole('button', { name: 'Get a new code' }).click();
      await expect(panel).toContainText(pairingCode);
      expect(calls).toEqual([connect('pair'), connect('pair')]);
    });

    test('Phone pairing opens the picker and needs consent but no first name', async ({ page }) => {
      const { state, calls } = await mockPilot(page);
      await page.goto('/');
      await page.getByRole('button', { name: 'Connect Instagram' }).click();
      const panel = page.getByRole('dialog');
      await expect(panel).toContainText(pairingCode);
      await expect(panel.locator('a[href*="unipile"], a[href*="unilogin"]')).toHaveCount(0);
      await expect(panel.getByText(/Unipile/)).toBeVisible();
      await expect(panel.getByRole('timer')).toBeVisible();
      await expect(panel.locator('input')).toHaveCount(0);
      expect(
        await page.evaluate(() =>
          [location.href, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].join(''),
        ),
      ).not.toContain(pairingCode);
      expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      state.profile = activeProfile();
      await expect(panel).toContainText('@pilot', { timeout: 8000 });
      await expect(panel).not.toContainText(pairingCode);
      const enable = panel.getByRole('button', { name: 'Enable automatic messages' });
      await expect(enable).toBeDisabled();
      await panel.getByRole('button', { name: friend.name }).click();
      await enable.click();
      await expect(page.getByRole('link', { name: 'Open Instagram DMs' })).toHaveAttribute('href', inbox);
      expect(calls).toEqual([connect('pair'), { action: 'select', chatId: friend.id, consent: true }]);
    });

    test('An expired grant asks for extension approval without leaving the site', async ({ page }) => {
      const { state, calls } = await mockPilot(page);
      state.profile = { ...activeProfile(), active: false };
      await page.goto('/');
      await page.getByRole('button', { name: 'Reconnect Instagram' }).click();
      await expect(page.getByRole('dialog')).toContainText(pairingCode);
      await expect(page.getByText(/hosted sign-in|without the extension/)).toHaveCount(0);
      expect(calls).toEqual([connect('pair')]);
    });

    test('After a reload the original phone continues waiting without storing or reissuing a pairing code', async ({
      page,
    }) => {
      const { state, calls } = await mockPilot(page);
      await page.goto('/');
      await page.getByRole('button', { name: 'Connect Instagram' }).click();
      await expect(page.getByRole('dialog')).toContainText(pairingCode);
      await page.reload();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('Waiting for approval');
      await expect(dialog).not.toContainText(pairingCode);
      state.profile = activeProfile();
      delete state.pendingApprovalUntil;
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(dialog.getByRole('button', { name: friend.name })).toBeVisible();
      expect(calls).toEqual([connect('pair')]);
    });

    test('A renewed grant reconnects with a single tap on the same page', async ({ page }) => {
      const { state, calls } = await mockPilot(page, true);
      state.profile = { ...activeProfile('Matthew'), active: false };
      state.profile.chats.push({ ...friend, muted: false, syncFailed: false });
      await page.goto('/');
      const url = page.url();
      await page.getByRole('button', { name: 'Reconnect Instagram' }).click();
      await expect(page.getByRole('link', { name: 'Open Instagram DMs' })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page).toHaveURL(url);
      expect(calls).toEqual([connect('pair')]);
    });

    test('Preview five distinct message styles and save without messaging Instagram', async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 616 });
      const { state, calls } = await mockPilot(page);
      state.profile = activeProfile('Matthew');
      await page.goto('/');
      const open = page.getByRole('button', { name: 'Message style' });
      await open.click();
      const dialog = page.getByRole('dialog');
      const previews = new Set<string>();
      for (let i = 1; i <= 5; i++) {
        const choice = dialog.getByRole('button', { name: new RegExp('Style ' + i) });
        await choice.click();
        await expect(choice).toHaveAttribute('aria-pressed', 'true');
        const preview = await dialog.locator('.message-sample').innerText();
        expect(
          await dialog.evaluate(
            (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
          ),
        ).toBe(true);
        expect(preview).toContain("❤️ to confirm\n- matthew's personal assistant");
        expect(preview).toMatch(/friday, jan 8.*3pm/);
        expect(preview).toContain('at The Keg');
        expect(preview).not.toMatch(/✅|reply yes/);
        previews.add(preview);
      }
      expect(previews.size).toBe(5);
      expect(calls).toEqual([]);
      await dialog.getByRole('button', { name: 'Save style' }).click();
      await expect(dialog).toHaveCount(0);
      await open.click();
      await expect(dialog.getByRole('button', { name: /Style 5/ })).toHaveAttribute('aria-pressed', 'true');
      expect(calls).toEqual([{ action: 'style', style: 5 }]);
    });

    test('Plans show the next step in Instagram and hide stale confirmations during changes', async ({
      page,
    }) => {
      const { state, calls } = await mockPilot(page);
      const plan = (title: string, status: PlanCard['status'], location?: string): PlanCard => ({
        id: title,
        title,
        status,
        location,
        startsAt: '2027-01-08T14:00:00Z',
        timeZone: timezone,
        reminderAt: null,
        chatId: friend.id,
        chat: friend.name,
        count: status === 'confirmed' ? 2 : 1,
        total: 2,
        failure: null,
        copyText: null,
      });
      state.profile = {
        ...activeProfile('Matthew'),
        all: true,
        allowAll: true,
        plans: [
          plan('Coffee', 'confirmed'),
          plan('Lunch', 'deciding', 'The Keg'),
          plan('Shopping', 'rescheduling', 'Metrotown'),
          { ...plan('Movie', 'rescheduling'), needs: 'where' },
          plan('Dinner', 'approving', 'Earls'),
          plan('Tea', 'confirming', 'JJ Bean'),
          plan('Breakfast', 'suggested'),
          plan('Brunch', 'suggested', 'Breka'),
        ],
      };
      await page.clock.install();
      await page.goto('/');
      const card = (title: string) =>
        page.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
      await expect(card('Coffee')).toContainText('Add a place in the chat');
      await expect(card('Lunch')).toContainText('just cancel');
      await expect(card('Lunch')).toContainText('The Keg');
      await expect(card('Shopping')).toContainText('Suggest a new day');
      await expect(card('Movie')).toContainText('Suggest a new meeting place');
      await expect(card('Dinner')).toContainText('Only you can approve');
      await expect(card('Dinner')).toContainText('Earls');
      await expect(card('Tea')).toContainText('1 of 2 confirmed');
      await expect(card('Tea')).toContainText('React ❤️');
      await expect(page.getByRole('article').filter({ hasText: '1 of 2 confirmed' })).toHaveCount(1);
      await expect(page.getByRole('button', { name: 'Ask in Instagram' })).toHaveCount(2);
      await card('Breakfast').getByRole('button', { name: 'Ask in Instagram' }).click();
      await expect(page.getByRole('dialog')).toContainText('Confirm breakfast?');
      await expect(page.getByRole('dialog')).not.toContainText(' at .');
      await page.keyboard.press('Escape');
      await card('Brunch').getByRole('button', { name: 'Ask in Instagram' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('Breka');
      state.profile.plans = [plan('Brunch', 'approving', 'Earls')];
      await page.clock.fastForward(11000);
      await expect(dialog).toContainText('Plan changed');
      await expect(dialog.getByRole('button', { name: 'Send in Instagram' })).toHaveCount(0);
      expect(calls).toEqual([]);
    });

    test('An active account with a chat can go straight to Instagram', async ({ page }) => {
      const { state, calls } = await mockPilot(page);
      state.profile = activeProfile();
      state.profile.chats.push({ ...friend, muted: false, syncFailed: false });
      await page.goto('/');
      await expect(page.getByRole('link', { name: 'Open Instagram DMs' })).toHaveAttribute('href', inbox);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(calls).toEqual([]);
    });
  });
});

test('Private invite, pilot selection, and backup reminder controls', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 });
  const state: SetupState = { signedIn: true, ready: true, ai: false, profile: activeProfile('Matt') };
  const calls: string[] = [];
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === '/api/status') return r.fulfill({ json: state });
    if (path === '/api/chats') return r.fulfill({ json: { items: [friend] } });
    const body = r.request().postDataJSON();
    calls.push(body.action || 'unlock');
    if (body.action === 'select') {
      expect(body).toMatchObject({ consent: true, chatId: '1' });
      state.profile!.chats.push({ ...friend, muted: false, syncFailed: false });
    }
    if (body.action === 'calendar')
      state.profile!.calendar = body.enabled ? 'https://example.com/calendar.ics' : null;
    if (body.action === 'pause') state.profile!.paused = body.paused;
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto('/#invite=private-link');
  await page.getByText('Choose a conversation').click();
  expect(page.url()).not.toContain('private-link');
  const activate = page.getByText('Enable automatic messages');
  await expect(activate).toBeDisabled();
  await page.getByText('Maya').click();
  await activate.click();
  await expect(page.getByText('Ready for your next plan')).toBeVisible();
  await page.getByText('Private calendar').click();
  await page.getByText('Create private link').click();
  await expect(page.getByRole('link', { name: 'Subscribe in Calendar' })).toHaveAttribute(
    'href',
    'webcal://example.com/calendar.ics',
  );
  await page.getByText('Revoke link').click();
  await page.getByText('Pause', { exact: true }).click();
  await page.getByText('Pause IG bot').click();
  await page.getByText('Resume').click();
  await expect(page.getByText('Ready for your next plan')).toBeVisible();
  expect(calls).toEqual(['unlock', 'select', 'calendar', 'calendar', 'pause', 'pause']);
});

test('the new sign-in screen unlocks an existing account and its homepage needs no new grant', async ({
  page,
}) => {
  const state: SetupState = { ready: true, signedIn: false, ai: true, inboxDefault: true };
  const calls: string[] = [];
  await page.setViewportSize({ width: 375, height: 760 });
  await page.route('**/api/**', (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === '/api/status') return r.fulfill({ json: state });
    calls.push(path);
    expect(path).toBe('/api/unlock');
    expect(r.request().postDataJSON()).toEqual({ invite: 'example-only' });
    state.signedIn = true;
    state.profile = { ...activeProfile(), all: true, allowAll: true };
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Log in' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Sign in to IG bot');
  await expect(dialog.locator('input')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Use a pilot code' }).click();
  await expect(dialog.locator('input[type=tel]')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Continue' })).toBeDisabled();
  const code = dialog.getByLabel('Pilot code');
  await code.fill('example-only');
  await code.press('Enter');
  await expect(page.getByRole('heading', { name: 'Your plans', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'IG bot home' }).click();
  await expect(page.locator('.landing__hero')).toBeVisible();
  await page.reload();
  const plans = page.locator('.landing__cta-link');
  await expect(plans).toHaveText('Open Instagram DMs');
  await expect(plans).toHaveAttribute('href', inbox);
  await page.getByRole('button', { name: 'Your plans' }).click();
  await expect(page.getByRole('link', { name: 'Open Instagram DMs' })).toHaveAttribute('href', inbox);
  await expect(page).toHaveURL(/\/$/);
  expect(calls).toEqual(['/api/unlock']);
});

test('the landing page keeps the button on screen as the examples scroll', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('.landing__cta[data-placed]')).toBeAttached();
  const cta = page.locator('.landing__cta-link');
  const slot = page.locator('.landing__cta-slot');
  await expect
    .poll(async () => {
      const [a, b] = await Promise.all([cta.boundingBox(), slot.boundingBox()]);
      return a && b ? Math.abs(a.y + a.height / 2 - b.y - b.height / 2) : 1000;
    })
    .toBeLessThan(2);
  const lunch = page.getByRole('button', { name: /grab lunch/ });
  await lunch.press('Enter');
  await expect(lunch).toHaveClass(/is-reacting/);
  for (const image of await page.locator('figure img').all()) {
    await image.scrollIntoViewIfNeeded();
    await image.evaluate(async (el) => await (el as HTMLImageElement).decode());
    await expect(cta).toBeInViewport();
  }
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expect(page.locator('.landing__cta[data-landed]')).toBeAttached();
  await expect(page.getByRole('link', { name: 'Pilot guide' })).toBeInViewport();
  await cta.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(errors).toEqual([]);
});
