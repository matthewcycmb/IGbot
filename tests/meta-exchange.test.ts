import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { MetaError } from '../src/server/meta-client';
import { exchangeMetaCode } from '../src/server/meta-exchange';

const redirect = 'https://hugo-instagram.vercel.app/api/meta/login';
const code = 'test+grant/&=?';
const accessToken = 'new-test-token';
const hugo = { id: '17841400123456789', username: 'hugothedog.co' };
const settings = {
  NODE_ENV: 'test',
  META_LOGIN: 'unified',
  META_IG_APP_ID: '120001',
  META_IG_ACCOUNT_ID: hugo.id,
  META_APP_SECRET: 'a'.repeat(32),
  META_IG_ACCESS_TOKEN: 'old-test-token',
} as const;

function mockExchange(t: TestContext, overrides: Record<string, string> = {}) {
  t.mock.property(process, 'env', Object.freeze({ ...settings, ...overrides }));
  const requests: Request[] = [];
  const results: (Response | Error)[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    const response = results.shift();
    if (response instanceof Error) throw response;
    if (!response) throw new Error('Unexpected request');
    return response;
  });
  return { requests, results };
}

test('a Unified code is exchanged once and only the newly issued token verifies the assigned account', async (t) => {
  const { requests, results } = mockExchange(t);
  results.push(
    Response.json({ access_token: accessToken, token_type: 'Bearer' }),
    Response.json({ data: [hugo] }),
  );
  const grant = await exchangeMetaCode(code, redirect);
  assert.deepEqual(grant, { accessToken });
  assert.equal(process.env.META_IG_ACCESS_TOKEN, settings.META_IG_ACCESS_TOKEN);
  assert.equal(requests.length, 2);
  const [exchange, lookup] = requests;
  assert.equal(exchange.method, 'POST');
  assert.equal(exchange.url, 'https://graph.facebook.com/v27.0/oauth/access_token');
  assert.equal(exchange.headers.get('Content-Type'), 'application/x-www-form-urlencoded');
  assert.equal(exchange.headers.get('Authorization'), null);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(await exchange.text())), {
    client_id: settings.META_IG_APP_ID,
    client_secret: settings.META_APP_SECRET,
    redirect_uri: redirect,
    code,
    grant_type: 'authorization_code',
  });
  assert.equal(lookup.method, 'GET');
  assert.equal(
    lookup.url,
    'https://graph.facebook.com/v27.0/me/assigned_instagram_accounts?fields=id,username',
  );
  assert.equal(lookup.headers.get('Authorization'), 'Bearer ' + accessToken);
  for (const req of requests) {
    assert.equal(req.redirect, 'error');
    assert.equal(req.cache, 'no-store');
  }
});

test('an invalid grant or unregistered redirect cannot dispatch a request', async (t) => {
  const { requests } = mockExchange(t);
  for (const uri of [
    redirect + '/',
    redirect + '?a=1',
    redirect + '#b',
    'https://example.org/api/meta/login',
  ])
    await assert.rejects(exchangeMetaCode(code, uri), MetaError);
  for (const invalid of ['', 'bad\ncode', ' '.repeat(4), 'a'.repeat(8193)])
    await assert.rejects(exchangeMetaCode(invalid, redirect), MetaError);
  assert.equal(requests.length, 0);
});

test('misconfiguration is rejected before spending the single-use code', async (t) => {
  for (const [key, value] of Object.entries({
    META_LOGIN: 'instagram',
    META_GRAPH_VERSION: 'v26.0',
    META_IG_APP_ID: '12/3',
    META_IG_ACCOUNT_ID: '',
    META_APP_SECRET: 'too-short',
    META_VERIFY_TOKEN: settings.META_APP_SECRET,
  })) {
    await t.test(key, async (s) => {
      const { requests } = mockExchange(s, { [key]: value });
      await assert.rejects(exchangeMetaCode(code, redirect), { kind: 'configuration' });
      assert.equal(requests.length, 0);
    });
  }
});

test('failed grants, malformed responses, redirects and timeouts are never retried or exposed', async (t) => {
  const { requests, results } = mockExchange(t);
  const sensitive = [settings.META_APP_SECRET, code, accessToken].join(' ');
  const timeout = t.mock.method(AbortSignal, 'timeout', () => new AbortController().signal);
  for (const response of [
    new Error(sensitive),
    new DOMException(sensitive, 'TimeoutError'),
    Response.redirect('https://example.org/'),
    Response.json({ error: { message: sensitive } }, { status: 400 }),
    Response.json({ error: { message: sensitive }, access_token: accessToken }),
    Response.json({ access_token: accessToken, token_type: 'other' }),
    Response.json({ access_token: 'bad\ntoken' }),
    new Response(sensitive),
  ]) {
    results.push(response);
    const before = requests.length;
    await assert.rejects(exchangeMetaCode(code, redirect), (error) => {
      assert(error instanceof MetaError);
      assert.equal(error.cause, undefined);
      for (const value of [settings.META_APP_SECRET, code, accessToken])
        assert(!(String(error.stack) + JSON.stringify(error)).includes(value));
      return true;
    });
    assert.equal(requests.length, before + 1);
    assert.deepEqual(timeout.mock.calls.at(-1)?.arguments, [10_000]);
  }
});

test('a wrong, ambiguous or inaccessible account never releases the token to the operator', async (t) => {
  const { requests, results } = mockExchange(t, { META_IG_ACCESS_TOKEN: '' });
  for (const data of [[], [{ ...hugo, id: '42' }], [{ ...hugo, username: 'other' }], [hugo, hugo]]) {
    results.push(Response.json({ access_token: accessToken }), Response.json({ data }));
    await assert.rejects(exchangeMetaCode(code, redirect), { kind: 'auth' });
  }
  assert.equal(requests.length, 8);
});
