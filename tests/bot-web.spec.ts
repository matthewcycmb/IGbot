import { expect, test, type Page } from '@playwright/test';
import type { ActionCard, SetupState } from '../src/shared';

const groups = [
  { id: '1', name: 'Friday crew', group: true },
  { id: '2', name: 'Hikers', group: true },
];
const zone = 'America/Vancouver';
const sampleAction: ActionCard = {
  id: 'request-1',
  kind: 'flight',
  chat: groups[0].name,
  request: 'one ticket from Vancouver to Toronto',
  url: 'https://www.ca.kayak.com/flights/YVR-YTO',
  canQuote: true,
  state: 'ready',
};
const sampleQuote = {
  summary: 'Vancouver to Toronto · One traveller',
  terms: 'Carry-on included. No refunds.',
  total: '249.85',
  currency: 'CAD',
  expiresAt: '2090-07-09T02:00:00Z',
};

async function mockBot(page: Page) {
  const state: SetupState = { ready: true, signedIn: true, ai: true, botHandle: 'crew.bot' };
  const profile: NonNullable<SetupState['profile']> = {
    account: '@crew.bot',
    name: 'Hugo',
    timezone: zone,
    active: true,
    paused: false,
    worker: true,
    calendar: null,
    all: false,
    allowGroups: true,
    allowAll: false,
    chats: [],
    plans: [],
  };
  const calls: unknown[] = [];
  await page.route('https://**', (route) => route.abort());
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/unlock') return route.fulfill({ json: { ok: true } });
    if (path === '/api/status') return route.fulfill({ json: state });
    if (path === '/api/chats') {
      const items = [...groups, { id: '3', name: 'Private DM', group: false }];
      return route.fulfill({ json: { items } });
    }
    expect(path).toBe('/api/control');
    const body = request.postDataJSON();
    calls.push(body);
    if (body.action === 'bot-action') {
      const item = profile.actions!.find((candidate) => candidate.id === body.id)!;
      if (body.op === 'quote') {
        item.state = 'quoted';
        item.quote = sampleQuote;
        item.approval = 'private-quote-token';
      } else if (body.op === 'dismiss') {
        profile.actions = profile.actions!.filter((candidate) => candidate.id !== body.id);
      } else if (body.op === 'approve' && item.kind === 'browser') {
        item.state = 'confirmed';
      } else if (body.op === 'approve' && !item.quote?.test) {
        item.state = 'unknown';
      } else {
        expect(['check', 'approve']).toContain(body.op);
        item.state = 'confirmed';
        item.reference = 'TEST-RECEIPT';
      }
      return route.fulfill({ json: { ok: true } });
    }
    if (body.action === 'connect') {
      expect(body.method).toBe('hosted');
      state.profile = profile;
      profile.active = true;
      return route.fulfill({ json: { url: '/?link=pending' } });
    }
    if (body.action === 'select') {
      const group = groups.find(({ id }) => id === body.chatId)!;
      profile.chats.push({ ...group, muted: false, syncFailed: false });
    } else {
      expect(['mute', 'unmute']).toContain(body.action);
      profile.chats.find(({ id }) => id === body.chatId)!.muted = body.action === 'mute';
    }
    return route.fulfill({ json: { ok: true } });
  });
  return { calls, state, profile };
}

test.use({ timezoneId: 'Europe/Paris', viewport: { width: 390, height: 844 } });

for (const width of [390, 1440]) {
  test(`Hugo privacy and deletion instructions work without login or JavaScript at ${width}px`, async ({
    browser,
  }) => {
    test.skip(process.env.HUGO_DASHBOARD !== '1', 'Requires the dedicated Hugo website build');
    const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width, height: 844 } });
    try {
      for (const [path, heading, other] of [
        ['privacy-policy', 'Hugo privacy policy', 'data-deletion'],
        ['data-deletion', 'Delete your Hugo data', 'privacy-policy'],
        ['support', 'Hugo support', 'privacy-policy'],
      ]) {
        expect((await page.goto('/' + path))?.status()).toBe(200);
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
        const article = page.getByRole('article');
        await expect(article).toContainText('Hugo stop');
        await expect(article).toContainText('unsubscribe');
        if (path === 'support') {
          for (const command of ['talk to a human', 'report a problem', 'delete my data'])
            await expect(article).toContainText(command);
        }
        await expect(article).not.toContainText(/UniLogin|IG bot|pilot code/);
        await expect(
          article.locator('a[href="https://www.instagram.com/hugothedog.co/"]').first(),
        ).toBeVisible();
        await expect(article.locator(`a[href="/${other}"]`).first()).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        if (path === 'privacy-policy') {
          for (const provider of ['Meta', 'Unipile', 'OpenAI', 'Moonshot AI', 'Supabase', 'Vercel'])
            await expect(article).toContainText(provider);
        } else await expect(article).toContainText('reviews requests manually');
      }
    } finally {
      await page.close();
    }
  });
}

test('dedicated profile connects on Vancouver time and approves groups individually', async ({ page }) => {
  const { calls } = await mockBot(page);
  await page.goto('/');
  await expect(page.getByRole('main')).toContainText('@crew.bot');
  await page.getByRole('button', { name: 'Privacy' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('up to 20 messages');
  await expect(dialog).toContainText('Moonshot AI may retain the text');
  await expect(dialog.getByRole('link', { name: 'Hugo privacy policy' })).toHaveAttribute(
    'href',
    '/privacy-policy',
  );
  await expect(dialog.getByRole('link', { name: 'request data deletion' })).toHaveAttribute(
    'href',
    '/data-deletion',
  );
  await expect(dialog.getByRole('link', { name: 'OpenRouter' })).toHaveAttribute(
    'href',
    'https://openrouter.ai/docs/guides/privacy/data-collection',
  );
  await expect(dialog).not.toContainText('UniLogin');
  await expect(dialog).not.toContainText('masked excerpts');
  await dialog.getByRole('button', { name: 'Got it' }).click();
  await page.getByRole('button', { name: 'Set up Hugo' }).click();
  await expect(dialog.getByLabel('Instagram username')).toHaveValue('crew.bot');
  await expect(dialog).toContainText('Groups stay off');
  await dialog.getByRole('button', { name: 'Connect Instagram' }).click();
  await expect(dialog).toContainText('Choose a group');
  await expect(dialog).toContainText('past 24 hours');
  await expect(dialog).toContainText('Hugo sends one introduction');
  await expect(dialog).toContainText('just your latest question or greeting');
  const preview = dialog.getByText('Preview Hugo’s first message');
  await preview.click();
  await expect(dialog.getByText(/hey, i'm hugo 🐶/)).toBeVisible();
  await expect(dialog).toContainText("reply to me or tag @hugo and i'll respond.");
  await expect(dialog).toContainText('anyone can send “hugo stop” to mute me for the group.');
  await preview.click();
  await expect(dialog).not.toContainText('Private DM');
  const approve = dialog.getByRole('button', { name: 'Approve this group' });
  await expect(approve).toBeDisabled();
  expect(calls).toEqual([
    { action: 'connect', method: 'hosted', consent: true, timezone: zone, handle: 'crew.bot' },
  ]);
  await dialog.getByRole('button', { name: groups[0].name }).click();
  await approve.click();
  await page.getByRole('button', { name: 'Approve another group' }).click();
  await expect(dialog).not.toContainText(groups[0].name);
  await dialog.getByRole('button', { name: groups[1].name }).click();
  await approve.click();
  await expect(page.getByRole('main')).toContainText('Hikers');
  expect(calls.slice(1)).toEqual(groups.map(({ id }) => ({ action: 'select', chatId: id, consent: true })));
  await expect(page.getByText(/Message style|Private calendar|one friend|your inbox/i)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('private bot link opens direct sign-in on mobile even after a legacy pairing attempt', async ({
  page,
}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { value: 'iPhone Mobile' }));
  const { calls, state } = await mockBot(page);
  state.pendingApprovalUntil = new Date(Date.now() + 300_000).toISOString();
  await page.goto('/#invite=synthetic');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Unipile’s website');
  await expect(dialog).not.toContainText(/UniLogin|pairing|extension|Instagram.com first/i);
  await expect(dialog.locator('input[type=password]')).toHaveCount(0);
  const username = dialog.getByLabel('Instagram username');
  const connect = dialog.getByRole('button', { name: 'Connect Instagram' });
  await username.fill('@invalid..name');
  await expect(connect).toBeDisabled();
  await username.fill('@Friday_crew.23');
  await connect.click();
  await expect(dialog).toContainText('Choose a group');
  expect(calls).toEqual([
    { action: 'connect', method: 'hosted', consent: true, timezone: zone, handle: 'friday_crew.23' },
  ]);
});

test('reconnecting uses the assigned account without a username override', async ({ page }) => {
  const { calls, profile, state } = await mockBot(page);
  state.profile = profile;
  profile.active = false;
  await page.goto('/');
  await page.getByRole('button', { name: 'Reconnect Instagram' }).click();
  await expect(page.getByRole('dialog')).toContainText('Choose a group');
  await expect(page.getByLabel('Instagram username')).toHaveCount(0);
  expect(calls).toEqual([{ action: 'connect', method: 'hosted', consent: true, timezone: zone }]);
});

test('group dashboard explains confirmations, both reminders and irreversible opt-outs', async ({ page }) => {
  const { calls, profile, state } = await mockBot(page);
  state.profile = profile;
  profile.chats = groups.map((group, i) => ({
    ...group,
    muted: i === 1,
    stopped: i === 1,
    syncFailed: false,
  }));
  const plan = {
    id: 'sushi',
    title: 'Sushi',
    timeZone: zone,
    chatId: groups[0].id,
    chat: groups[0].name,
    failure: null,
    copyText: null,
    startsAt: '2090-07-09T02:00:00Z',
    count: 2,
    total: 2,
    reminderAt: '2090-07-08T02:00:00Z',
    secondReminderAt: '2090-07-09T00:00:00Z',
    status: 'confirmed' as const,
  };
  profile.plans = [
    plan,
    { ...plan, id: 'movie', title: 'Movie', status: 'confirming', count: 1, total: 1, openInvite: true },
  ];
  await page.goto('/');
  const article = page.getByRole('article');
  await expect(article.first()).toContainText(/Upcoming reminders.*7:00\s*PM.*5:00\s*PM/);
  await expect(article.last()).toContainText('1 of 2 confirmed');
  await expect(article.last()).toContainText('requester and one friend');
  await expect(page.getByText('Opted out')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unmute' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Mute', exact: true }).click();
  await page.getByRole('button', { name: 'Mute conversation' }).click();
  await page.getByRole('button', { name: 'Unmute', exact: true }).click();
  await page.getByRole('button', { name: 'Unmute group' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(calls).toEqual([
    { action: 'mute', chatId: '1' },
    { action: 'unmute', chatId: '1' },
  ]);
});

async function openRequests(page: Page, items: ActionCard[]) {
  const { profile, state, calls } = await mockBot(page);
  state.profile = profile;
  profile.chats = [{ ...groups[0], muted: false, syncFailed: false }];
  profile.actions = items;
  await page.goto('/');
  const review = page.getByRole('region', { name: 'Bookings and purchases' });
  await expect(review).toBeVisible();
  return { review, calls };
}

test('limited Instagram history pauses approval but still allows dismissal', async ({ page }) => {
  const { profile, state, calls } = await mockBot(page);
  state.profile = profile;
  profile.historyRetryAt = '2026-12-28T21:21:18Z';
  profile.missedReplies = 1;
  profile.chats = [{ ...groups[0], muted: false, syncFailed: false }];
  profile.actions = [{ ...sampleAction, state: 'quoted', quote: sampleQuote, approval: 'unused' }];
  await page.goto('/');
  await expect(page.getByText(/Instagram limited message history/)).toContainText(/2:21 PM/i);
  await expect(page.getByText(/Undelivered group replies/)).toContainText('1');
  const review = page.getByRole('region', { name: 'Bookings and purchases' });
  await review.getByRole('checkbox', { name: /reviewed the details/ }).check();
  await expect(review.getByRole('button', { name: 'Approve CAD 249.85' })).toBeDisabled();
  await review.getByRole('button', { name: 'Dismiss' }).click();
  await expect(review).toHaveCount(0);
  expect(calls).toEqual([{ action: 'bot-action', id: sampleAction.id, op: 'dismiss' }]);
});

test('the operator can see the last reported history window without a new provider request', async ({
  page,
}) => {
  const { profile, state, calls } = await mockBot(page);
  state.profile = profile;
  profile.chats = [{ ...groups[0], muted: false, syncFailed: false }];
  profile.tools = { email: false, calendar: false, task: false, table: false };
  profile.historyUsage = {
    allowance: 3000,
    remaining: 2895,
    checkedAt: '2026-12-28T01:57:00Z',
    resetAt: '2026-12-28T21:21:18Z',
  };
  await page.goto('/');
  await page.getByText('Connected services & usage').click();
  const counters = page.getByText(/Instagram history ·/);
  await expect(counters).toContainText(/2,895 of 3,000 reads left/);
  await expect(counters).toContainText(/2:21 PM/i);
  expect(calls).toEqual([]);
});

test('operator can review delivery, speed and AI spending without requesting chat history', async ({
  page,
}) => {
  const { profile, state, calls } = await mockBot(page);
  state.profile = profile;
  profile.chats = [{ ...groups[0], muted: false, syncFailed: false }];
  profile.tools = { email: false, calendar: false, task: false, table: false };
  profile.usage = { model: 'mock-model', calls: 51, searches: 4, usd: 6.1, unpriced: 2 };
  profile.monitor = {
    reports: [
      {
        reference: '12345678abcdef01',
        channel: 'Meta DM',
        title: 'Receipt unverified',
        action: 'Reconcile with the merchant before any retry.',
        at: '2026-12-28T09:00:00Z',
      },
    ],
    deliveries: { sent: 12, failed: 4, overdue: 1 },
    replyP95Ms: 9250,
    unavailable: false,
    highSpend: true,
    incompleteSpend: true,
    lowHistory: false,
    highFailureRate: true,
    slowReplies: true,
  };
  await page.goto('/');
  const warnings = page.getByRole('status');
  await expect(warnings).toContainText('Estimated AI spending reached');
  await expect(warnings).toContainText('delivery failure rate');
  await expect(warnings).toContainText('Reply times reached');
  await expect(warnings).toContainText('past their scheduled send time');
  await page.getByText('Task reports · 1').click();
  await expect(page.getByText('Receipt unverified')).toBeVisible();
  await expect(page.getByText('Reference 12345678abcdef01')).toBeVisible();
  await page.getByText('Connected services & usage').click();
  const delivery = page.getByRole('region', { name: 'Message delivery' });
  await expect(delivery).toContainText('Past hour · 12 sent · 4 failed');
  await expect(delivery).toContainText('Delayed by over 90 seconds right now · 1');
  await expect(delivery).toContainText('Reply time (p95) · 9.25 s over the past 15 minutes');
  await expect(page.getByText(/51 AI calls/)).toContainText('4 web searches · about US$6.10000');
  await expect(page.getByText('Some calls have no price yet.', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  expect(calls).toEqual([]);

  // Even an inconsistent cached profile must disappear after sign-out.
  state.signedIn = false;
  await page.reload();
  await expect(page.getByRole('button', { name: 'Set up Hugo' })).toBeVisible();
  await expect(page.getByText('Connected services & usage')).toHaveCount(0);
  await expect(page.getByText(/mock-model|Estimated AI spending|Reply time \(p95\)/)).toHaveCount(0);
  await expect(page.getByText(/Task reports|12345678abcdef01/)).toHaveCount(0);
});

test('no reply samples and unavailable metrics never appear as zero-second replies', async ({ page }) => {
  const { profile, state, calls } = await mockBot(page);
  state.profile = profile;
  profile.tools = { email: false, calendar: false, task: false, table: false };
  profile.monitor = {
    deliveries: { sent: 0, failed: 0, overdue: 0 },
    replyP95Ms: null,
    unavailable: false,
    highSpend: false,
    incompleteSpend: true,
    lowHistory: false,
    highFailureRate: false,
    slowReplies: false,
  };
  await page.goto('/');
  await page.getByText('Connected services & usage').click();
  const delivery = page.getByRole('region', { name: 'Message delivery' });
  await expect(delivery).toContainText('after five replies');
  await expect(page.getByText('AI cost tracking is off.')).toBeVisible();
  profile.monitor.unavailable = true;
  profile.monitor.deliveries = null;
  await page.reload();
  await page.getByText('Connected services & usage').click();
  await expect(delivery).toContainText('Some activity data is unavailable');
  await expect(delivery).not.toContainText(/0 sent|0 s |after five replies/);
  expect(calls).toEqual([]);
});

test('a public site requires one explicit review before sharing a link with the group', async ({ page }) => {
  const item: ActionCard = {
    ...sampleAction,
    kind: 'browser',
    url: '',
    canQuote: false,
    request: 'https://harborcafe.ca · menu',
    approval: 'one-visit',
  };
  const { review, calls } = await openRequests(page, [item]);
  await expect(review).toContainText(item.chat);
  await expect(review).toContainText(item.request);
  await expect(review.getByRole('link')).toHaveCount(0);
  await expect(review.getByRole('textbox')).toHaveCount(0);
  const approve = review.getByRole('button', { name: 'Approve once' });
  await expect(approve).toBeDisabled();
  await review.getByRole('checkbox', { name: /share the link with this group/ }).check();
  expect(calls).toEqual([]);
  await approve.click();
  await expect(review).toContainText('Hugo found a page');
  await expect(approve).toHaveCount(0);
  expect(calls).toEqual([{ action: 'bot-action', id: item.id, op: 'approve', approval: item.approval }]);
});

test('private review requires a separate approval and cannot retry an unverified payment', async ({
  page,
}) => {
  const { review, calls } = await openRequests(page, [{ ...sampleAction }]);
  const command = { action: 'bot-action', id: sampleAction.id };
  await expect(review).toContainText(sampleAction.chat);
  await expect(review).toContainText(sampleAction.request);
  await expect(review.getByRole('button', { name: /Approve/ })).toHaveCount(0);
  await review.getByRole('button', { name: 'Get quote' }).click();
  await expect(review).toContainText(sampleQuote.summary);
  await expect(review).toContainText(sampleQuote.terms);
  await expect(review).not.toContainText('private-quote-token');
  const approve = review.getByRole('button', { name: 'Approve CAD 249.85' });
  await expect(approve).toBeDisabled();
  await review.getByRole('checkbox', { name: /reviewed the details/ }).check();
  await expect(approve).toBeEnabled();
  expect(calls).toEqual([{ ...command, op: 'quote' }]);
  await approve.click();
  await expect(review).toContainText('Unverified');
  await expect(review.getByRole('button')).toHaveCount(1);
  await review.getByRole('button', { name: 'Check status' }).click();
  await expect(review).toContainText('Confirmed');
  await expect(review).toContainText('TEST-RECEIPT');
  await expect(review.getByRole('button')).toHaveCount(0);
  expect(calls).toEqual([
    { ...command, op: 'quote' },
    { ...command, op: 'approve', approval: 'private-quote-token' },
    { ...command, op: 'check' },
  ]);
});

test('only direct OpenTable quotes require OpenTable consent, even with the same search link', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const table: ActionCard = {
    ...sampleAction,
    kind: 'restaurant',
    request: 'Dinner for 4',
    url: 'https://www.opentable.ca/',
    state: 'quoted',
    approval: 'venue-approval',
  };
  const quote = {
    ...sampleQuote,
    test: true,
    summary: 'Dinner for 4 at 7 pm',
    terms: 'Please arrive on time.',
    total: '0.00',
  };
  const { review, calls } = await openRequests(page, [
    { ...table, id: 'ot', approval: 'ot-approval', quote: { ...quote, provider: 'opentable' } },
    { ...table, id: 'venue', quote },
  ]);
  const direct = review.getByRole('article').filter({ hasText: 'OpenTable Terms of Use' });
  const venue = review.getByRole('article').filter({ hasNotText: 'OpenTable Terms of Use' });
  await expect(direct.getByRole('link', { name: 'OpenTable Terms of Use' })).toHaveAttribute(
    'href',
    'https://www.opentable.ca/c/en/legal/terms-and-conditions/',
  );
  await expect(direct.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute(
    'href',
    'https://www.opentable.ca/c/en/legal/privacy-policy/',
  );
  await expect(venue.getByRole('link')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const approve = direct.getByRole('button', { name: /Approve/ });
  const consent = direct.getByRole('checkbox', { name: /agree to .*OpenTable/ });
  await venue.getByRole('checkbox').check();
  await expect(approve).toBeDisabled();
  await consent.check();
  await expect(approve).toBeEnabled();
  await consent.uncheck();
  await expect(approve).toBeDisabled();
  expect(calls).toHaveLength(0);
  await consent.check();
  await approve.click();
  await expect(direct).toContainText('Confirmed');
  await venue.getByRole('button', { name: /Approve/ }).click();
  await expect(venue).toContainText('Confirmed');
  expect(calls).toEqual([
    { action: 'bot-action', id: 'ot', op: 'approve', approval: 'ot-approval', acceptOpenTable: true },
    { action: 'bot-action', id: 'venue', op: 'approve', approval: 'venue-approval' },
  ]);
});

test('a quote expiring during review can only be dismissed', async ({ page }) => {
  await page.clock.install({ time: new Date(Date.parse(sampleQuote.expiresAt) - 60000) });
  const { review, calls } = await openRequests(page, [
    { ...sampleAction, state: 'quoted', quote: sampleQuote, approval: 'expiring' },
  ]);
  await review.getByRole('checkbox').check();
  await expect(review.getByRole('button', { name: /Approve CAD/ })).toBeEnabled();
  await page.clock.fastForward(61000);
  await expect(review).toContainText('Quote expired');
  await expect(review.getByRole('button')).toHaveCount(1);
  await review.getByRole('button', { name: 'Dismiss' }).click();
  await expect(review).toHaveCount(0);
  expect(calls).toEqual([{ action: 'bot-action', id: sampleAction.id, op: 'dismiss' }]);
});

test('test quotes and external checkout links remain distinct on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const { review, calls } = await openRequests(page, [
    { ...sampleAction, state: 'quoted', approval: 'test-only', quote: { ...sampleQuote, test: true } },
    {
      ...sampleAction,
      id: 'stay',
      kind: 'stay',
      canQuote: false,
      request: 'cabin in Whistler',
      url: 'https://www.airbnb.ca/s/Whistler/homes',
    },
    { ...sampleAction, id: 'unsafe', kind: 'purchase', canQuote: false, url: 'javascript:alert(1)' },
  ]);
  await expect(review).toContainText('Test mode');
  await expect(review).toContainText('No real charge or booking');
  await expect(review.getByRole('link')).toHaveCount(1);
  const external = review.getByRole('link', { name: 'Browse stays' });
  await expect(external).toHaveAttribute('href', 'https://www.airbnb.ca/s/Whistler/homes');
  await expect(external).toHaveAttribute('rel', /noreferrer/);
  await expect(review.getByRole('button', { name: 'Get quote' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await review.getByRole('checkbox').check();
  await review.getByRole('button', { name: 'Approve test CAD 249.85' }).click();
  await expect(review).toContainText('Test · Confirmed');
  expect(calls).toEqual([
    { action: 'bot-action', id: sampleAction.id, op: 'approve', approval: 'test-only' },
  ]);
});

test('direct messages have their own status and do not require an approved group', async ({ page }) => {
  const { state, profile } = await mockBot(page);
  state.profile = profile;
  state.directMessages = true;
  await page.setViewportSize({ width: 375, height: 820 });
  await page.goto('/');
  const dm = page.getByRole('region', { name: 'Private messages' });
  await expect(dm.getByText('On', { exact: true })).toBeVisible();
  await expect(dm).toContainText('voice note');
  await expect(dm).toContainText('No mention needed');
  await expect(page.getByRole('link', { name: 'Open Instagram DMs' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  profile.paused = true;
  await page.reload();
  await expect(dm).toContainText('On hold');
  state.directMessages = false;
  await page.reload();
  await expect(dm).toHaveCount(0);
});

test('Gmail only saves a draft after recipient review and invalidates review on edit', async ({ page }) => {
  const { review, calls } = await openRequests(page, [
    {
      ...sampleAction,
      kind: 'email',
      request: 'Dinner | see you at 7',
      url: '',
      approval: 'private-draft-token',
      canQuote: false,
    },
  ]);
  const submit = review.getByRole('button', { name: 'Save draft' });
  const address = review.getByRole('textbox', { name: 'Recipient for this draft' });
  await expect(submit).toBeDisabled();
  await expect(review).not.toContainText('private-draft-token');
  await address.fill('first@example.org');
  await review.getByRole('checkbox').check();
  await expect(submit).toBeEnabled();
  await address.fill('second@example.org');
  await expect(submit).toBeDisabled();
  expect(calls).toHaveLength(0);
  await review.getByRole('checkbox').check();
  await submit.click();
  await expect(review).toContainText('Check the connected app');
  await expect(submit).toHaveCount(0);
  expect(calls).toEqual([
    {
      action: 'bot-action',
      id: sampleAction.id,
      op: 'approve',
      approval: 'private-draft-token',
      recipient: 'second@example.org',
    },
  ]);
});

test('venue email approval keeps checking the thread optional and separate from sending', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const { review, calls } = await openRequests(page, [
    {
      ...sampleAction,
      kind: 'restaurant',
      channel: 'venue-email',
      state: 'quoted',
      request: 'Kosoo, Robson · 4 people · 2090-05-03 at 19:00',
      approval: 'signed',
      quote: {
        ...sampleQuote,
        provider: 'venue-email',
        summary: 'To: venue@example.invalid · Subject: Booking · Message: Please reserve a table for four.',
        terms: 'Sends one email only.',
        total: '0.00',
      },
    },
  ]);
  const send = review.getByRole('button', { name: 'Send reservation request' });
  await expect(send).toBeDisabled();
  const watch = review.getByRole('checkbox', { name: /check only this Gmail thread/ });
  await expect(watch).not.toBeChecked();
  await watch.check();
  await expect(send).toBeDisabled();
  await review.getByRole('checkbox', { name: /Send this request once/ }).check();
  await expect(send).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect(calls.length).toBe(0);
  await send.click();
  await expect(review).toContainText('Unverified');
  expect(calls).toEqual([
    {
      action: 'bot-action',
      op: 'approve',
      id: 'request-1',
      approval: 'signed',
      confirmContact: 'venue-email',
      watchReply: true,
    },
  ]);
  await expect(review.getByRole('button', { name: /Send reservation request|Check status/ })).toHaveCount(0);
});

test('a restaurant call needs an explicit acceptance of its cost and recording', async ({ page }) => {
  const { review, calls } = await openRequests(page, [
    {
      ...sampleAction,
      kind: 'restaurant',
      channel: 'phone',
      state: 'quoted',
      request: 'Kosoo, Robson · 4 people · 2090-05-03 at 19:00',
      approval: 'signed',
      quote: {
        ...sampleQuote,
        provider: 'phone',
        summary: 'Kosoo Robson, 1128 Robson Street',
        terms: 'One recorded call.',
        currency: 'USD',
        total: '1.00',
      },
    },
  ]);
  const submit = review.getByRole('button', { name: 'Call the restaurant' });
  await expect(submit).toBeDisabled();
  await expect(review).toContainText('USD 1.00');
  await review.getByRole('checkbox', { name: /recorded AI call/ }).check();
  await submit.click();
  await expect(review).toContainText('Unverified');
  expect(calls).toEqual([
    { action: 'bot-action', op: 'approve', id: 'request-1', approval: 'signed', confirmContact: 'phone' },
  ]);
});
