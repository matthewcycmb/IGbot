import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { existsSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { clickReviewedButton, desktopStatus } from '../src/server/desktop-driver';

const target = { pid: 1271, title: 'Hugo review ' + '3'.repeat(32), label: 'Search' } as const;
const window = {
  pid: target.pid,
  title: target.title,
  id: 'w-12',
  app_name: 'Google Chrome',
  process_instance: 'test-1271',
  accessible: true,
  minimized: false,
  visible: true,
};
const status = {
  version: '1.4.1',
  permissions: { accessibility: { state: 'granted' } },
  supported_surfaces: ['window'],
};
const button = { role: 'button', name: target.label, available_actions: ['Click'], ref_id: '@s1234:e9' };
const tree = { role: 'window', children: [{ role: 'webarea', children: [button] }] };
const snapshot = {
  app: window.app_name,
  window: { id: window.id, title: window.title },
  snapshot_id: 's1234',
  complete: true,
  tree,
};
const click = {
  action: 'click',
  disposition: { delivery: 'delivered_unverified' },
  steps: [{ outcome: 'succeeded', mechanism: 'semantic_api' }],
};

function fake(t: TestContext) {
  let responses: unknown[] = [];
  const calls: { binary: string; args: string[]; options: childProcess.ExecFileOptions }[] = [];
  // Install the process stub BEFORE enabling the test flag. No test command
  // ever reaches the installed binary or a real application.
  t.mock.method(
    childProcess,
    'execFile',
    (
      binary: string,
      args: string[],
      options: childProcess.ExecFileOptions,
      callback: (e: Error | null, output: string) => void,
    ) => {
      calls.push({ binary, args, options });
      const data = responses.shift();
      if (data instanceof Error) callback(data, '');
      else callback(null, JSON.stringify({ version: '2.7', command: args[0], ok: true, data }));
    },
  );
  const previous = process.env;
  process.env = {
    NODE_ENV: 'test',
    HUGO_ISOLATED_DESKTOP: '1',
    OPENAI_API_KEY: 'secret',
    AGENT_DESKTOP_HOME: '/another/session',
    AGENT_DESKTOP_MACOS_HELPER_PATH: 'unsafe',
  };
  t.after(() => {
    process.env = previous;
    for (const { options } of calls)
      assert.ok(options.cwd && !existsSync(options.cwd), 'state directory must be cleaned');
  });
  return {
    calls,
    scenario(...values: unknown[]) {
      responses = values;
      calls.length = 0;
    },
  };
}

test('status is nonidentifying and leaves isolation off by default', async (t) => {
  const driver = fake(t);
  delete process.env.HUGO_ISOLATED_DESKTOP;
  driver.scenario({ ...status, state_root: 'private-path', session: 'private-session' });
  assert.deepEqual(await desktopStatus(), { installed: true, accessibility: true, isolated: false });
  assert.deepEqual(
    driver.calls.map((c) => c.args),
    [['status']],
  );
  await assert.rejects(clickReviewedButton(target));
  assert.equal(driver.calls.length, 1);
  driver.scenario({ ...status, supported_surfaces: [] });
  assert.deepEqual(await desktopStatus(), { installed: true, accessibility: false, isolated: false });
  driver.scenario(new Error('hidden diagnostic'));
  assert.deepEqual(await desktopStatus(), { installed: false, accessibility: false, isolated: false });
});

test('only a fresh unique semantic button ref is used, with no shell, secrets or persistent desktop state', async (t) => {
  const driver = fake(t);
  for (const label of ['Search', 'Check availability', 'Open 1', 'Open 40', 'Book table'] as const) {
    const row = { ...window, title: window.title + ' - Google Chrome' };
    const page = {
      ...snapshot,
      window: row,
      tree: { role: 'webarea', children: [{ ...button, name: label }] },
    };
    driver.scenario(status, [row, { ...row, pid: 12, id: 'w-2', title: 'private' }], page, [row], click);
    await clickReviewedButton({ ...target, label });
    const { calls } = driver;
    assert.deepEqual(
      calls.map((c) => c.args[0]),
      ['status', 'list-windows', 'snapshot', 'list-windows', 'click'],
    );
    assert.deepEqual(calls[2].args.slice(1, 5), ['--app', window.app_name, '--window-id', window.id]);
    assert.deepEqual(calls.at(-1)?.args, ['click', button.ref_id, '--timeout-ms', '1800']);
    assert.deepEqual(calls[1].args, calls[3].args);
    for (const { binary, args, options } of calls) {
      assert.match(binary, /agent-desktop\/bin\/agent-desktop-(?:linux|darwin)-(?:arm64|x64)$/);
      assert.equal(options.shell, false);
      assert.equal(options.env?.AGENT_DESKTOP_HOME, calls[0].options.cwd);
      assert.equal(options.env?.OPENAI_API_KEY, undefined);
      assert.notEqual(options.env?.AGENT_DESKTOP_MACOS_HELPER_PATH, 'unsafe');
      assert.ok(
        options.timeout && options.timeout <= 3500 && options.maxBuffer && options.maxBuffer <= 512 * 1024,
      );
      assert.doesNotMatch(args.join(' '), /--headed|private|secret|Hugo review|Book table/);
    }
  }
});

test('arbitrary commands, unpinned PIDs and diagnostic logging are rejected before any process starts', async (t) => {
  const { calls } = fake(t);
  for (const changed of [
    { pid: -1 },
    { pid: 1 },
    { pid: 3.1 },
    { title: 'Google Chrome' },
    { title: target.title + ' - additional' },
    { label: 'Pay' },
    { label: 'Open 0' },
    { label: 'Open 41' },
    { label: 'Open 1 && exit' },
  ]) {
    await assert.rejects(clickReviewedButton({ ...target, ...changed } as typeof target));
  }
  process.env.NODE_DEBUG = 'child_process';
  await assert.rejects(clickReviewedButton(target));
  assert.equal(calls.length, 0);
});

test('ambiguous windows, process reuse and changed title stop without clicking', async (t) => {
  const driver = fake(t);
  for (const invalid of [
    [],
    [window, window],
    [{ ...window, pid: 111 }],
    [{ ...window, title: 'unrelated' }],
    [{ ...window, id: '--help' }],
    [{ ...window, accessible: false }],
    [{ ...window, visible: null }],
    [{ ...window, process_instance: null }],
    [{ ...window, minimized: true }],
    [{ ...window, app_name: 'Terminal' }],
  ]) {
    driver.scenario(status, invalid);
    await assert.rejects(clickReviewedButton(target));
    assert.deepEqual(
      driver.calls.map((c) => c.args[0]),
      ['status', 'list-windows'],
    );
  }
  for (const changed of [{ id: 'w-2' }, { process_instance: 'new' }, { title: 'private' }]) {
    driver.scenario(status, [window], snapshot, [{ ...window, ...changed }]);
    await assert.rejects(clickReviewedButton(target));
    assert.equal(driver.calls.length, 4);
  }
});

test('no action on stale, forged, truncated, ambiguous or oversized accessibility trees', async (t) => {
  const driver = fake(t);
  for (const broken of [
    { ...snapshot, complete: false },
    { ...snapshot, truncated: true },
    { ...snapshot, window: { ...window, title: 'private' } },
    { ...snapshot, window: { ...window, id: 'w-99' } },
    { ...snapshot, tree: { ...tree, subtree_truncated: true } },
    { ...snapshot, tree: { role: 'window', children: [button] } },
    ...[
      [{ ...button, ref_id: '@s567:e9' }],
      [{ ...button, ref_id: '@e9' }],
      [{ ...button, role: 'link' }],
      [{ ...button, available_actions: ['SetFocus'] }],
      [button, button],
      [button, { ...button, ref_id: '@s1234:e10' }],
      [{ ...button, name: 'Search now' }],
      [button, ...Array(1501).fill({ role: 'group' })],
    ].map((children) => ({ ...snapshot, tree: { role: 'webarea', children } })),
  ]) {
    driver.scenario(status, [window], broken, [window], click);
    await assert.rejects(clickReviewedButton(target));
    assert.deepEqual(
      driver.calls.map((c) => c.args[0]),
      ['status', 'list-windows', 'snapshot'],
    );
  }
});

test('click errors are sanitized and never retried', async (t) => {
  const driver = fake(t);
  for (const error of [
    new Error('private-window'),
    { ...click, disposition: { delivery: 'not_delivered' } },
    { ...click, steps: [{ mechanism: 'physical_synthetic', outcome: 'succeeded' }] },
  ]) {
    driver.scenario(status, [window], snapshot, [window], error);
    await assert.rejects(clickReviewedButton(target), {
      message: 'Hugo could not verify the desktop action. Check its outcome before trying again.',
    });
    assert.equal(driver.calls.filter((c) => c.args[0] === 'click').length, 1);
  }
});

test('visibility must recover on the identical window with a new ref before one click', async (t) => {
  const driver = fake(t);
  const hidden = [{ ...window, visible: false }];
  const newButton = { ...button, ref_id: '@s2222:e3' };
  const fresh = { ...snapshot, snapshot_id: 's2222', tree: { role: 'webarea', children: [newButton] } };
  driver.scenario(status, [window], snapshot, hidden, [window], fresh, [window], click);
  await clickReviewedButton(target);
  assert.deepEqual(
    driver.calls.filter((c) => c.args[0] === 'click').map((c) => c.args[1]),
    [newButton.ref_id],
  );
  driver.scenario(status, hidden, [window], snapshot, [window], click);
  await clickReviewedButton(target);
  assert.equal(driver.calls.filter((c) => c.args[0] === 'click').length, 1);
  driver.scenario(status, hidden, hidden, hidden, hidden);
  await assert.rejects(clickReviewedButton(target));
  assert.equal(
    driver.calls.some((c) => c.args[0] === 'snapshot' || c.args[0] === 'click'),
    false,
  );
  driver.scenario(status, [window], snapshot, hidden, [{ ...window, process_instance: 'new' }]);
  await assert.rejects(clickReviewedButton(target));
  assert.equal(
    driver.calls.some((c) => c.args[0] === 'click'),
    false,
  );
});
