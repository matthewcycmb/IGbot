import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { superviseBot } from '../scripts/bot-supervisor.mjs';

class Child extends EventEmitter {
  exitCode: number | null = null;
  signalCode: string | null = null;
  killed: string[] = [];
  constructor(
    readonly name: string,
    readonly pid: number,
  ) {
    super();
  }
  kill(signal: string) {
    this.killed.push(signal);
  }
  exit() {
    this.exitCode = 1;
    this.emit('exit', 1);
    this.emit('close', 1);
  }
}

function fixture() {
  const children: Child[] = [];
  const warnings: string[] = [];
  const waits: number[] = [];
  const controller = new AbortController();
  const options = {
    signal: controller.signal,
    start(name: string) {
      const child = new Child(name, children.length + 1);
      children.push(child);
      return child;
    },
    listener: () => children.findLast((child) => child.name === 'web' && child.exitCode === null)?.pid,
    warn: (s: string) => warnings.push(s),
    wait: async (ms: number) => {
      waits.push(ms);
    },
    now: () => 0,
  };
  return { options, children, warnings, waits, controller };
}

for (const first of [0, 1]) {
  test(
    'Losing the ' + (first ? 'worker' : 'dashboard') + ' waits for its companion before restarting',
    async () => {
      const { options, children, waits, controller } = fixture();
      const result = superviseBot(options);
      assert.deepEqual(
        children.map((c) => c.name),
        ['web', 'worker'],
      );
      children[first].exit();
      await tick();
      const other = children[1 - first];
      assert.deepEqual(other.killed, ['SIGTERM']);
      assert.equal(children.length, 2);
      assert.deepEqual(waits, []);
      other.exit();
      await tick();
      assert.deepEqual(waits, [1000]);
      assert.deepEqual(
        children.map((c) => c.name),
        ['web', 'worker', 'web', 'worker'],
      );
      controller.abort();
      await tick();
      for (const child of children.slice(2)) {
        assert.deepEqual(child.killed, ['SIGTERM']);
        child.exit();
      }
      assert.equal(await result, 0);
      assert.deepEqual(waits, [1000]);
    },
  );
}

test('Existing listener prevents a second launcher and a lost bind race never starts a worker', async () => {
  const { options, children } = fixture();
  assert.equal(await superviseBot({ ...options, listener: () => 99 }), 1);
  assert.equal(children.length, 0);
  const race = superviseBot({ ...options, listener: () => (children.length ? 99 : undefined) });
  await tick();
  assert.deepEqual(
    children.map((c) => c.name),
    ['web'],
  );
  assert.deepEqual(children[0].killed, ['SIGTERM']);
  children[0].exit();
  assert.equal(await race, 1);
  assert.equal(children.length, 1);
});

test('Stop before dashboard readiness or during backoff prevents a new child', async () => {
  for (const when of [250, 1000]) {
    const { options, children, controller } = fixture();
    const result = superviseBot({
      ...options,
      listener: () => undefined,
      wait: async (ms: number) => {
        if (ms === when) controller.abort();
      },
    });
    await tick();
    assert.equal(children.length, 1);
    assert.deepEqual(children[0].killed, ['SIGTERM']);
    children[0].exit();
    assert.equal(await result, 0);
    assert.equal(children.length, 1);
  }
});

test('Repeated spawn failures stop after five delayed retries without logging child errors', async () => {
  const { options, waits, warnings, children } = fixture();
  const result = superviseBot({
    ...options,
    listener: () => undefined,
    start(name: string) {
      const child = options.start(name);
      queueMicrotask(() => {
        child.emit('error', new Error('private child data'));
        child.emit('close', -1);
      });
      return child;
    },
  });
  assert.equal(await result, 1);
  assert.deepEqual(
    waits.filter((ms) => ms > 250),
    [1000, 2000, 4000, 8000, 16000],
  );
  assert.equal(children.length, 6);
  assert(children.every((c) => c.name === 'web'));
  assert.doesNotMatch(warnings.join(' '), /private child data/);
});

test('Synchronous worker spawn failure still drains the web process', async () => {
  const { options, children, controller } = fixture();
  const result = superviseBot({
    ...options,
    start(name: string) {
      if (name === 'worker') throw Error('spawn failure');
      return options.start(name);
    },
  });
  assert.deepEqual(children[0].killed, ['SIGTERM']);
  controller.abort();
  children[0].exit();
  assert.equal(await result, 0);
});

test('A stable period resets backoff', async () => {
  const { options, waits, children, controller } = fixture();
  let now = 0;
  const result = superviseBot({ ...options, now: () => now });
  for (const delay of [0, 0, 61000]) {
    now += delay;
    for (const child of children.slice(-2)) child.exit();
    await tick();
  }
  assert.deepEqual(waits, [1000, 2000, 1000]);
  controller.abort();
  for (const child of children.slice(-2)) child.exit();
  assert.equal(await result, 0);
});
