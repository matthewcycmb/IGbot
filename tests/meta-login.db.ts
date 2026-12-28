// Exercise the real one-use pairing route against a disposable schema.
// Neither the redirects nor the authorization code leave this test process.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, describe, mock, test } from 'node:test';
import { beginMetaPairing, finishMetaPairing } from '../scripts/meta-pair';
import { NextRequest } from 'next/server';
import { GET } from '../src/app/api/meta/login/route';
import { mac, open, token } from '../src/server/config';
import { controlDb, db } from '../src/server/db';

const schema = 'meta_login_' + randomBytes(10).toString('hex');
const origin = 'https://hugo-instagram.vercel.app';
const endpoint = origin + '/api/meta/login';
const appId = '123456789012345',
  configId = '754310000000002',
  account = '17841400123456789';
const target = { id: account, username: 'hugothedog.co' };
const appSecret = randomBytes(16).toString('hex');
const access = 'EAA' + randomBytes(96).toString('hex');
const code = 'AQ' + token() + token();
const exchange = '/v27.0/oauth/access_token';
const assignments = '/v27.0/me/assigned_instagram_accounts';
const calls: string[] = [];
let created = false;
let assigned = [target];
let failExchange = false;
let expireDuringVerification = false;

async function fakeGraph(input: RequestInfo | URL, init?: RequestInit) {
  const req = new Request(input, init);
  const url = new URL(req.url);
  calls.push(url.pathname);
  assert.equal(url.origin, 'https://graph.facebook.com');
  assert.equal(req.redirect, 'error');
  assert(![access, code, appSecret].some((secret) => url.href.includes(secret)));
  if (url.pathname === exchange) {
    assert.equal(req.method, 'POST');
    const params = new URLSearchParams(await req.text());
    assert.equal(params.get('client_id'), appId);
    assert.equal(params.get('client_secret'), appSecret);
    assert.equal(params.get('redirect_uri'), endpoint);
    assert.equal(params.get('code'), code);
    if (failExchange) return Response.json({ error: { message: access, code: 100 } }, { status: 400 });
    return Response.json({ access_token: access, token_type: 'bearer', expires_in: 3600 });
  }
  assert.equal(url.pathname, assignments);
  assert.equal(req.headers.get('Authorization'), 'Bearer ' + access);
  if (expireDuringVerification)
    await db().query("UPDATE bot_meta_grants SET expires_at=now()-interval '1 second'");
  return Response.json({ data: assigned });
}

async function request(query: string, cookie?: string) {
  const res = await GET(new NextRequest(endpoint + '?' + query, { headers: cookie ? { cookie } : {} }));
  const exposed = JSON.stringify([...res.headers]) + ' ' + (await res.text());
  for (const secret of [access, appSecret, code, process.env.APP_SECRET!])
    assert(!exposed.includes(secret), 'response must not expose credentials');
  assert.match(res.headers.get('cache-control') ?? '', /no-store/);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  return res;
}

async function seed() {
  const start = token(),
    key = mac('meta-start', start);
  await db().query(
    "INSERT INTO bot_meta_grants(start_key,expires_at) VALUES ($1,now()+interval '10 minutes')",
    [key],
  );
  return { start, key };
}
async function begin(link?: string) {
  const requested = link ? new URL(link).searchParams.get('start') : undefined;
  const { start, key } = requested ? { start: requested, key: mac('meta-start', requested) } : await seed();
  const res = await request('start=' + start);
  assert.equal(res.status, 302);
  const redirect = new URL(res.headers.get('location')!);
  assert.equal(redirect.origin, 'https://www.facebook.com');
  assert.match(redirect.pathname, /\/dialog\/oauth$/);
  assert.equal(redirect.searchParams.get('client_id'), appId);
  assert.equal(redirect.searchParams.get('config_id'), configId);
  assert.equal(redirect.searchParams.get('redirect_uri'), endpoint);
  assert(!redirect.href.includes(start));
  const state = redirect.searchParams.get('state');
  assert(state);
  const setCookie = res.headers.get('set-cookie') ?? '';
  for (const flag of [/HttpOnly/i, /Secure/i, /SameSite=Lax/i]) assert.match(setCookie, flag);
  const cookie = setCookie.split(';')[0];
  assert(cookie.startsWith('__Host-'));
  const {
    rows: [row],
  } = await db().query('SELECT state_key,browser_key FROM bot_meta_grants WHERE start_key=$1', [key]);
  assert.equal(row.state_key, mac('meta-state', state));
  assert.equal(row.browser_key, mac('meta-browser', cookie.split('=')[1]));
  const query = 'code=' + code + '&state=' + encodeURIComponent(state);
  return { start, key, cookie, query, state };
}
async function noCredential() {
  assert.equal((await db().query('SELECT 1 FROM bot_meta_grants WHERE credential IS NOT NULL')).rowCount, 0);
}
async function credential(key: string) {
  const rows = (await db().query('SELECT credential FROM bot_meta_grants WHERE start_key=$1', [key])).rows;
  assert.equal(rows.length, 1);
  const bytes = rows[0].credential;
  assert(Buffer.isBuffer(bytes));
  assert(!bytes.includes(access));
  assert.equal(open<string>('meta-grant:' + key, bytes), access);
  return bytes;
}

describe('one-time Meta Unified Login pairing', () => {
  before(async () => {
    const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
    if (
      !url ||
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !/^\/[\w-]+_test$/.test(url.pathname)
    )
      throw Error('Use a local database ending in _test');
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env = {
      NODE_ENV: 'test',
      DATABASE_URL: url.href,
      APP_ORIGIN: origin,
      APP_SECRET: randomBytes(32).toString('hex'),
      APPROVED_SCOPE: 'bot',
      BOT_HANDLE: target.username,
      IGBOT_DIRECT_MESSAGES: '1',
      META_LOGIN: 'unified',
      META_DM_MODE: 'verify',
      META_GRAPH_VERSION: 'v27.0',
      META_IG_APP_ID: appId,
      META_IG_ACCOUNT_ID: account,
      META_CONFIG_ID: configId,
      META_APP_SECRET: appSecret,
    };
    mock.method(globalThis, 'fetch', fakeGraph);
    const check = (
      await db().query("SELECT current_database() AS name,current_setting('search_path') AS path")
    ).rows[0];
    assert.deepEqual(check, { name: url.pathname.slice(1), path: schema });
    await db().query('CREATE SCHEMA ' + schema);
    created = true;
    assert.equal((await db().query('SELECT current_schema() AS name')).rows[0].name, schema);
    await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  });
  after(async () => {
    mock.restoreAll();
    if (!created) return;
    try {
      await db().query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await Promise.all([db().end(), controlDb().end()]);
    }
  });
  beforeEach(async () => {
    calls.length = 0;
    assigned = [target];
    failExchange = false;
    expireDuringVerification = false;
    await db().query('DELETE FROM bot_meta_grants');
  });
  test('only the active Hugo operator can start and collect a verified grant once', async () => {
    await assert.rejects(beginMetaPairing(db()));
    await db().query("UPDATE organizer SET active=true,bot_handle='hugothedog.co',bot_direct_since=now()");
    const link = await beginMetaPairing(db());
    const { query, cookie, key } = await begin(link);
    assert.equal((await request(query, cookie)).status, 303);
    let saved = '';
    await assert.rejects(
      finishMetaPairing(db(), link, async () => {
        throw Error('unavailable');
      }),
    );
    await credential(key);
    await finishMetaPairing(db(), link, async (value) => {
      saved = value;
    });
    assert.equal(saved, access);
    await noCredential();
    await assert.rejects(finishMetaPairing(db(), link, async () => {}));
  });
  test('valid login pairs only the selected account, stores a sealed grant and rejects replay', async () => {
    const { query, cookie, key, state, start } = await begin();
    await noCredential();
    assert.deepEqual(calls, []);
    const res = await request(query, cookie);
    assert.equal(res.status, 303);
    assert.match(res.headers.get('set-cookie') ?? '', /Max-Age=0/);
    const final = new URL(res.headers.get('location')!, origin);
    assert.equal(final.href, endpoint + '?result=received');
    assert(!final.href.includes(state) && !final.href.includes(start));
    assert.deepEqual(calls, [exchange, assignments]);
    const original = await credential(key);
    assert.equal((await request(query, cookie)).status, 403);
    assert.equal((await request('result=received')).status, 200);
    assert.deepEqual(calls, [exchange, assignments]);
    assert.deepEqual(await credential(key), original);
    assert.equal(process.env.META_IG_ACCESS_TOKEN, undefined);
  });
  test('an unknown, expired or already used start link never yields a new login', async () => {
    const { start } = await seed();
    await db().query("UPDATE bot_meta_grants SET expires_at=now()-interval '1 second'");
    assert.notEqual((await request('start=' + start)).status, 302);
    assert.notEqual((await request('start=' + token())).status, 302);
    const active = await begin();
    assert.notEqual((await request('start=' + active.start)).status, 302);
    await noCredential();
    assert.deepEqual(calls, []);
  });
  test('wrong state and missing or mismatched browser cookies do not exchange a code', async () => {
    const a = await begin(),
      b = await begin();
    assert.equal((await request('code=' + code + '&state=' + token(), a.cookie)).status, 403);
    assert.equal((await request(a.query)).status, 403);
    assert.equal((await request(a.query, b.cookie)).status, 403);
    assert.equal((await request(a.query, a.cookie + '; ' + a.cookie)).status, 403);
    await noCredential();
    assert.deepEqual(calls, []);
  });
  test('only the configured Hugo origin in verification mode can start pairing', async () => {
    const { start } = await seed();
    const q = 'start=' + start;
    const preview = await GET(new NextRequest('https://preview.example.invalid/api/meta/login?' + q));
    assert.equal(preview.status, 403);
    for (const [name, value] of Object.entries({
      META_DM_MODE: 'active',
      META_LOGIN: 'instagram',
      BOT_HANDLE: 'someoneelse',
      IGBOT_DIRECT_MESSAGES: '0',
      APPROVED_SCOPE: 'inbox',
      APP_ORIGIN: 'https://preview.example.invalid',
      VERCEL_ENV: 'preview',
    })) {
      const original = process.env[name];
      try {
        process.env[name] = value;
        assert.equal((await request(q)).status, 403, name);
      } finally {
        if (original === undefined) delete process.env[name];
        else process.env[name] = original;
      }
    }
    assert.equal((await request(q)).status, 302);
    await noCredential();
    assert.deepEqual(calls, []);
  });
  test('expiry between the consent screen and callback rejects the grant', async () => {
    const { query, cookie } = await begin();
    await db().query("UPDATE bot_meta_grants SET expires_at=now()-interval '1 second'");
    assert.equal((await request(query, cookie)).status, 403);
    await noCredential();
    assert.deepEqual(calls, []);
  });
  test('a pairing grant that expires during identity verification stays empty', async () => {
    const { query, cookie } = await begin();
    expireDuringVerification = true;
    assert.equal((await request(query, cookie)).status, 403);
    assert.deepEqual(calls, [exchange, assignments]);
    await noCredential();
  });
  test('duplicate callback parameters and a denied consent cannot exchange a code', async () => {
    const { query, cookie, state } = await begin();
    assert.equal((await request(query + '&code=' + token(), cookie)).status, 403);
    assert.equal((await request(query + '&state=' + token(), cookie)).status, 403);
    assert.equal(
      (await request('error=access_denied&state=' + encodeURIComponent(state), cookie)).status,
      403,
    );
    assert.equal((await request(query, cookie)).status, 403);
    await noCredential();
    assert.deepEqual(calls, []);
  });
  test('concurrent callbacks claim the grant once', async () => {
    const { query, cookie, key } = await begin();
    const pair = await Promise.all([request(query, cookie), request(query, cookie)]);
    assert.deepEqual(pair.map((r) => r.status).sort(), [303, 403]);
    assert.deepEqual(calls, [exchange, assignments]);
    await credential(key);
  });
  test('a failed exchange exposes no provider diagnostics or usable grant', async () => {
    const { query, cookie } = await begin();
    failExchange = true;
    assert.equal((await request(query, cookie)).status, 502);
    assert.equal((await request(query, cookie)).status, 403);
    await noCredential();
    assert.deepEqual(calls, [exchange]);
  });
  test('wrong account ID, renamed account or conflicting assignments never persist a token', async () => {
    const wrongId = { ...target, id: '987654321' };
    for (const accounts of [[wrongId], [{ ...target, username: 'someoneelse' }], [wrongId, target]]) {
      assigned = accounts;
      const { query, cookie } = await begin();
      assert.equal((await request(query, cookie)).status, 502);
      await noCredential();
      assert.deepEqual(calls.splice(0), [exchange, assignments]);
    }
  });
});
