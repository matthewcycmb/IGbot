import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectWhileChoosing, previewBranch, takePreview } from '../src/server/waitlist-preview';
import { joinRequest } from '../src/server/waitlist';

const url = 'https://gosnappy.io/lineup/?force=true&storeId=5065';
const question = 'Which Big Way location?';
test('a waitlist URL can only start a signup for the branch the requester named', () => {
  const join = (place: string) =>
    joinRequest('join the waitlist ' + place + ' ' + url, undefined, new URL(url));
  assert.equal(join('')?.spec.url, url);
  assert.equal(join('at Big Way Coquitlam Centre')?.spec.url, url);
  assert.equal(join('at Big Way UBC'), undefined);
  assert.equal(join('at Big Way 4300 Kingsway'), undefined);
});

function enable(t: import('node:test').TestContext) {
  const previous = process.env;
  process.env = { ...previous, HUGO_WEB_ENABLED: '1', HUGO_BIG_WAY_STORES: '5065' };
  delete process.env.HUGO_CLOUD;
  t.after(() => {
    process.env = previous;
  });
}

test('a read-only form preview starts without holding up a DM and is consumed once by the matching question', async (t) => {
  enable(t);
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  const task = inspectWhileChoosing('one', 'prompt', url, async (target, street) => {
    assert.equal(target, url);
    assert.equal(street, '2929 Barnet Hwy');
    reads++;
    await wait;
    return { fingerprint: 'exact' };
  });
  assert.equal(takePreview('two', 'prompt', url), undefined);
  assert.equal(takePreview('one', 'other', url), undefined);
  const cached = takePreview('one', 'prompt', url);
  assert.ok(cached);
  assert.equal(takePreview('one', 'prompt', url), undefined);
  release();
  await task;
  assert.deepEqual(await cached, { fingerprint: 'exact' });
  assert.equal(reads, 1);
});
test('previews never carry across a branch change, timeout, disabled branch or failed inspection', async (t) => {
  enable(t);
  const inspect = async () => ({ fingerprint: 'public' });
  await inspectWhileChoosing('chat', 'p', url, inspect);
  assert.equal(takePreview('chat', 'p', url + '1'), undefined);
  await inspectWhileChoosing('chat', 'p', url, async () => {
    throw Error('unavailable');
  });
  assert.equal(takePreview('chat', 'p', url), undefined);
  await inspectWhileChoosing('chat', 'p', url, inspect);
  const now = Date.now();
  const mock = t.mock.method(Date, 'now', () => now + 46000);
  assert.equal(takePreview('chat', 'p', url), undefined);
  mock.mock.restore();
  await inspectWhileChoosing('chat', 'p', url, inspect);
  process.env.HUGO_BIG_WAY_STORES = '';
  assert.equal(takePreview('chat', 'p', url), undefined);
});
test('only an explicit private join request can warm a single configured Vercel form', (t) => {
  enable(t);
  assert.equal(previewBranch('join Big Way waitlist', question, false), undefined);
  process.env.HUGO_CLOUD = '1';
  process.env.VERCEL = '1';
  process.env.HUGO_SNAPPY_BROWSER = 'serverless';
  delete process.env.IGBOT_TABLE_BROWSER;
  t.mock.property(process, 'platform', 'linux');
  t.mock.property(process, 'arch', 'x64');
  assert.equal(previewBranch('join Big Way waitlist', question, false), url);
  assert.equal(previewBranch('book Big Way', question, false), url);
  for (const s of [
    'show me the Big Way waitlist',
    'join Big Way waitlist if open',
    'join big way waitlist tomorrow',
    'book big way for 2 or 5',
    'get the link',
  ]) {
    assert.equal(previewBranch(s, question, false), undefined);
  }
  assert.equal(previewBranch('book Big Way', question, true), undefined);
  assert.equal(previewBranch('book Big Way', 'Want to join?', false), undefined);
  process.env.HUGO_BIG_WAY_STORES = '5065,9043';
  assert.equal(previewBranch('book Big Way', question, false), undefined);
});
