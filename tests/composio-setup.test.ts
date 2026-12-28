import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Script } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { createSetup } from '../scripts/composio-setup.mjs';

// Invoke the HTTP handler in memory. No local listener, browser or provider account.
function harness(t: TestContext, valid = true, existing = '') {
  const dir = mkdtempSync(join(tmpdir(), 'igbot-composio-test-')),
    file = join(dir, 'bot.env');
  writeFileSync(file, 'KEEP=this\n' + existing, { mode: 0o600 });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const external = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ items: [] }, { status: valid ? 200 : 401 }),
  );
  const selected: string[] = [];
  const { server, token } = createSetup(file, async (names: string[]) => {
    selected.push(...names);
    return names.map((slug) => ({ slug, ok: slug === 'gmail' }));
  });
  t.mock.method(server, 'address', () => ({ port: 6803 }));
  const handler = server.listeners('request')[0] as unknown as (req: unknown, res: unknown) => Promise<void>;
  async function call(url: string, content: object = {}, headers: Record<string, string> = {}) {
    const req = {
      headers: {
        host: '127.0.0.1:6803',
        origin: 'http://127.0.0.1:6803',
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
        ...headers,
      },
      method: url === '/' ? 'GET' : 'POST',
      url,
      async *[Symbol.asyncIterator]() {
        yield JSON.stringify(content);
      },
    };
    const result = { headers: new Headers(), status: 0, body: '' };
    await handler(req, {
      setHeader(name: string, v: string) {
        result.headers.set(name, v);
      },
      writeHead(code: number) {
        result.status = code;
        return this;
      },
      end(msg = '') {
        result.body = msg;
      },
    });
    return result;
  }
  return { call, token, external, selected, file, read: () => readFileSync(file, 'utf8') };
}
test('local form clears the token, blocks framing, avoids cache, and starts with the three choices selected', async (t) => {
  const { call, token } = harness(t);
  const res = await call('/');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  assert(!res.body.includes(token));
  assert.match(res.body, /history.replaceState/);
  assert.match(res.body, /type="password"/);
  assert.equal(res.body.match(/ checked>/g)?.length, 3);
  const scripts = [...res.body.matchAll(/<script[^>]*>([^<]*)<\/script>/g)];
  assert.equal(scripts.length, 2);
  for (const part of scripts) new Script(part[1]);
});
test('wrong host, origin, token, content type, unsupported toolkit or large request never reaches Composio', async (t) => {
  const { call, external, read } = harness(t);
  const payload = { key: 'example-key', names: ['gmail'] };
  for (const field of ['host', 'origin', 'authorization', 'content-type']) {
    assert.equal((await call('/connect', payload, { [field]: 'invalid' })).status, 403);
  }
  assert.equal((await call('/connect', { ...payload, names: ['other'] })).status, 403);
  assert.equal((await call('/connect', { ...payload, key: 'k'.repeat(2500) })).status, 403);
  assert.equal(external.mock.callCount(), 0);
  assert.equal(read(), 'KEEP=this\n');
});
test('verified key is private and only selected services open, with individual statuses on recheck', async (t) => {
  const { call, external, read, file, selected, token } = harness(t);
  const key = 'private-demo-key';
  const response = await call('/connect', { key, names: ['gmail', 'googlecalendar', 'gmail'] });
  assert.equal(response.status, 200);
  await setImmediate();
  assert.deepEqual(selected, ['gmail', 'googlecalendar']);
  const { body } = await call('/status');
  assert(!body.includes(key));
  assert(!body.includes(token));
  assert.match(body, /Connected/);
  assert.match(body, /Check access/);
  assert.equal(read(), 'KEEP=this\n\nCOMPOSIO_API_KEY=' + key + '\n');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(external.mock.callCount(), 1);
  await call('/connect', { key: '', names: ['gmail'] });
  await setImmediate();
  assert.equal(selected.length, 3);
});
test('rejected key or replacement cannot change the settings', async (t) => {
  const { call, read, selected } = harness(t, false);
  await call('/connect', { key: 'bad', names: ['gmail'] });
  await setImmediate();
  assert.equal(read(), 'KEEP=this\n');
  assert.equal(selected.length, 0);
  const old = harness(t, true, 'COMPOSIO_API_KEY=existing\n');
  await old.call('/connect', { key: 'replacement', names: ['gmail'] });
  await setImmediate();
  assert.equal(old.external.mock.callCount(), 0);
  assert.equal(old.read(), 'KEEP=this\nCOMPOSIO_API_KEY=existing\n');
});
