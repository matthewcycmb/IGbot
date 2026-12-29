import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import https, { type RequestOptions } from 'node:https';
import { Readable, Writable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { chromium, type BrowserContextOptions, type Request } from 'playwright';
import {
  paymentCandidate,
  paymentSetup,
  payWithBrowser,
  readPaymentOffer,
  type PaymentOffer,
} from '../src/server/browser-payment';

const policy = {
  origin: 'https://checkout.samplemarket.ca',
  prefix: '/payments/',
  merchant: 'Cedar Store',
  currency: 'CAD',
  mode: 'sandbox',
} as const;
const orderId = 'Order_dog-42';
const url = policy.origin + policy.prefix + orderId;
const offer: PaymentOffer = {
  merchant: policy.merchant,
  url,
  amountCents: 2400,
  currency: 'CAD',
  mode: 'sandbox',
  description: '2 tofu bowls',
  orderId,
  expiresAt: new Date(Date.now() + 1800000).toISOString(),
};
const fields = {
  order_id: orderId,
  amount_cents: '2400',
  currency: 'CAD',
  description: offer.description,
  expires_at: offer.expiresAt,
  mode: 'sandbox',
};
const html =
  '<!doctype html><h1>Cedar Store</h1><form method="post" action="' +
  url +
  '">' +
  Object.entries(fields)
    .map(([k, v]) => '<input type="hidden" name="' + k + '" value="' + v + '">')
    .join('') +
  '<input name="pan" autocomplete="cc-number"><input name="cvc" autocomplete="cc-csc"><input name="month" autocomplete="cc-exp-month"><input name="year" autocomplete="cc-exp-year"><button type="submit">Pay</button></form>';
const receipt = {
  status: 'paid',
  order_id: orderId,
  amount_cents: 2400,
  currency: 'CAD',
  mode: 'sandbox',
  reference: 'FOOD_test1234',
};
const cipher = (letter: string) =>
  'ev:Tk9D:' + letter.repeat(16) + ':' + letter.repeat(44) + ':' + letter.repeat(42) + ':$';
const card = {
  number: cipher('x'),
  cvc: cipher('y'),
  expMonth: '5',
  expYear: String(new Date().getUTCFullYear() + 3),
};
const projectId = randomUUID();
const sessionId = randomUUID();
const tokens = ['4111111111111111', '903'];
const ev = 'https://api.evervault.com/browser-tokens';
const sessions = 'https://api.browserbase.com/v1/sessions';
const proxy = {
  hostname: 'us-va.browser.relay.evervault.app',
  port: 443,
  username: 'app_sandbox',
  password: 'fictional-proxy-password',
};
const setup = (t: TestContext) => {
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = {
    NODE_ENV: 'test',
    PATH: env.PATH,
    HOME: env.HOME,
    TMPDIR: env.TMPDIR,
    HUGO_WEB_ENABLED: '1',
    HUGO_WEB_AGENT: '1',
    HUGO_CONCIERGE: '1',
    HUGO_PAYMENT_MODE: 'sandbox',
    HUGO_PAYMENT_MERCHANTS: JSON.stringify([policy]),
    EVERVAULT_TEAM_ID: 'team_practice',
    EVERVAULT_APP_ID: proxy.username,
    EVERVAULT_CA_CERTIFICATE_ID: 'test-only-ca',
    EVERVAULT_API_KEY: 'fake' + 'a'.repeat(30),
    BROWSERBASE_PROJECT_ID: projectId,
    BROWSERBASE_API_KEY: 'fake' + 'b'.repeat(30),
  };
  const data = {
    reads: 0,
    writes: [] as { target: string; method: string; body: Record<string, unknown>; headers: Headers }[],
    html,
    ip: '93.184.216.34',
    proxy,
    failMint: false,
    connectUrl: 'wss://connect.usw2.browserbase.com/?sessionId=' + sessionId,
    afterOpen: () => {},
  };
  t.mock.method(Resolver.prototype, 'resolve4', async (host: string) => {
    assert.equal(host, new URL(url).hostname);
    return [data.ip];
  });
  t.mock.method(https, 'request', (target: URL, options: RequestOptions, respond: (r: Readable) => void) => {
    assert.equal(options.method, 'GET');
    assert.equal(target.href, url);
    data.reads++;
    return new Writable({
      final(done) {
        respond(
          Object.assign(Readable.from([Buffer.from(data.html)]), {
            statusCode: 200,
            headers: { 'content-type': 'text/html' },
          }),
        );
        done();
      },
    });
  });
  t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    data.writes.push({ target, method: init.method!, body, headers: new Headers(init.headers) });
    if (target === ev) {
      if (data.failMint) throw Error(proxy.password);
      return Response.json({
        data: body.data.map((d: object, i: number) => ({ ...d, value: tokens[i] })).reverse(),
        proxyConfiguration: data.proxy,
      });
    }
    if (target === sessions) {
      data.afterOpen();
      return Response.json({
        id: sessionId,
        projectId,
        region: 'us-west-2',
        keepAlive: false,
        status: 'RUNNING',
        connectUrl: data.connectUrl,
      });
    }
    assert.equal(target, sessions + '/' + sessionId);
    return Response.json({});
  });
  return data;
};
const approval = () => ({ actionId: randomUUID(), current: async () => true, claim: async () => true });

test('payment settings expose only public component IDs and fail closed on missing or mixed credentials', (t) => {
  setup(t);
  assert.deepEqual(paymentSetup(), { teamId: 'team_practice', appId: proxy.username, mode: 'sandbox' });
  assert(paymentCandidate(url));
  const allowed = process.env;
  for (const changes of [
    { HUGO_PAYMENT_MODE: 'off' },
    { HUGO_PAYMENT_MODE: 'live' },
    { HUGO_PAYMENT_MODE: 'live', HUGO_PAYMENT_LIVE: '1' },
    { HUGO_PAYMENT_LIVE: '1' },
    { HUGO_PAYMENT_LIMIT_CENTS: '0' },
    { DEBUG: '1' },
    { HUGO_WEB_AGENT: '0' },
    { HUGO_CONCIERGE: '0' },
    { HUGO_LINK_CHECKOUT: '0' },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { EVERVAULT_CA_CERTIFICATE_ID: '' },
    { BROWSERBASE_API_KEY: '' },
    { EVERVAULT_API_KEY: '' },
    { HUGO_PAYMENT_MERCHANTS: '[{}]' },
  ]) {
    process.env = { ...allowed, ...changes };
    assert(!paymentSetup());
    assert(!paymentCandidate(url));
  }
});

test('merchant discovery binds one exact order path, currency, amount, deadline and service', async (t) => {
  const data = setup(t);
  for (const invalid of [
    url + '?id=2',
    url + '#x',
    url + '/other',
    url.replace('https:', 'http:'),
    url.replace('samplemarket.ca', 'samplemarket.ca.evil'),
    url.replace('payments/', 'payments/../'),
    url.replace(orderId, '%2fpay'),
  ]) {
    assert(!paymentCandidate(invalid));
    assert(!(await readPaymentOffer(invalid)));
  }
  assert.equal(data.reads, 0);
  assert.deepEqual(await readPaymentOffer(url), offer);
  for (const change of [
    html.replace('method="post"', 'method="get"'),
    html.replace(url, url + '/new'),
    html.replaceAll('2400', '2600'),
    html.replace('cc-number', 'cc-name'),
    html.replace('sandbox', 'live'),
    html.replace('CAD', 'USD'),
    html.replace(offer.expiresAt, '2020-01-01T00:00:00Z'),
    html.replace(orderId + '"', 'different"'),
    html.replace('tofu bowls', 'recurring subscription'),
    html.replace('name="pan"', 'name="order_id"'),
    html + '<script>alert(0)</script>',
    html + '<iframe></iframe>',
    html + '<input name="consent">',
    html.replace('autocomplete="cc-number"', 'type="password" autocomplete="cc-number" value="fake"'),
  ]) {
    data.html = change;
    assert(!(await readPaymentOffer(url)));
  }
  data.ip = '127.0.0.1';
  data.html = html;
  assert(!(await readPaymentOffer(url)));
  assert.equal(data.writes.length, 0);
});

test('no plain cards, leaked credentials, stale approvals, changed offers, repeated claims or proxy substitutions', async (t) => {
  const d = setup(t);
  for (const input of [
    { ...card, number: tokens[0] },
    { ...card, cvc: tokens[1] },
    { ...card, expYear: '01' },
    { ...card, number: card.number.replace('ev:', 'ev:debug:') },
  ]) {
    assert.notEqual((await payWithBrowser(offer, input, approval())).status, 'verified');
  }
  assert.equal(d.reads, 0);
  for (const change of [
    { current: async () => false },
    { claim: async () => false },
    { actionId: 'invalid' },
  ]) {
    assert.equal((await payWithBrowser(offer, card, { ...approval(), ...change })).status, 'stopped');
  }
  assert.equal((await payWithBrowser({ ...offer, amountCents: 2300 }, card, approval())).status, 'stopped');
  assert.equal(d.writes.length, 0);
  d.failMint = true;
  assert.deepEqual(await payWithBrowser(offer, card, approval()), { status: 'failed' });
  d.failMint = false;
  d.proxy = { ...proxy, hostname: 'fake.evervault.app' };
  assert.deepEqual(await payWithBrowser(offer, card, approval()), { status: 'failed' });
  assert(d.writes.every((w) => w.target === ev));
  d.proxy = proxy;
  d.connectUrl = 'wss://invalid.test/';
  assert.deepEqual(await payWithBrowser(offer, card, approval()), { status: 'failed' });
  assert.equal(d.writes.at(-1)?.target, sessions + '/' + sessionId);
});

const chrome = existsSync('/Applications/Google Chrome.app') || existsSync('/opt/google/chrome/chrome');

test(
  'a real isolated Chrome session can submit only the approved tokenized form and verify a matching receipt',
  {
    skip: (!chrome && !existsSync(chromium.executablePath())) || !!process.env.DEBUG,
  },
  async (t) => {
    const d = setup(t);
    const local = await chromium.launch({
      channel: chrome ? 'chrome' : undefined,
      headless: true,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    });
    t.after(() => local.close());
    let closes = 0,
      connections = 0;
    const posts: Request[] = [];
    let response: object = receipt;
    t.mock.method(chromium, 'connectOverCDP', async () => {
      connections++;
      let close = async () => {};
      return {
        newPage: async (options: BrowserContextOptions) => {
          const context = await local.newContext(options);
          close = () => context.close();
          await context.route('**/*', async (route) => {
            posts.push(route.request());
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify(response),
            });
          });
          return context.newPage();
        },
        close: async () => {
          closes++;
          await close();
        },
      };
    });
    const a = approval();
    assert.deepEqual(await payWithBrowser(offer, card, a), {
      status: 'verified',
      reference: receipt.reference,
    });
    assert.equal(posts.length, 1);
    const post = posts[0];
    assert.equal(post.method(), 'POST');
    assert.equal(post.url(), url);
    assert.equal(post.headers()['idempotency-key'], a.actionId);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(post.postData()!)), {
      ...fields,
      pan: tokens[0],
      cvc: tokens[1],
      month: '05',
      year: card.expYear,
    });
    assert.deepEqual(
      d.writes.map((w) => w.target),
      [ev, sessions, sessions + '/' + sessionId],
    );
    assert.deepEqual(d.writes[0].body, {
      data: [
        { id: a.actionId + '-pan', category: 'card.number', value: card.number },
        { id: a.actionId + '-cvc', category: 'card.cvv', value: card.cvc },
      ],
      permissions: [{ action: 'decrypt', target: 'checkout.samplemarket.ca', path: new URL(url).pathname }],
      ttl: 60,
    });
    assert.deepEqual(d.writes[1].body.proxies, [
      {
        type: 'external',
        server: 'https://' + proxy.hostname + ':443',
        username: proxy.username,
        password: proxy.password,
      },
    ]);
    assert.deepEqual(d.writes[1].body.proxySettings, { caCertificates: ['test-only-ca'] });
    assert.deepEqual(d.writes[1].body.browserSettings, {
      allowedDomains: ['checkout.samplemarket.ca'],
      recordSession: false,
      logSession: false,
      solveCaptchas: false,
      verified: false,
      ignoreCertificateErrors: false,
    });
    assert(!JSON.stringify(d.writes[1].body).includes('ev:'));
    assert.deepEqual(d.writes[2].body, { status: 'REQUEST_RELEASE', projectId });
    for (const mismatch of [
      { order_id: 'another-order' },
      { status: 'pending' },
      { amount_cents: 2399 },
      { currency: 'USD' },
      { mode: 'live' },
      { reference: 'not a receipt' },
    ]) {
      response = { ...receipt, ...mismatch };
      const index: number = posts.length;
      assert.deepEqual(await payWithBrowser(offer, card, approval()), { status: 'uncertain' });
      assert.equal(posts.length, index + 1);
    }
    // In server mode neither proxy credentials nor a direct payment POST
    // can reach the cloud browser. Only the checked request crosses the relay.
    process.env.HUGO_PAYMENT_RELAY = 'server';
    const { default: client } = await import('undici');
    let relayCalls = 0;
    const relayApproval = approval();
    t.mock.method(
      client,
      'request',
      async (
        target: URL,
        options: { method: string; body: string; headers: Record<string, string>; dispatcher: unknown },
      ) => {
        relayCalls++;
        assert.equal(target.href, url);
        assert.equal(options.method, 'POST');
        assert(options.dispatcher instanceof client.ProxyAgent);
        if (relayCalls === 1) assert.equal(options.headers['Idempotency-Key'], relayApproval.actionId);
        assert.equal(options.body, post.postData());
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: { json: async () => response },
        };
      },
    );
    response = receipt;
    const prior = posts.length;
    assert.deepEqual(await payWithBrowser(offer, card, relayApproval), {
      status: 'verified',
      reference: receipt.reference,
    });
    const created = d.writes.at(-2)!.body;
    assert.equal(created.proxies, false);
    assert.equal(created.proxySettings, undefined);
    assert(!JSON.stringify(created).includes(proxy.password));
    response = { ...receipt, amount_cents: 123 };
    assert.deepEqual(await payWithBrowser(offer, card, approval()), { status: 'uncertain' });
    assert.equal(relayCalls, 2);
    assert.equal(posts.length, prior);
    d.afterOpen = () => {
      d.html = html.replace('2400', '2500');
    };
    const count = posts.length;
    assert.deepEqual(await payWithBrowser(offer, card, approval()), { status: 'stopped' });
    assert.equal(posts.length, count);
    assert.equal(closes, connections);
  },
);
