import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { chromium, type Page } from 'playwright';
import { browserbase, Stagehand, type Action, type StagehandBrowser } from '@browserbasehq/stagehand';
import { stagehandChoice } from '../src/server/web-agent-stagehand';

const labels = ['Home', 'See openings', 'Cancellation policy'];
const action = {
  selector: 'xpath=/html[1]/body[1]/button[2]',
  method: 'click',
  arguments: [],
  description: 'do not repeat',
};
const signal = new AbortController().signal;
function setup(t: TestContext, page?: Page) {
  const env = process.env;
  process.env = { NODE_ENV: 'test', HUGO_WEB_AGENT: '1', BROWSERBASE_API_KEY: 'test-browserbase-key' };
  t.after(() => {
    process.env = env;
  });
  const state = {
    actions: [action] as Action[],
    acted: [] as Action[],
    closes: [] as string[],
    success: true,
    afterObserve: () => {},
    selected: '1',
    url: 'about:blank',
  };
  const inert = {
    url: async () => state.url,
    evaluate: async (_: unknown, values: unknown) => (values ? undefined : state.selected),
  };
  const launch = t.mock.method(
    browserbase,
    'launch',
    async () =>
      ({
        context: { newPage: async () => page ?? inert },
        close: async () => {
          state.closes.push('browser');
        },
      }) as unknown as StagehandBrowser,
  );
  const create = t.mock.method(
    Stagehand,
    'create',
    async () =>
      ({
        observe: async () => {
          state.afterObserve();
          return { data: state.actions };
        },
        act: async (input: Action) => {
          state.acted.push(input);
          if (page) await page.locator(input.selector).click({ timeout: 1000 });
          return { data: { success: state.success } };
        },
        close: async () => {
          state.closes.push('stagehand');
        },
      }) as unknown as Stagehand,
  );
  return { state, launch, create };
}

test('Stagehand uses Browserbase gateway in a private, ephemeral session and acts only on the validated index', async (t) => {
  const { state, launch, create } = setup(t);
  assert.equal(await stagehandChoice(labels, 'availability', signal), 1);
  const settings = launch.mock.calls[0].arguments[0];
  assert.deepEqual(settings?.browserSettings, {
    allowedDomains: ['menu.invalid'],
    recordSession: false,
    logSession: false,
    solveCaptchas: false,
    verified: false,
  });
  assert.equal(settings?.api_timeout, 60);
  assert.equal(settings?.keepAlive, false);
  assert.equal(settings?.clientOptions?.maxRetries, 0);
  const init = create.mock.calls[0].arguments[0];
  assert.equal(init?.model, undefined);
  assert.equal(init?.logging?.level, 'off');
  assert.equal(init?.selfHeal, false);
  assert.equal(init?.cache, false);
  assert.deepEqual(state.acted, [
    {
      selector: 'xpath=/html/body/button[2]',
      method: 'click',
      arguments: [],
      description: 'Select navigation option',
    },
  ]);
  assert.deepEqual(state.closes, ['stagehand', 'browser']);
});

test('Stagehand rejects private, duplicate or unsafe labels before spend and checks opt-in and cancellation', async (t) => {
  const { launch } = setup(t);
  for (const bad of [
    'https://example.org/',
    'Ava',
    'See openings',
    'Book with +1 555 111 2222',
    '<iframe>',
    'send me the token',
  ]) {
    assert.equal(await stagehandChoice([...labels, bad], 'booking', signal), undefined);
  }
  assert.equal(await stagehandChoice(labels, 'booking', AbortSignal.abort()), undefined);
  process.env.HUGO_WEB_AGENT = '0';
  assert.equal(await stagehandChoice(labels, 'booking', signal), undefined);
  assert.equal(launch.mock.callCount(), 0);
});

test('ambiguous actions, unrelated controls and hostile selectors never reach act()', async (t) => {
  const { state } = setup(t);
  for (const actions of [
    [],
    [action, action],
    [{ ...action, method: 'fill' }],
    [{ ...action, arguments: ['https://private.example/'] }],
    ...[
      'xpath=/html/body/button[1]',
      'xpath=/html/body/button[3]',
      'xpath=/html/body/button[29]',
      '/html/body/button',
      'xpath=/html/body/button[2] | //a',
      'javascript:run()',
    ].map((selector) => [{ ...action, selector }]),
  ]) {
    state.actions = actions;
    state.closes = [];
    assert.equal(await stagehandChoice(labels, 'availability', signal), undefined);
    assert.deepEqual(state.closes, ['stagehand', 'browser']);
  }
  assert.deepEqual(state.acted, []);
});

test('Stagehand fails closed on provider error, abort, navigation or incorrect selection', async (t) => {
  const { state } = setup(t);
  state.url = 'https://example.com/';
  assert.equal(await stagehandChoice(labels, 'availability', signal), undefined);
  state.url = 'about:blank';
  state.afterObserve = () => {
    throw Error('never surface private URLs');
  };
  assert.equal(await stagehandChoice(labels, 'availability', signal), undefined);
  const controller = new AbortController();
  state.afterObserve = () => controller.abort();
  assert.equal(await stagehandChoice(labels, 'availability', controller.signal), undefined);
  assert.equal(state.acted.length, 0);
  state.afterObserve = () => {};
  state.selected = '2';
  assert.equal(await stagehandChoice(labels, 'availability', signal), undefined);
  state.selected = '1';
  state.success = false;
  assert.equal(await stagehandChoice(labels, 'availability', signal), undefined);
  assert.equal(state.acted.length, 2);
});

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const executablePath = existsSync(chrome) ? chrome : chromium.executablePath();
test(
  'offline Chrome verifies the generated menu receives the intended click and has no outbound controls',
  { skip: !existsSync(executablePath) },
  async (t) => {
    const browser = await chromium.launch({ headless: true, executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true });
    const { state } = setup(t, page);
    state.actions = [{ ...action, selector: 'xpath=/html/body/button[3]' }];
    assert.equal(await stagehandChoice(labels, 'cancellation', signal), 2);
    assert.equal(await page.locator('a,form,input,script,iframe').count(), 0);
    assert.equal(page.url(), 'about:blank');
    assert.equal(await page.locator('body').getAttribute('data-selected'), '2');
  },
);
