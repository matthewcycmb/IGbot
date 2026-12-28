import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, describe, test, type TestContext } from 'node:test';
import { NextRequest } from 'next/server';
import { GET, POST } from '../src/app/api/[...path]/route';
import { Unipile } from '../src/provider';
import { clearData, db, transaction } from '../src/server/db';
import { syncNext } from '../src/server/process';
import type { SetupState } from '../src/shared';

const schema = 'routes_' + randomBytes(12).toString('hex');
let created = false;
const origin = 'https://pilot.example';
const invite = randomBytes(32).toString('hex');
const secret = randomBytes(32).toString('hex');
const key = 'mock-key';
const account = {
  provider: 'instagram',
  id: 'acc_demo',
  user_id: 'user_1',
  status: 'running',
  name: '@organizer',
};
const dm = { id: 'dm', name: 'Alex', user_id: 'user_2', type: '1to1', is_readonly: false };
const group = { ...dm, id: 'group', type: 'group' };
const connect = { action: 'connect', name: 'Matt', timezone: 'UTC', consent: true };

function installTransport(t: TestContext, beforeAccountResponse?: () => Promise<void>) {
  const calls: string[] = [];
  const remote = { ...account };
  const intents: { state: string; account_id?: string }[] = [];
  const pairing = {
    object: 'AuthenticationCheckpoint',
    intent_id: 'acc_private_intent',
    checkpoint: {
      type: 'UNILOGIN',
      extension_code: 'ABCD-EFGH-2345',
      extension_code_expires_at: new Date(Date.now() + 90_000).toISOString(),
      expires_at: new Date(Date.now() + 180_000).toISOString(),
      extension_store_urls: { chrome: 'https://store.example/private' },
      extension_download_urls: {},
    },
  };
  const links: {
    state: string;
    redirect_uri: string;
    providers?: string;
    account_id?: string;
    config: { instagram: { allow_methods: string[] } };
  }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const u = new URL(url);
    const route = options.method + ' ' + u.pathname;
    calls.push(route);
    assert.equal(u.origin, 'https://api.unipile.com');
    assert.equal(new Headers(options.headers).get('X-API-KEY'), key);
    switch (route) {
      case 'POST /v2/auth/intent':
        intents.push(JSON.parse(String(options.body)));
        return Response.json(pairing);
      case 'POST /v2/auth/link':
        links.push(JSON.parse(String(options.body)));
        return Response.json({ object: 'HostedAuthLink', link: 'https://auth.unipile.com/only-for-testing' });
      case 'GET /v2/accounts/acc_demo':
        await beforeAccountResponse?.();
        return Response.json(remote);
      case 'DELETE /v2/accounts/acc_demo':
        return Response.json({ success: true });
      case 'GET /v2/acc_demo/chats':
        return Response.json({ data: [dm, group] });
      case 'GET /v2/acc_demo/chats/dm':
        return Response.json(dm);
      case 'GET /v2/acc_demo/chats/group':
        return Response.json(group);
      case 'GET /v2/acc_demo/chats/dm/messages': {
        const weekday = new Intl.DateTimeFormat('en', { weekday: 'long', timeZone: 'UTC' }).format(
          Date.now() + 4 * 86400_000,
        );
        return Response.json({
          data: [
            {
              id: 'a',
              chat_id: dm.id,
              sender_id: 'user_1',
              text: `Lunch ${weekday} at 3 pm at The Keg?`,
              is_sender: true,
              timestamp: new Date(Date.now() - 120000).toISOString(),
            },
            {
              id: 'b',
              chat_id: dm.id,
              sender_id: 'user_2',
              text: 'sounds good',
              is_sender: false,
              timestamp: new Date(Date.now() - 60000).toISOString(),
            },
          ],
        });
      }
      default:
        throw Error('Unexpected request');
    }
  });
  t.after(() => assert(!calls.some((x) => x.includes('/send')), 'Control routes must not send a DM'));
  return { calls, links, intents, pairing, remote };
}

function get(path: string, cookie = '') {
  return GET(new NextRequest(origin + '/api/' + path, { headers: { cookie } }));
}
function post(path: string, payload: object, cookie = '', sender = origin) {
  return POST(
    new NextRequest(origin + '/api/' + path, {
      method: 'POST',
      headers: { cookie, origin: sender, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  );
}
async function unlock() {
  const r = await post('unlock', { invite });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie')!;
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /Secure/i);
  assert.match(cookie, /SameSite=lax/i);
  return cookie.split(';')[0];
}
async function status(cookie = ''): Promise<SetupState> {
  const r = await get('status', cookie);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  return r.json();
}
async function control(cookie: string, command: object) {
  const r = await post('control', command, cookie);
  assert.equal(r.status, 200);
  return r.json();
}
async function webhook(type: string, payload: object, valid = true, accountId = account.id) {
  const body = JSON.stringify({
    id: 'evt_' + randomBytes(8).toString('hex'),
    created_at: new Date().toISOString(),
    account_id: accountId,
    account_provider: 'instagram',
    type,
    payload,
  });
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', valid ? secret : 'wrong')
    .update(t + '.' + body)
    .digest('hex');
  const r = await POST(
    new NextRequest(origin + '/api/webhook', {
      method: 'POST',
      headers: { 'unipile-signature': `t=${t},v0=${sig}` },
      body,
    }),
  );
  assert.equal(r.status, valid ? 200 : 401);
}
function callback(cookie: string, state: string, id = account.id) {
  return get('callback?' + new URLSearchParams({ state, account_id: id }), cookie);
}

async function link(t: TestContext) {
  const transport = installTransport(t);
  const { links, intents, pairing } = transport;
  const cookie = await unlock();
  const issued = await control(cookie, connect);
  assert.deepEqual(issued, {
    code: pairing.checkpoint.extension_code,
    expiresAt: pairing.checkpoint.extension_code_expires_at,
  });
  assert.deepEqual(links, []);
  const { state } = intents[0];
  assert(state);
  assert.deepEqual(intents, [{ provider: 'instagram', unilogin: true, state }]);
  const waiting = await status(cookie);
  assert.equal(waiting.pendingApprovalUntil, issued.expiresAt);
  assert.equal(waiting.profile, undefined);
  await webhook('account.add', { state, account });
  const result = await status(cookie);
  assert.equal(result.pendingApprovalUntil, undefined);
  assert.equal(result.profile?.account, account.name);
  assert.equal(result.profile.active, true);
  assert.equal((await status()).profile, undefined);
  assert.equal((await callback(cookie, state)).headers.get('location'), origin + '/?link=error');
  return { cookie, ...transport };
}

function botScope(t: TestContext) {
  process.env.APPROVED_SCOPE = 'bot';
  t.after(() => {
    process.env.APPROVED_SCOPE = 'pilot';
  });
}

describe('private setup routes with an isolated PostgreSQL schema and mocked v2 transport', () => {
  before(async () => {
    const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
    if (
      !url ||
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !/^\/[\w-]+_test$/.test(url.pathname)
    ) {
      throw new Error('Set TEST_DATABASE_URL to a dedicated database ending in _test');
    }
    url.searchParams.set('options', '-c search_path=' + schema);
    Object.assign(process.env, {
      DATABASE_URL: url.href,
      APP_ORIGIN: origin,
      APP_SECRET: randomBytes(32).toString('hex'),
      PILOT_INVITE: invite,
      UNIPILE_API_KEY: key,
      UNIPILE_WEBHOOK_SECRET: secret,
      APPROVED_SCOPE: 'pilot',
    });
    delete process.env.OPENAI_API_KEY;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    const pool = db();
    const check = await pool.query(
      "SELECT current_database() AS name, current_setting('search_path') AS path",
    );
    assert.equal(check.rows[0].name, url.pathname.slice(1));
    assert.equal(check.rows[0].path, schema);
    await pool.query('CREATE SCHEMA ' + schema);
    created = true;
    assert.equal((await pool.query('SELECT current_schema() AS name')).rows[0].name, schema);
    await pool.query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
    await pool.query(await readFile(new URL('../scripts/google.sql', import.meta.url), 'utf8'));
  });

  after(async () => {
    if (created) {
      try {
        await db().query('DROP SCHEMA ' + schema + ' CASCADE');
      } finally {
        await db().end();
      }
    }
  });

  beforeEach(async () => {
    await transaction(clearData);
  });

  test('invite, same-origin POST, signed session, consent and a signed event are all required', async (t) => {
    const { calls, intents } = installTransport(t);
    assert.equal((await status()).signedIn, false);
    assert.equal((await post('unlock', { invite: 'wrong' })).status, 403);
    assert.equal((await post('control', connect)).status, 403);
    const cookie = await unlock();
    assert.equal((await post('control', connect, cookie + 'x')).status, 403);
    assert.equal((await post('control', connect, cookie, 'https://foreign.example')).status, 403);
    assert.equal((await post('control', { ...connect, consent: false }, cookie)).status, 400);
    assert.equal(calls.length, 0);
    await control(cookie, connect);
    const { state } = intents[0];
    await webhook('account.add', { account, state }, false);
    assert.equal((await callback(await unlock(), state)).headers.get('location'), origin + '/?link=error');
    assert.equal(
      (await callback(cookie, state, 'acc_untrusted')).headers.get('location'),
      origin + '/?link=error',
    );
    assert.equal((await status(cookie)).profile, undefined);
    assert.deepEqual(calls, ['POST /v2/auth/intent']);
    await webhook('account.add', { account, state });
    assert.equal((await status(cookie)).profile?.active, true);
  });

  test('a bot callback that disagrees with the signed event cannot link an account', async (t) => {
    botScope(t);
    const { calls, links } = installTransport(t);
    const cookie = await unlock();
    await control(cookie, connect);
    const { state } = links[0];
    assert.equal((await callback(await unlock(), state)).headers.get('location'), origin + '/?link=error');
    assert.equal(
      (await callback(cookie, state, 'acc_untrusted')).headers.get('location'),
      origin + '/?link=pending',
    );
    await webhook('account.add', { account, state });
    assert.equal((await status(cookie)).profile, undefined);
    assert.deepEqual(calls, ['POST /v2/auth/link']);
  });

  for (const webhookFirst of [false, true]) {
    test(
      'dedicated bot hosted sign-in with ' + (webhookFirst ? 'webhook' : 'callback') + ' first',
      async (t) => {
        botScope(t);
        const { links, intents } = installTransport(t);
        const cookie = await unlock();
        const issued = await control(cookie, connect);
        assert.deepEqual(issued, { url: 'https://auth.unipile.com/only-for-testing' });
        assert.deepEqual(intents, []);
        const { state, redirect_uri, providers, config } = links[0];
        assert.equal(redirect_uri, origin + '/api/callback');
        assert.equal(providers, 'instagram');
        assert.deepEqual(config.instagram.allow_methods, ['credentials']);
        assert(state);
        const signed = () => webhook('account.add', { state, account });
        if (webhookFirst) await signed();
        assert.equal((await status(cookie)).profile, undefined);
        const r = await callback(cookie, state);
        assert.equal(r.status, 303);
        assert.equal(r.headers.get('location'), origin + '/?link=pending');
        if (!webhookFirst) {
          const waiting = await status(cookie);
          assert.equal(waiting.linking, true);
          assert.equal(waiting.profile, undefined);
          await signed();
        }
        assert.equal((await status(cookie)).profile?.active, true);
        assert.equal((await callback(cookie, state)).headers.get('location'), origin + '/?link=error');
      },
    );
  }

  test('retired personal sign-in methods cannot issue links or replace a pending code', async (t) => {
    const { calls, intents } = installTransport(t);
    const cookie = await unlock();
    await control(cookie, connect);
    for (const method of ['hosted', 'handoff', 'unilogin']) {
      const response = await post('control', { ...connect, method }, cookie);
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /refresh/i);
    }
    assert.deepEqual(calls, ['POST /v2/auth/intent']);
    await webhook('account.add', { account, state: intents[0].state });
    assert.equal((await status(cookie)).profile?.active, true);
  });

  test('a pending hosted sign-in cannot activate a personal account, even after the redirect grace period', async (t) => {
    botScope(t);
    const { links, calls } = installTransport(t);
    const cookie = await unlock();
    await control(cookie, connect);
    const { state } = links[0];
    process.env.APPROVED_SCOPE = 'pilot';
    assert.equal((await callback(cookie, state)).headers.get('location'), origin + '/?link=error');
    await webhook('account.add', { account, state });
    await db().query("UPDATE auth_attempt SET expires_at=now()+interval '8 minutes'");
    const result = await status(cookie);
    assert.equal(result.profile, undefined);
    assert.equal(result.pendingApprovalUntil, undefined);
    assert.deepEqual(calls, ['POST /v2/auth/link']);
  });

  test('setup refuses credentials, session material and client-selected account IDs before calling the provider', async (t) => {
    const { calls } = installTransport(t);
    const phone = await unlock();
    for (const input of [
      { method: 'hosted' },
      { method: 'credentials' },
      { method: 'cookies' },
      { password: 'fake-private' },
      { method: 'pair', credentials: { username: 'fake-private' } },
      { method: 'pair', cookies: { sessionid: 'fake-private' } },
      { method: 'handoff', session: 'fake-private' },
      { method: 'unilogin', sessionid: 'fake-private' },
      { method: 'pair', account_id: 'acc_untrusted' },
      { method: 'pair', state: 'fake-private' },
      { method: 'pair', consent: false },
    ]) {
      const response = await post('control', { ...connect, ...input }, phone);
      assert.equal(response.status, 400);
      assert.doesNotMatch(await response.text(), /fake-private|acc_untrusted/);
    }
    assert.deepEqual(calls, []);
    assert.equal((await db().query('SELECT 1 FROM auth_attempt')).rowCount, 0);
  });

  test('code pairing requires no name and the account owner can personalize the sign-off on selection', async (t) => {
    const { intents, links } = installTransport(t);
    const cookie = await unlock();
    await control(cookie, { action: 'connect', timezone: 'America/Vancouver', consent: true });
    await webhook('account.add', { account, state: intents[0].state });
    const profile = (await status(cookie)).profile!;
    assert.equal(profile.name, '');
    assert.equal(profile.timezone, 'America/Vancouver');
    assert.equal(profile.chats.length, 0);
    await control(cookie, { action: 'select', chatId: dm.id, consent: true, name: 'Sam' });
    assert.equal((await status(cookie)).profile!.name, 'Sam');
    assert.equal((await post('control', connect, cookie)).status, 400);
    assert.equal(intents.length, 1);
    assert.equal(links.length, 0);
  });
  test('hosted error redirects never report success or attach an account', async (t) => {
    botScope(t);
    const { links } = installTransport(t);
    const phone = await unlock();
    await control(phone, connect);
    const failed =
      '?error_type=authorization_cancelled&account_id=' + account.id + '&state=' + links[0].state;
    for (const query of [
      failed,
      '?state=' + links[0].state,
      '?state=' + links[0].state + '&account_id=' + account.id + '&error_title=cancelled',
      '?state=' + links[0].state + '&account_id=' + account.id + '&provider=linkedin',
    ])
      assert.equal((await get('callback' + query, phone)).headers.get('location'), origin + '/?link=error');
    assert.equal((await status(phone)).linking, false);
    for (const query of [failed, '?error=cancelled', '']) {
      const response = await get('return-to-phone' + query);
      assert.equal(response.headers.get('location'), origin + '/?link=phone-error');
      assert.equal(response.headers.get('set-cookie'), null);
    }
  });
  test('legacy return links grant no access and only a verified signed event pairs the initiating phone', async (t) => {
    const { intents, pairing, links, calls } = installTransport(t);
    const phone = await unlock();
    const other = await unlock();
    const result = await control(phone, connect);
    assert.deepEqual(Object.keys(result).sort(), ['code', 'expiresAt']);
    assert.equal(result.code, pairing.checkpoint.extension_code);
    assert.equal(
      result.expiresAt,
      (await db().query('SELECT expires_at FROM auth_attempt')).rows[0].expires_at.toISOString(),
    );
    const { state } = intents[0];
    assert.equal(links.length, 0);
    assert.equal((await callback(phone, state)).headers.get('location'), origin + '/?link=error');
    const done = await get('return-to-phone?state=' + state + '&account_id=' + account.id);
    assert.equal(done.headers.get('location'), origin + '/?link=phone');
    assert.equal(done.headers.get('set-cookie'), null);
    assert.equal((await status(phone)).profile, undefined);
    await webhook('account.add', { account, state }, false);
    assert.equal((await status(phone)).profile, undefined);
    await webhook('account.add', { account, state });
    assert.equal((await status(other)).profile, undefined);
    const paired = (await status(phone)).profile;
    assert.equal(paired?.active, true);
    assert.equal(paired?.chats.length, 0);
    assert.equal((await status()).profile, undefined);
    assert.deepEqual(calls, ['POST /v2/auth/intent', 'GET /v2/accounts/acc_demo']);
  });

  test('extension pairing discloses the code only once, respects provider expiry and binds only on the initiating phone', async (t) => {
    const { intents, pairing, calls } = installTransport(t);
    const phone = await unlock();
    const other = await unlock();
    const response = await post('control', { ...connect, method: 'pair' }, phone);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('set-cookie'), null);
    const { extension_code: code, extension_code_expires_at: expiresAt } = pairing.checkpoint;
    assert.deepEqual(await response.json(), { code, expiresAt });
    const { state } = intents[0];
    assert(state);
    assert.deepEqual(intents, [{ provider: 'instagram', unilogin: true, state }]);
    const attempt = (await db().query('SELECT * FROM auth_attempt')).rows[0];
    assert.equal(attempt.expires_at.toISOString(), expiresAt);
    assert.equal(attempt.state, state);
    assert.equal(attempt.handoff, true);
    assert.equal(attempt.expected_id, null);
    const privateData = /ABCD-EFGH-2345|acc_private_intent|store\.example/;
    assert.doesNotMatch(JSON.stringify(attempt), privateData);
    assert.equal((await callback(phone, state)).headers.get('location'), origin + '/?link=error');
    await webhook('account.add', { account, state }, false);
    await webhook('account.add', { account, state: 'other-state' });
    const reopened = await post('unlock', { invite }, phone);
    assert.equal(reopened.status, 200);
    assert.equal(reopened.headers.get('set-cookie'), null);
    for (const session of [phone, other, '']) {
      const pending = await status(session);
      assert.equal(pending.profile, undefined);
      assert.equal(pending.pendingApprovalUntil, session === phone ? expiresAt : undefined);
      assert.doesNotMatch(JSON.stringify(pending), privateData);
    }
    await webhook('account.add', { account, state });
    await control(other, { action: 'cancel-handoff' });
    assert.equal((await status(other)).profile, undefined);
    assert.deepEqual(calls, ['POST /v2/auth/intent']);
    const linked = await status(phone);
    assert.equal(linked.profile?.active, true);
    assert.deepEqual(linked.profile?.chats, []);
    assert.doesNotMatch(JSON.stringify(linked), privateData);
    await webhook('account.add', { account, state });
    await status(phone);
    assert.equal((await db().query('SELECT 1 FROM auth_attempt')).rowCount, 0);
    assert.deepEqual(calls, ['POST /v2/auth/intent', 'GET /v2/accounts/acc_demo']);
  });

  test('pairing rejects expired provider codes and caps longer requests at ten minutes', async (t) => {
    const { pairing } = installTransport(t);
    const phone = await unlock();
    const command = { ...connect, method: 'pair' };
    pairing.checkpoint.extension_code_expires_at = new Date(Date.now() - 1000).toISOString();
    const failed = await post('control', command, phone);
    assert.equal(failed.status, 503);
    assert.doesNotMatch(await failed.text(), /ABCD-EFGH-2345|acc_private_intent/);
    assert.equal((await db().query('SELECT 1 FROM auth_attempt')).rowCount, 0);
    const start = Date.now();
    pairing.checkpoint.extension_code_expires_at = new Date(start + 3600000).toISOString();
    pairing.checkpoint.expires_at = pairing.checkpoint.extension_code_expires_at;
    const { expiresAt } = await control(phone, command);
    assert(Date.parse(expiresAt) >= start + 600000 && Date.parse(expiresAt) <= Date.now() + 600000);
    assert.equal(
      (await db().query('SELECT expires_at FROM auth_attempt')).rows[0].expires_at.toISOString(),
      expiresAt,
    );
  });

  for (const method of ['pair', undefined]) {
    test(
      (method ?? 'default') + ' attempts cannot be redeemed after cancellation, expiry or replacement',
      async (t) => {
        const { intents, calls } = installTransport(t);
        const phone = await unlock();
        const start = async () => {
          await control(phone, { ...connect, method });
          return intents.at(-1)!.state;
        };
        const cancelled = await start();
        await control(phone, { action: 'cancel-handoff' });
        await webhook('account.add', { account, state: cancelled });
        assert.equal((await status(phone)).profile, undefined);
        const expired = await start();
        await db().query("UPDATE auth_attempt SET expires_at=now()-interval '1 minute'");
        await webhook('account.add', { account, state: expired });
        assert.equal((await status(phone)).profile, undefined);
        const previous = await start();
        await webhook('account.add', { account, state: previous });
        const current = await start();
        assert.notEqual(previous, current);
        await webhook('account.add', { account, state: previous });
        assert.equal((await status(phone)).profile, undefined);
        assert(!calls.some((call) => call.startsWith('GET ')));
        await webhook('account.add', { account, state: current });
        assert.equal((await status(phone)).profile?.active, true);
      },
    );
  }

  test('cancelling a signed pairing during account verification still prevents activation', async (t) => {
    const { intents, calls } = installTransport(t, async () => {
      await control(phone, { action: 'cancel-handoff' });
    });
    const phone = await unlock();
    await control(phone, { ...connect, method: 'pair' });
    const { state } = intents[0];
    await webhook('account.add', { account, state });
    assert.equal((await status(phone)).profile, undefined);
    assert.equal((await db().query('SELECT 1 FROM auth_attempt')).rowCount, 0);
    await webhook('account.add', { account, state });
    assert.equal((await status(phone)).profile, undefined);
    assert.deepEqual(calls, ['POST /v2/auth/intent', 'GET /v2/accounts/acc_demo']);
  });

  test('extension reconnection requires both the original account and original Instagram identity', async (t) => {
    const { cookie, intents, remote, calls } = await link(t);
    await control(cookie, { action: 'select', chatId: dm.id, consent: true });
    await webhook('account.status.disconnected', { timestamp: new Date().toISOString() });
    remote.status = 'disconnected';
    await control(cookie, { ...connect, method: 'pair' });
    remote.status = 'running';
    const { state } = intents[1];
    assert.deepEqual(intents.slice(1), [
      { provider: 'instagram', unilogin: true, account_id: account.id, state },
    ]);
    const other = { ...account, id: 'acc_wrong' };
    const before = calls.length;
    await webhook('account.reconnect', { account: other, state }, true, other.id);
    assert.equal((await status(cookie)).profile?.active, false);
    assert.equal(calls.length, before);
    await webhook('account.reconnect', { account, state });
    remote.user_id = 'user_other';
    assert.equal((await get('status', cookie)).status, 403);
    assert.equal((await db().query('SELECT active FROM organizer')).rows[0].active, false);
    remote.user_id = account.user_id;
    const restored = (await status(cookie)).profile!;
    assert.equal(restored.active, true);
    assert.deepEqual(
      restored.chats.map((chat) => chat.id),
      [dm.id],
    );
  });

  test('checking a grant outside Safari never starts or replaces a pairing request', async (t) => {
    const { cookie, calls, remote, intents, links } = await link(t);
    await webhook('account.status.disconnected', { timestamp: new Date().toISOString() });
    remote.status = 'disconnected';
    const retry = { ...connect, method: 'pair', restoreOnly: true };
    const before = calls.length;
    assert.deepEqual(await control(cookie, retry), { restored: false });
    assert.deepEqual(calls.slice(before), ['GET /v2/accounts/acc_demo']);
    assert.equal((await status(cookie)).pendingApprovalUntil, undefined);
    assert.equal(intents.length, 1);
    assert.equal(links.length, 0);
    await control(cookie, { ...connect, method: 'pair' });
    const pending = (await status(cookie)).pendingApprovalUntil;
    assert.ok(pending);
    assert.deepEqual(await control(cookie, retry), { restored: false });
    assert.equal((await status(cookie)).pendingApprovalUntil, pending);
    assert.equal(intents.length, 2);
    remote.status = 'running';
    assert.deepEqual(await control(cookie, retry), { restored: true });
    assert.equal((await status(cookie)).pendingApprovalUntil, undefined);
  });

  test('one tap restores an already authorized account only after checking the original identity', async (t) => {
    const { cookie, calls, remote, intents, links } = await link(t);
    await control(cookie, { action: 'select', chatId: dm.id, consent: true });
    await webhook('account.status.disconnected', { timestamp: new Date().toISOString() });
    const retry = { ...connect, method: 'pair' };
    remote.user_id = 'user_other';
    assert.equal((await post('control', retry, cookie)).status, 403);
    assert.equal((await status(cookie)).profile?.active, false);
    remote.user_id = account.user_id;
    const before = calls.length;
    assert.equal((await post('control', { ...retry, consent: false }, cookie)).status, 400);
    assert.deepEqual(await control(cookie, retry), { restored: true });
    assert.deepEqual(calls.slice(before), ['GET /v2/accounts/acc_demo']);
    assert.equal(intents.length, 1);
    assert.equal(links.length, 0);
    const restored = await status(cookie);
    assert.equal(restored.profile?.active, true);
    assert.equal(restored.profile?.chats[0].id, dm.id);
    assert.equal(restored.pendingApprovalUntil, undefined);
    assert.equal((await db().query('SELECT * FROM auth_attempt')).rowCount, 0);
  });

  test('the organizer can preview and choose only a supported invitation style without a send', async (t) => {
    const { cookie, calls } = await link(t);
    assert.equal((await status(cookie)).profile?.promptStyle, 1);
    const before = calls.length;
    for (const style of [0, 6, 1.5, '4', null])
      assert.equal((await post('control', { action: 'style', style }, cookie)).status, 400);
    assert.equal((await post('control', { action: 'style', style: 3 })).status, 403);
    await control(cookie, { action: 'style', style: 3 });
    assert.equal((await status(cookie)).profile?.promptStyle, 3);
    assert.equal(calls.length, before);
    assert.equal((await db().query('SELECT * FROM deliveries')).rowCount, 0);
  });

  test('an interrupted hosted redirect is recoverable only by the initiating session with a signed account event', async (t) => {
    botScope(t);
    const { links, calls } = installTransport(t);
    const original = await unlock();
    const other = await unlock();
    await control(original, connect);
    await db().query("UPDATE auth_attempt SET expires_at=now()+interval '8 minutes'");
    const state = links[0].state;
    await webhook('account.add', { account, state }, false);
    assert.equal((await status(original)).profile, undefined);
    await webhook('account.add', { account, state: 'unrelated' });
    assert.equal((await status(original)).profile, undefined);
    await webhook('account.add', { account, state });
    assert.equal((await status(other)).profile, undefined);
    assert.equal((await status(original)).profile?.active, true);
    assert.deepEqual(calls, ['POST /v2/auth/link', 'GET /v2/accounts/acc_demo']);
    assert.equal((await db().query('SELECT * FROM auth_attempt')).rowCount, 0);
    assert.equal((await db().query('SELECT * FROM threads')).rowCount, 0);
  });
  for (const method of ['pair', undefined])
    test(
      'inbox defaults on after verified ' +
        (method ?? 'default') +
        ' setup without preloading any conversations',
      async (t) => {
        process.env.APPROVED_SCOPE = 'inbox';
        t.after(() => {
          process.env.APPROVED_SCOPE = 'pilot';
        });
        const { calls, intents, links } = installTransport(t);
        const cookie = await unlock();
        assert.equal((await status(cookie)).inboxDefault, true);
        assert.equal((await post('control', { ...connect, method }, cookie)).status, 409);
        await control(cookie, { ...connect, method, inbox: true });
        const state = intents[0].state;
        assert.equal(links.length, 0);
        assert.equal((await status(cookie)).profile, undefined);
        await webhook('account.add', { account, state });
        const p = (await status(cookie)).profile!;
        assert(p.active && p.all);
        assert.equal(p.promptStyle, 1);
        assert.deepEqual(p.chats, []);
        assert.equal(p.excludedCount, 0);
        const select = { action: 'select', chatId: dm.id, consent: true };
        assert.equal((await post('control', select, cookie)).status, 400);
        assert.equal(await syncNext(new Unipile(key)), false);
        assert(!calls.some((x) => x.includes('/chats')));
        assert.equal((await db().query('SELECT 1 FROM sync_cursor')).rowCount, 0);
        assert.equal(
          (await db().query('SELECT 1 FROM organizer WHERE all_chats AND enabled_at IS NOT NULL')).rowCount,
          1,
        );
        await control(cookie, { action: 'mute', chatId: group.id });
        const list = await (await get('chats', cookie)).json();
        assert.deepEqual(
          list.items.map((c: { muted: boolean }) => c.muted),
          [false, true],
        );
        assert.equal((await status(cookie)).profile?.excludedCount, 1);
        const excluded = await (await get('chats?excluded=1', cookie)).json();
        assert.deepEqual(excluded.items, [
          { id: group.id, name: group.name, group: true, muted: true, stopped: false },
        ]);
        await control(cookie, { action: 'unmute', chatId: group.id });
        assert.equal((await status(cookie)).profile?.excludedCount, 0);
        await db().query('UPDATE threads SET muted=true,stopped=true');
        assert.equal((await post('control', { action: 'unmute', chatId: group.id }, cookie)).status, 403);
        assert.equal((await status(cookie)).profile?.excludedCount, 1);
        assert(!calls.some((x) => x.includes('/messages')));
      },
    );

  test('expanding an existing pilot does not overwrite its reminders, exclusions or start date on retry', async (t) => {
    const { cookie } = await link(t);
    await control(cookie, { action: 'select', chatId: dm.id, consent: true });
    await db().query(
      `INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,status)
      VALUES($1,'scheduled',1,'remind',now()+interval '2 days','pending')`,
      [dm.id],
    );
    process.env.APPROVED_SCOPE = 'inbox';
    t.after(() => {
      process.env.APPROVED_SCOPE = 'pilot';
    });
    const expand = { action: 'inbox', consent: true };
    await control(cookie, expand);
    const start = (await db().query('SELECT enabled_at FROM organizer')).rows[0].enabled_at;
    await control(cookie, { action: 'mute', chatId: group.id });
    await control(cookie, expand);
    assert.deepEqual((await db().query('SELECT enabled_at FROM organizer')).rows[0].enabled_at, start);
    assert.equal((await status(cookie)).profile?.excludedCount, 1);
    assert.equal((await db().query("SELECT 1 FROM deliveries WHERE status='pending'")).rowCount, 1);
  });

  test('code pairing, single chat pilot, private catch-up, activation and pause', async (t) => {
    const { cookie, calls } = await link(t);
    assert.deepEqual((await (await get('chats', cookie)).json()).items, [
      { id: dm.id, name: dm.name, group: false },
    ]);
    const select = { action: 'select', chatId: dm.id, consent: true };
    assert.equal((await post('control', { ...select, chatId: group.id }, cookie)).status, 400);
    await control(cookie, select);
    assert.equal((await post('control', select, cookie)).status, 400);
    assert.equal((await post('control', { action: 'inbox', consent: true }, cookie)).status, 400);
    await syncNext(new Unipile(key));
    const profile = (await status(cookie)).profile!;
    assert.equal(profile.chats[0].id, dm.id);
    const plan = profile.plans[0];
    assert.equal(plan.status, 'suggested');
    assert.equal(plan.location, 'The Keg');
    assert.doesNotMatch(JSON.stringify(profile), /sounds good|user_2|participants|evidence/);
    assert.equal((await db().query('SELECT * FROM deliveries')).rowCount, 0);
    await control(cookie, { action: 'activate', chatId: dm.id, planId: plan.id });
    assert.equal((await status(cookie)).profile?.plans[0].status, 'confirming');
    assert.equal((await db().query("SELECT * FROM deliveries WHERE status='pending'")).rowCount, 1);
    await control(cookie, { action: 'pause', paused: true });
    assert.equal((await status(cookie)).profile?.paused, true);
    const requests = calls.length;
    assert.equal((await get('chats', cookie)).status, 400);
    assert.equal(calls.length, requests);
    await control(cookie, { action: 'pause', paused: false });
    assert.deepEqual((await status(cookie)).profile?.plans, []);
    assert.equal((await db().query("SELECT * FROM deliveries WHERE status='pending'")).rowCount, 0);
  });

  test('private suggestions with no place can still be activated', async (t) => {
    const { cookie } = await link(t);
    await control(cookie, { action: 'select', chatId: dm.id, consent: true });
    await syncNext(new Unipile(key));
    await db().query("UPDATE threads SET plans=plans #- '{0,location}'");
    const plan = (await status(cookie)).profile!.plans[0];
    assert.equal(plan.status, 'suggested');
    const target = { chatId: dm.id, planId: plan.id };
    await control(cookie, { ...target, action: 'activate' });
    assert.equal((await status(cookie)).profile!.plans[0].status, 'confirming');
    assert.equal(
      (await db().query("SELECT 1 FROM deliveries WHERE status='pending' AND kind='confirm'")).rowCount,
      1,
    );
  });

  test('pending revisions only surface on a calendar to withdraw a previous confirmed time', async (t) => {
    const { cookie } = await link(t);
    await control(cookie, { action: 'select', chatId: dm.id, consent: true });
    await syncNext(new Unipile(key));
    await control(cookie, { action: 'calendar', enabled: true });
    const profile = (await status(cookie)).profile!;
    const feeds = [profile.calendar!, profile.googleFeed!].map((url) => url.slice((origin + '/api/').length));
    for (const state of ['deciding', 'rescheduling', 'approving', 'confirming']) {
      await db().query("UPDATE threads SET plans=jsonb_set(plans,'{0,status}',to_jsonb($1::text))", [state]);
      for (const feed of feeds) assert.doesNotMatch(await (await get(feed)).text(), /VEVENT/);
    }
    const old = new Date(Date.now() + 48 * 3600_000).toISOString();
    await db().query("UPDATE threads SET plans=jsonb_set(plans,'{0}', (plans->0) || $1::jsonb)", [
      JSON.stringify({ status: 'approving', followUp: 'approval', revision: 2, withdrawnStart: old }),
    ]);
    await db().query(
      "INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,status) VALUES($1,$2,2,'followup',now(),'unavailable')",
      [dm.id, profile.plans[0].id],
    );
    const card = (await status(cookie)).profile!.plans[0];
    assert.equal(card.failure, 'followup');
    assert.match(card.copyText!, /does this change work for you\?[\s\S]*at The Keg/);
    for (const feed of feeds) {
      const calendar = await (await get(feed)).text();
      assert.match(calendar, /STATUS:CANCELLED/);
      assert(calendar.includes('DTSTART:' + old.replace(/[-:]|\.\d{3}/g, '')));
      assert.doesNotMatch(calendar, /The Keg|Lunch|change work for you|VALARM/);
    }
    await db().query("UPDATE threads SET plans=jsonb_set(plans,'{0}', (plans->0) || $1::jsonb)", [
      JSON.stringify({ status: 'rescheduling', followUp: 'details', needs: 'when', revision: 3 }),
    ]);
    const pending = (await status(cookie)).profile!.plans[0];
    assert.equal(pending.copyText, null);
    assert.equal(pending.needs, 'when');
  });

  test('calendar privacy, default code reconnection and account removal', async (t) => {
    const { cookie, calls, links, intents, remote } = await link(t);
    await control(cookie, { action: 'select', chatId: dm.id, consent: true });
    await syncNext(new Unipile(key));
    await control(cookie, { action: 'calendar', enabled: true });
    const feed = (await status(cookie)).profile!.calendar!.slice((origin + '/api/').length);
    const googleFeed = (await status(cookie)).profile!.googleFeed!.slice((origin + '/api/').length);
    assert.notEqual(feed, googleFeed);
    assert.equal((await get('calendar/invalid.ics')).status, 404);
    const privateFeed = await get(feed);
    assert.match(privateFeed.headers.get('content-type')!, /text\/calendar/);
    assert.doesNotMatch(await privateFeed.text(), /VEVENT|Alex|Lunch/);
    // Seed the post-confirmation state directly. Worker behavior has its own suite.
    await db().query(`UPDATE threads SET plans=jsonb_set(plans,'{0,status}','"confirmed"') WHERE id=$1`, [
      dm.id,
    ]);
    const ics = await (await get(feed)).text();
    assert.match(ics, /SUMMARY:Lunch/);
    assert.match(ics, /BEGIN:VALARM/);
    const google = await (await get(googleFeed)).text();
    assert.match(google, /SUMMARY:Lunch/);
    assert.doesNotMatch(google, /CLASS:|DESCRIPTION|VALARM|ATTENDEE|ORGANIZER|Alex|Matt|The Keg/);
    assert.doesNotMatch(ics, /Alex|user_2|sounds good|The Keg/);
    await webhook('account.status.disconnected', { timestamp: new Date().toISOString() });
    assert.equal((await status(cookie)).profile?.active, false);
    assert.match(await (await get(feed)).text(), /automatic check-in was unavailable/);
    remote.status = 'disconnected';
    await control(cookie, connect);
    remote.status = 'running';
    assert.equal(links.length, 0);
    const { state } = intents[1];
    assert.deepEqual(intents[1], { provider: 'instagram', unilogin: true, account_id: account.id, state });
    await webhook('account.reconnect', { account, state });
    assert.equal((await status(cookie)).profile?.active, true);
    const disconnect = await post('control', { action: 'delete' }, cookie);
    assert.equal((await disconnect.json()).deleted, true);
    assert.match(disconnect.headers.get('set-cookie')!, /igbot_session=;/);
    assert.equal(calls.at(-1), 'DELETE /v2/accounts/acc_demo');
    assert.equal((await get(feed)).status, 404);
    assert.equal((await db().query('SELECT * FROM threads')).rowCount, 0);
    assert.equal((await db().query('SELECT * FROM events')).rowCount, 0);
  });
});
