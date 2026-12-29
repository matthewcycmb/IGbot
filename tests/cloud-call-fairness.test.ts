import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callQueuePoller } from '../src/server/cloud';

test('a saturated DM queue still gives dial and receipt jobs turns on the timer lane', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const checks: number[] = [];
  const run = async () => {
    checks.push(Date.now());
    return true;
  };
  const primary = callQueuePoller(true, run, () => true);
  const sibling = callQueuePoller(false, run, () => true);
  for (let i = 0; i < 100; i++) {
    t.mock.timers.tick(100);
    await primary(true);
    assert.equal(await sibling(true), false);
  }
  assert.deepEqual(checks, [2000, 4000, 6000, 8000, 10000]);
  assert.equal(await sibling(false), true);
});

test('disabled calling adds no database checks to busy lanes and idle cleanup is preserved', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  let queries = 0;
  const poll = callQueuePoller(
    true,
    async () => {
      queries++;
      return false;
    },
    () => false,
  );
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(5000);
    assert.equal(await poll(true), false);
  }
  assert.equal(queries, 0);
  assert.equal(await poll(false), false);
  assert.equal(queries, 1);
});
