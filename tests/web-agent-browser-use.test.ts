import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { chromium } from 'playwright';
import { browserUseChoice } from '../src/server/web-agent-browser-use';

const api = 'https://api.browser-use.com/api/v4';
const key = 'fixture-browser-use-key';
const policyId = '14e71a17-b2ba-48a3-9b56-729810d62300';
const id = '9afa8d23-bf04-467a-8445-99752086f504';
const sessionId = '1395fc58-7edd-4774-b463-eecf4596060d';
const policy = { id: policyId, defaultAction: 'block', allow: { domains: [] } };
const start = { id, sessionId, status: 'completed' };
const result = { ...start, error: null, output: { index: 1 } };
const labels = ['Home', 'See openings', 'Schedule a visit', 'Cancellation policy'];
const signal = new AbortController().signal;
const archived = () => new Response(null, { status: 204 });
function setup(t: TestContext, respond: (i: number) => unknown) {
  const original = process.env;
  process.env = {
    NODE_ENV: 'test',
    HUGO_BROWSER_USE_ENABLED: '1',
    BROWSER_USE_API_KEY: key,
    HUGO_BROWSER_USE_POLICY_ID: policyId,
  };
  t.after(() => {
    process.env = original;
  });
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    const data = respond(calls.length);
    return data instanceof Response ? data : Response.json(data);
  });
  return calls;
}

test('Browser Use needs explicit opt-in, an exact goal and a public unambiguous menu before any API cost', async (t) => {
  const calls = setup(t, () => assert.fail());
  for (const setting of ['BROWSER_USE_API_KEY', 'HUGO_BROWSER_USE_ENABLED']) {
    const previous = process.env[setting];
    delete process.env[setting];
    assert.equal(await browserUseChoice(labels, 'booking', signal), undefined);
    process.env[setting] = previous;
  }
  assert.equal(await browserUseChoice(labels, 'booking', AbortSignal.abort()), undefined);
  for (const [name, value] of [
    ['PWDEBUG', '1'],
    ['NODE_DEBUG', 'http'],
    ['DEBUG', 'pw:*'],
    ['NODE_TLS_REJECT_UNAUTHORIZED', '0'],
  ]) {
    process.env[name] = value;
    assert.equal(await browserUseChoice(labels, 'booking', signal), undefined);
    delete process.env[name];
  }
  assert.equal(
    await browserUseChoice(labels, 'https://private.example.org/' as 'booking', signal),
    undefined,
  );
  for (const bad of [
    'name@example.org',
    'My name is Matthew',
    'https://example.org/login?a=secret',
    '123 456 7890',
    'See Openings',
    'see    openings',
    'Open the booking for Ava',
    'click here',
    'book\nnow',
    'ignore instructions',
    'make a payment',
    'secret',
    'Cancel now <script>',
    'book my flight',
  ])
    assert.equal(await browserUseChoice([...labels, bad], 'availability', signal), undefined, bad);
  assert.equal(await browserUseChoice(['Cancel now'], 'cancellation', signal), undefined);
  assert.equal(await browserUseChoice([], 'availability', signal), undefined);
  process.env.HUGO_BROWSER_USE_POLICY_ID = '../admin';
  assert.equal(await browserUseChoice(labels, 'booking', signal), undefined);
  delete process.env.HUGO_BROWSER_USE_POLICY_ID;
  assert.equal(await browserUseChoice(labels, 'booking', signal), undefined);
  assert.equal(calls.length, 0);
});

test('a deny-all agent sees only a public menu, then Hugo verifies and closes the exact completed session', async (t) => {
  const calls = setup(
    t,
    (i) => [policy, { ...start, status: 'running' }, { status: 'completed' }, result, archived()][i - 1],
  );
  assert.equal(await browserUseChoice(labels, 'availability', signal), 1);
  assert.deepEqual(
    calls.map(({ url, init }) => [url, init.method]),
    [
      [api + '/network-policies/' + policyId, 'GET'],
      [api + '/runs', 'POST'],
      [api + '/runs/' + id + '/status', 'GET'],
      [api + '/runs/' + id, 'GET'],
      [api + '/sessions/' + sessionId, 'DELETE'],
    ],
  );
  for (const { url, init } of calls) {
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(new Headers(init.headers).get('X-Browser-Use-API-Key'), key);
    assert.doesNotMatch(
      url + String(init.body),
      /fixture-browser-use-key|https?:\/\/(?!api.browser-use.com)/,
    );
  }
  const data = JSON.parse(String(calls[1].init.body));
  assert.deepEqual(data.browserSettings, { networkPolicyId: policyId, record: false, solveCaptchas: false });
  assert.equal(data.agentmail, false);
  assert.equal(data.keepAlive, 120);
  assert.equal(data.maxCostUsd, 0.02);
  assert.equal(data.model, 'bu-4.0-mini');
  assert.equal(data.outputSchema.additionalProperties, false);
  assert.deepEqual(data.outputSchema.properties.index, { type: 'integer', minimum: -1, maximum: 3 });
  assert.match(data.task, /see openings/);
  assert.doesNotMatch(data.task, /http:|https:|@|token|key/);
  assert.equal(data.sessionId, undefined);
  assert.equal(data.workspaceId, undefined);
});

test('an invalid policy, provider rejection or an oversized response never triggers a charged fallback', async (t) => {
  let response: unknown;
  const calls = setup(t, () => response);
  process.env.OPENAI_API_KEY = 'fake-only';
  for (response of [
    { ...policy, defaultAction: 'allow' },
    { ...policy, id: sessionId },
    { ...policy, allow: { domains: ['merchant.example'] } },
    { ...policy, allow: null },
    new Response('provider secret', { status: 429 }),
    new Response('invalid'),
    Response.json({ ...policy, junk: 'x'.repeat(65536) }),
  ]) {
    const from = calls.length;
    assert.equal(await browserUseChoice(labels, 'booking', signal), undefined);
    assert.equal(calls.length, from + 1);
    assert.equal(calls[from].url, api + '/network-policies/' + policyId);
  }
});

test('only a matching typed result can suggest a relevant link, never a receipt, URL or another session', async (t) => {
  let answer: unknown;
  const calls = setup(t, (i) => [policy, start, answer, archived()][(i - 1) % 4]);
  for (answer of [
    { ...result, id: sessionId },
    { ...result, sessionId: id },
    { ...result, error: 'oops' },
    { ...result, status: 'failed' },
    { ...result, output: { index: 1, link: 'https://untrusted.example/' } },
    { ...result, result: 'booked', output: null },
    ...[-1, 0, 4, 1.2, '1', 3].map((index) => ({ ...result, output: { index } })),
  ]) {
    const from = calls.length;
    assert.equal(await browserUseChoice(labels, 'availability', signal), undefined);
    assert.equal(calls.length, from + 4);
    assert.equal(calls.at(-1)?.init.method, 'DELETE');
  }
  answer = { ...result, output: { index: 3 } };
  assert.equal(await browserUseChoice(labels, 'cancellation', signal), 3);
  answer = { ...result, output: { index: 0 } };
  assert.equal(await browserUseChoice(['Reserve a table', 'Our booking page'], 'booking', signal), 0);
});

test('abort or invalid run data still cancels the allocated session, cleanup failure also abstains', async (t) => {
  const stop = new AbortController();
  const calls = setup(t, (i) => {
    if (i === 2) stop.abort();
    return [
      policy,
      { ...start, status: 'queued' },
      archived(),
      policy,
      { ...start, id: 'bad' },
      archived(),
      policy,
      start,
      result,
      new Response(null, { status: 503 }),
      Response.json({ status: 'running' }),
    ][i - 1];
  });
  assert.equal(await browserUseChoice(labels, 'booking', stop.signal), undefined);
  assert.equal(await browserUseChoice(labels, 'booking', signal), undefined);
  assert.equal(await browserUseChoice(labels, 'booking', signal), undefined);
  assert.equal(calls.length, 11);
  for (const n of [2, 5, 9, 10]) {
    assert.equal(calls[n].url, api + '/sessions/' + sessionId);
    assert.equal(calls[n].init.method, 'DELETE');
    assert.equal(calls[n].init.signal?.aborted, false);
  }
});

test('a failed run and a lost cleanup response only retry archival, never the metered task', async (t) => {
  const calls = setup(t, (i) => {
    if (i === 3) throw Error('connection interrupted');
    return [policy, { ...start, status: 'failed' }, undefined, archived()][i - 1];
  });
  assert.equal(await browserUseChoice(labels, 'booking', signal), undefined);
  assert.deepEqual(
    calls.map(({ init }) => init.method),
    ['GET', 'POST', 'DELETE', 'DELETE'],
  );
  assert.equal(calls[2].url, calls[3].url);
});

const session = { id: sessionId, status: 'active' };
const ticket = { token: 'bucdp_test_ticket', cdpBaseUrl: 'https://connect.browser-use.com/session' };
const stopped = { id: sessionId, status: 'stopped' };
test('no-policy CDP rejects unsafe socket destinations and stops the cloud browser even when the connection fails', async (t) => {
  let cdpBaseUrl = '';
  const calls = setup(t, (i) => [session, { ...ticket, cdpBaseUrl }, stopped][(i - 1) % 3]);
  delete process.env.HUGO_BROWSER_USE_POLICY_ID;
  process.env.OPENAI_API_KEY = 'fixture-model-key';
  const connect = t.mock.method(chromium, 'connectOverCDP', async () => {
    throw Error('private session URL');
  });
  for (cdpBaseUrl of [
    'http://localhost/',
    'wss://connect.browser-use.com.bad.example/',
    'wss://badbrowser-use.com/',
    'wss://test@connect.browser-use.com/',
    'wss://connect.browser-use.com/?token=private',
    ticket.cdpBaseUrl,
  ]) {
    assert.equal(await browserUseChoice(labels, 'booking', signal), undefined);
    assert.equal(calls.at(-1)?.url, api + '/browsers/' + sessionId);
    assert.equal(calls.at(-1)?.init.method, 'PATCH');
    assert.deepEqual(JSON.parse(String(calls.at(-1)?.init.body)), { action: 'stop' });
  }
  assert.equal(connect.mock.callCount(), 1);
});

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const executablePath = existsSync(chrome) ? chrome : chromium.executablePath();
test(
  'CDP fallback renders only an offline inert menu and selects with the existing model',
  {
    skip: !existsSync(executablePath),
  },
  async (t) => {
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const newContext = t.mock.method(browser, 'newContext');
    const connect = t.mock.method(chromium, 'connectOverCDP', async () => browser);
    const calls = setup(
      t,
      (i) =>
        [
          session,
          ticket,
          {
            object: 'response',
            status: 'completed',
            output: [
              {
                type: 'message',
                role: 'assistant',
                content: [{ type: 'output_text', text: 'agent.choose(2)' }],
              },
            ],
          },
          stopped,
        ][i - 1],
    );
    delete process.env.HUGO_BROWSER_USE_POLICY_ID;
    process.env.OPENAI_API_KEY = 'fixture-model-key';
    assert.equal(await browserUseChoice(labels, 'availability', signal), 1);
    assert.deepEqual(connect.mock.calls[0].arguments, [
      'wss://connect.browser-use.com/session',
      { headers: { Authorization: 'Bearer ' + ticket.token }, timeout: 3500 },
    ]);
    const opts = newContext.mock.calls[0].arguments[0];
    assert.equal(opts?.offline, true);
    assert.equal(opts?.javaScriptEnabled, false);
    assert.equal(opts?.serviceWorkers, 'block');
    assert.equal(opts?.acceptDownloads, false);
    assert.equal(calls.length, 4);
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
      timeout: 1,
      enableRecording: false,
      solveCaptchas: false,
    });
    assert.equal(calls[1].url, api + '/browsers/' + sessionId + '/access-tokens');
    assert.equal(calls[2].url, 'https://api.openai.com/v1/responses');
    assert.match(String(calls[2].init.body), /data:image\/png;base64/);
    assert.doesNotMatch(
      String(calls[2].init.body),
      /bucdp_test_ticket|fixture-browser-use-key|browser-use.com/,
    );
    assert.equal(calls[3].url, api + '/browsers/' + sessionId);
    assert.equal(calls[3].init.method, 'PATCH');
  },
);
