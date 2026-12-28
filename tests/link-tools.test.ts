import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parseEnv } from 'node:util';
import { linkTools } from '../scripts/link-tools.mjs';

const link = {
  connected_account_id: 'ca_demo',
  redirect_url: 'https://connect.composio.dev/link/ln_fake',
  expires_at: new Date(Date.now() + 300000).toISOString(),
};
const cfg = {
  id: 'ac_example',
  toolkit: { slug: 'gmail' },
  status: 'ENABLED',
  auth_scheme: 'OAUTH2',
  is_composio_managed: true,
};
const active = {
  id: 'ca_demo',
  user_id: 'testowner',
  toolkit: { slug: 'gmail' },
  status: 'ACTIVE',
  auth_config: { id: cfg.id, is_disabled: false },
  is_disabled: false,
};
const initial = 'OTHER_SETTING=kept\n# comment\n';
function setup(t: TestContext, steps: unknown[], source = initial) {
  const dir = mkdtempSync(join(tmpdir(), 'igbot-link-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'bot.env');
  writeFileSync(file, source, { mode: 0o600 });
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const reply = steps.shift();
    if (!reply) throw Error('unexpected call');
    return Response.json(reply);
  });
  const opened: string[] = [];
  const options = {
    file,
    env: { COMPOSIO_API_KEY: 'sample', IGBOT_COMPOSIO_USER_ID: 'testowner' },
    open: (url: string) => {
      opened.push(url);
    },
    sleep: async () => {},
  };
  return { options, opened, calls, read: () => readFileSync(file, 'utf8') };
}
test('links with managed OAuth in Chrome, waits for activation, saves only verified IDs and preserves other settings', async (t) => {
  const { options, calls, read, opened } = setup(t, [
    { items: [] },
    { toolkit: cfg.toolkit, auth_config: cfg },
    link,
    { ...active, status: 'INITIATED' },
    active,
  ]);
  assert.deepEqual(await linkTools(['gmail'], options), [{ slug: 'gmail', ok: true }]);
  assert.deepEqual(opened, [link.redirect_url]);
  assert.deepEqual(
    calls.map((c) => new URL(c.url).pathname),
    [
      '/api/v3.1/auth_configs',
      '/api/v3.1/auth_configs',
      '/api/v3.1/connected_accounts/link',
      '/api/v3.1/connected_accounts/ca_demo',
      '/api/v3.1/connected_accounts/ca_demo',
    ],
  );
  assert.deepEqual(JSON.parse(String(calls[2].init.body)), { user_id: 'testowner', auth_config_id: cfg.id });
  for (const { url, init } of calls) {
    assert.equal(new URL(url).origin, 'https://backend.composio.dev');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(new Headers(init.headers).get('x-api-key'), 'sample');
    assert(!url.includes('sample'));
  }
  assert(read().startsWith(initial));
  assert.equal(statSync(options.file).mode & 0o777, 0o600);
  assert.deepEqual(parseEnv(read()), {
    OTHER_SETTING: 'kept',
    IGBOT_COMPOSIO_USER_ID: 'testowner',
    IGBOT_GMAIL_ACCOUNT_ID: active.id,
  });
});
test('configured OAuth IDs are checked for toolkit and approval, existing accounts are reverified without a new grant', async (t) => {
  const { options, calls, opened } = setup(
    t,
    [cfg, link, active, active],
    initial + 'IGBOT_GMAIL_AUTH_CONFIG_ID=' + cfg.id + '\n',
  );
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await linkTools(['gmail'], options), [{ slug: 'gmail', ok: true }]);
  assert.equal(opened.length, 1);
  assert.equal(calls.length, 4);
  assert.equal(calls[0].url, 'https://backend.composio.dev/api/v3.1/auth_configs/ac_example');
});
test('declines an untrusted redirect or expired grant, mismatched owner, service and disabled connection', async (t) => {
  const steps: unknown[] = [];
  const { options, opened, read } = setup(t, steps);
  for (const bad of [
    { redirect_url: 'https://connect.composio.dev.example/link/ln_fake' },
    { expires_at: 'invalid' },
    { connected_account_id: '../ca_other' },
  ]) {
    steps.push({ items: [cfg] }, { ...link, ...bad });
    assert.deepEqual(await linkTools(['gmail'], options), [{ slug: 'gmail', ok: false }]);
  }
  assert.equal(opened.length, 0);
  for (const bad of [
    { status: 'FAILED' },
    { auth_config: { id: 'ac_mismatch' } },
    { id: 'ca_other' },
    { user_id: 'other' },
    { toolkit: { slug: 'googletasks' } },
    { is_disabled: true },
    { experimental: { account_type: 'SHARED' } },
  ]) {
    steps.push({ items: [cfg] }, link, { ...active, ...bad });
    assert.deepEqual(await linkTools(['gmail'], options), [{ slug: 'gmail', ok: false }]);
    assert.equal(read(), initial);
  }
});
test('invalid toolkit names never leave the Mac and edits during setup survive', async (t) => {
  const { options, calls, read } = setup(t, [{ items: [cfg] }, link, active]);
  await assert.rejects(linkTools(['gmail', 'drive'], options));
  assert.equal(calls.length, 0);
  const changed = initial + 'ANOTHER_SETTING=changed\n';
  options.open = () => writeFileSync(options.file, changed);
  assert.deepEqual(await linkTools(['gmail'], options), [{ slug: 'gmail', ok: false }]);
  assert.equal(read(), changed);
});

test('multiple toolkits share one generated owner, verified separately with secrets kept out of results', async (t) => {
  const { options, calls, read } = setup(t, [], initial + 'COMPOSIO_API_KEY=local-only-test\n');
  let owner: string | undefined;
  const slugs = ['gmail', 'googlecalendar', 'googletasks'];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const { pathname, searchParams } = new URL(url);
    const slug = searchParams.get('toolkit_slug');
    if (slug) return Response.json({ items: [{ ...cfg, id: 'ac_' + slug, toolkit: { slug } }] });
    if (pathname.endsWith('/link')) {
      const input = JSON.parse(String(init.body));
      owner ??= input.user_id;
      if (input.user_id !== owner) throw Error();
      return Response.json({ ...link, connected_account_id: input.auth_config_id.replace(/^ac_/, 'ca_') });
    }
    const current = pathname.split('/').at(-1)!.slice(3);
    return Response.json({
      ...active,
      toolkit: { slug: current },
      id: 'ca_' + current,
      user_id: owner,
      auth_config: { id: 'ac_' + current },
    });
  });
  const results = await linkTools([], { ...options, env: {} });
  assert.deepEqual(
    results,
    slugs.map((slug) => ({ slug, ok: true })),
  );
  const settings = parseEnv(read());
  assert.match(settings.IGBOT_COMPOSIO_USER_ID ?? '', /^igbot-[a-f0-9-]{36}$/);
  assert.equal(settings.IGBOT_COMPOSIO_USER_ID, owner);
  assert.equal(calls.length, 9);
  for (const c of calls) assert.equal(new Headers(c.init.headers).get('x-api-key'), 'local-only-test');
  for (const slug of slugs)
    assert.equal(settings['IGBOT_' + slug.toUpperCase() + '_ACCOUNT_ID'], 'ca_' + slug);
});
