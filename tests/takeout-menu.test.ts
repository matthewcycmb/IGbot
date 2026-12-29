import assert from 'node:assert/strict';
import test from 'node:test';
import { takeoutQuestion, takeoutMenu } from '../src/server/takeout-menu';

test('takeout questions stay read-only and send only a public menu goal to navigation', async () => {
  assert.equal(takeoutMenu('Hugo order takeout'), takeoutQuestion);
  const job = takeoutMenu('Nuba Gastown', takeoutQuestion, async (task) => {
    assert.deepEqual(task, { host: 'www.nuba.ca', goal: 'Gastown menu', desktop: false });
    return { label: 'Gastown menu', steps: 1, href: 'https://www.nuba.ca/menu?location=gastown' };
  });
  assert(job && typeof job !== 'string');
  assert.match(await job.search(), /Gastown menu.*\nhttps:\/\/www.nuba.ca.*\n.*Nothing ordered/);
  for (const detail of [
    'cancel',
    'pizza in 94103 6045550123',
    'order takeout https://fake.invalid',
    'spice@example.org',
    'get me a table',
    'Nuba',
  ]) {
    assert.equal(takeoutMenu(detail, detail === 'Nuba' ? undefined : takeoutQuestion), undefined);
  }
});
test('a different host never becomes a takeout link', async () => {
  const job = takeoutMenu('White Spot', takeoutQuestion, async () => ({
    label: 'menu',
    steps: 1,
    href: 'https://other.example/menu',
  }));
  assert(job && typeof job !== 'string');
  assert.doesNotMatch(await job.search(), /https:/);
});
