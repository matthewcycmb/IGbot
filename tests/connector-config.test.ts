import assert from 'node:assert/strict';
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { catalogBinding, catalogNames, type CatalogRequest } from '../src/server/catalog-tools';
import { connectorEnv } from '../src/server/connector-config';
import { executeTool, toolAvailable, toolBinding } from '../src/server/tool-connectors';

const spec = {
  toolkit: 'todoist',
  account: 'ca_todo',
  slug: 'TODOIST_CREATE_TASK',
  version: '20260901_00',
  args: [{ name: 'content', description: 'title' }],
};
const command: CatalogRequest = { kind: 'catalog', alias: 'todo', values: ['Buy napkins'] };
const catalog = JSON.stringify({ todo: spec });
const source = [
  '# owner settings',
  'OTHER_SECRET=omitted',
  'COMPOSIO_API_KEY=demo',
  'IGBOT_COMPOSIO_USER_ID=operator',
  'IGBOT_GMAIL_ACCOUNT_ID=ca_first',
  "IGBOT_COMPOSIO_ACTIONS='" + catalog + "'",
].join('\n');

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'igbot-hot-test-'));
  const file = join(dir, 'bot.env');
  const original = process.env;
  process.env = {
    NODE_ENV: 'test',
    IGBOT_CONNECTOR_FILE: file,
    COMPOSIO_API_KEY: 'stale',
    IGBOT_COMPOSIO_USER_ID: 'stale',
    IGBOT_GMAIL_ACCOUNT_ID: 'ca_stale',
    IGBOT_COMPOSIO_ACTIONS: catalog,
  };
  t.after(() => {
    process.env = original;
    rmSync(dir, { recursive: true, force: true });
  });
  function replace(body: string | Buffer = source) {
    writeFileSync(file + '.new', body, { mode: 0o600, flag: 'wx' });
    renameSync(file + '.new', file);
  }
  return { file, replace };
}

test('an atomic profile replacement takes effect immediately, and unlink never restores stale credentials', (t) => {
  const { file, replace } = setup(t);
  assert(!toolAvailable('email'));
  assert.deepEqual(catalogNames(), []);
  replace();
  const a = toolBinding('email'),
    b = catalogBinding(command);
  assert(a && b);
  assert.deepEqual(catalogNames(), ['todo']);
  assert.equal(connectorEnv().OTHER_SECRET, undefined);
  replace(source.replace('ca_first', 'ca_other'));
  assert.notEqual(a, toolBinding('email'));
  assert.equal(b, catalogBinding(command));
  const c = toolBinding('email');
  replace(source.replace('ca_first', 'ca_other').replace('KEY=demo', 'KEY=next'));
  assert.notEqual(c, toolBinding('email'));
  assert.notEqual(b, catalogBinding(command));
  replace('OTHER_SECRET=only\n');
  assert(!toolAvailable('email'));
  assert.deepEqual(catalogNames(), []);
  replace();
  unlinkSync(file);
  assert.equal(toolBinding('email'), undefined);
  assert.equal(catalogBinding(command), undefined);
  delete process.env.IGBOT_CONNECTOR_FILE;
  assert.equal(connectorEnv().COMPOSIO_API_KEY, 'stale');
});

test('rejects links, unsafe modes, large files, invalid encoding, bad paths and directories', (t) => {
  const { file, replace } = setup(t);
  replace();
  for (const mode of [0o400, 0o640, 0o700, 0o644]) {
    chmodSync(file, mode);
    assert.deepEqual(connectorEnv(), {});
  }
  chmodSync(file, 0o600);
  linkSync(file, file + '.hard');
  assert.deepEqual(connectorEnv(), {});
  unlinkSync(file + '.hard');
  renameSync(file, file + '.real');
  symlinkSync(file + '.real', file);
  assert.deepEqual(connectorEnv(), {});
  replace(source + '\n#' + 'x'.repeat(128 * 1024));
  assert.deepEqual(connectorEnv(), {});
  replace(Buffer.concat([Buffer.from(source), Buffer.from([0xff])]));
  assert.deepEqual(connectorEnv(), {});
  replace(source + '\0');
  assert.deepEqual(connectorEnv(), {});
  for (const path of ['bot.env', '', tmpdir()]) {
    process.env.IGBOT_CONNECTOR_FILE = path;
    assert.deepEqual(connectorEnv(), {});
  }
});

test('removing a connection during the account check prevents the subsequent write', async (t) => {
  const { replace, file } = setup(t);
  replace();
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    unlinkSync(file);
    return Response.json({
      id: 'ca_first',
      toolkit: { slug: 'gmail' },
      status: 'ACTIVE',
      is_disabled: false,
      user_id: 'operator',
    });
  });
  const result = await executeTool(
    { kind: 'email', to: 'sam@example.org', subject: 'Hi', body: 'Are you free?' },
    'action_1',
    toolBinding('email'),
  );
  assert.deepEqual(result, { status: 'unavailable' });
  assert.equal(fetch.mock.callCount(), 1);
});
