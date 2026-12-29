import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startLink, finishLink, disconnectLink } from '../src/server/personal-calendar';
import { salonCalendarOwner } from '../src/server/salon-calendar';

test('Google linking pins a fresh private account and rejects forwarded or mismatched callbacks', async (t) => {
  const old = process.env;
  process.env = {
    ...old,
    APP_ORIGIN: 'https://bot.example',
    APP_SECRET: 'b'.repeat(43),
    HUGO_CALENDAR_LINK_KEY: 'link-test',
    HUGO_SALON_COMPOSIO_API_KEY: 'runtime-test',
    HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID: 'ac_gcal',
  };
  t.after(() => {
    process.env = old;
  });
  let user = '',
    mode = 'ok',
    callback = '';
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const u = new URL(input);
    assert.equal(u.origin, 'https://backend.composio.dev');
    assert.equal(new Headers(init.headers).get('x-api-key'), 'link-test');
    calls.push(init.method + ' ' + u.pathname);
    if (init.method === 'POST') {
      const data = JSON.parse(String(init.body));
      user = data.user_id;
      callback = data.callback_url;
      assert.equal(data.auth_config_id, 'ac_gcal');
      return Response.json({
        redirect_url: 'https://connect.composio.dev/link/auth123',
        connected_account_id: 'ca_1',
        expires_at: new Date(Date.now() + 60000).toISOString(),
      });
    }
    if (init.method === 'DELETE') return Response.json({ success: true });
    return Response.json({
      id: 'ca_1',
      user_id: mode === 'user' ? 'else' : user,
      toolkit: { slug: 'googlecalendar' },
      auth_config: { id: 'ac_gcal', auth_scheme: 'OAUTH2', is_disabled: false },
      status: 'ACTIVE',
      is_disabled: false,
      experimental: { account_type: mode === 'shared' ? 'SHARED' : 'PRIVATE' },
    });
  });
  const { attempt, url } = await startLink();
  assert.ok(url.startsWith('https://connect.composio.dev/link/'));
  assert.equal(user, salonCalendarOwner(attempt.ownerKey));
  const params = new URL(callback).searchParams;
  for (const [k, v] of Object.entries({ user_id: user, connected_account_id: 'ca_1', status: 'success' }))
    params.set(k, v);
  for (const k of ['state', 'user_id', 'connected_account_id', 'status']) {
    const altered = new URLSearchParams(params);
    altered.set(k, 'wrong');
    assert.equal(await finishLink(attempt, altered), false);
  }
  assert.equal(calls.length, 1);
  mode = 'user';
  assert.equal(await finishLink(attempt, params), false);
  mode = 'shared';
  assert.equal(await finishLink(attempt, params), false);
  await assert.rejects(disconnectLink(attempt));
  mode = 'ok';
  assert.ok(await finishLink(attempt, params));
  await disconnectLink(attempt);
  assert.equal(calls.at(-1), 'DELETE /api/v3/connected_accounts/ca_1');
});
