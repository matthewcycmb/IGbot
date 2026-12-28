import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { checkMetaSetup } from '../scripts/meta-setup';
import { metaFields } from '../src/server/meta-client';

const account = '17841400123456789';
const target = { id: account, username: 'hugothedog.co' };

beforeEach((t) => {
  assert.ok('mock' in t);
  const original = process.env;
  t.after(() => {
    process.env = original;
  });
  process.env = {
    NODE_ENV: 'test',
    META_DM_MODE: 'verify',
    META_APP_SECRET: 'a'.repeat(32),
    META_VERIFY_TOKEN: 'b'.repeat(48),
    META_IG_ACCOUNT_ID: account,
    META_IG_APP_ID: '123456789012345',
    META_IG_ACCESS_TOKEN: 'c'.repeat(80),
  };
  t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected network call'));
});

test('setup registers only missing fields through the official Instagram client and confirms with a fresh read', async (t) => {
  const methods: string[] = [];
  let stored = ['comments'];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://graph.instagram.com');
    assert.equal(
      new Headers(init?.headers).get('authorization'),
      'Bearer ' + process.env.META_IG_ACCESS_TOKEN,
    );
    assert.equal(url.searchParams.has('access_token'), false);
    methods.push(init?.method ?? '');
    if (url.pathname.endsWith('/me'))
      return Response.json({ user_id: account, id: '999', username: target.username });
    assert(url.pathname.endsWith('/' + account + '/subscribed_apps'));
    if (init?.method === 'POST') {
      stored = url.searchParams.get('subscribed_fields')!.split(',');
      return Response.json({ success: true });
    }
    return Response.json({ data: [{ id: process.env.META_IG_APP_ID, subscribed_fields: stored }] });
  });
  assert((await checkMetaSetup(['--subscribe'])).ok);
  assert.deepEqual(methods, ['GET', 'GET', 'POST', 'GET']);
  assert.deepEqual(stored, ['comments', ...metaFields]);
});

function mockClient(identity = target, fields: string[] = []) {
  const writes: string[][] = [];
  const client = {
    identity: async () => identity,
    subscriptions: async () => [...fields],
    subscribe: async (requested: readonly string[] = []) => {
      fields = [...requested];
      writes.push(fields);
      return true as const;
    },
  };
  return { writes, client };
}

test('Meta setup checks are offline by default and reject incomplete or mixed configuration', async () => {
  const offline = () => assert.fail('No provider access during the local check');
  assert.match((await checkMetaSetup([], offline)).message, /Instagram Login/);
  process.env.META_LOGIN = 'unified';
  assert.match((await checkMetaSetup([], offline)).message, /Unified Login/);
  process.env.META_LOGIN = 'facebook';
  assert.match((await checkMetaSetup(['--subscribe'], offline)).message, /META_LOGIN/);
  process.env.META_LOGIN = 'instagram';
  assert(!(await checkMetaSetup(['--subscribe', '--verify'], offline)).ok);
  const secret = process.env.META_IG_ACCESS_TOKEN!;
  assert(!(await checkMetaSetup([secret], offline)).message.includes(secret));
  process.env.META_VERIFY_TOKEN = secret;
  assert(!(await checkMetaSetup(['--subscribe'], offline)).ok);
  delete process.env.META_APP_SECRET;
  assert.match((await checkMetaSetup([], offline)).message, /META_APP_SECRET/);
});

test('Unified Login verifies Hugo’s assigned account before inspecting the app subscription', async (t) => {
  process.env.META_LOGIN = 'unified';
  const paths: string[] = [];
  let assigned = [{ id: account, username: target.username }];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://graph.facebook.com');
    assert.equal(
      new Headers(init?.headers).get('authorization'),
      'Bearer ' + process.env.META_IG_ACCESS_TOKEN,
    );
    assert(!url.searchParams.has('access_token'));
    assert.equal(init?.method, 'GET');
    paths.push(url.pathname);
    if (url.pathname.endsWith('/me/assigned_instagram_accounts')) return Response.json({ data: assigned });
    assert(url.pathname.endsWith('/' + account + '/subscribed_apps'));
    return Response.json({ data: [{ id: process.env.META_IG_APP_ID, subscribed_fields: metaFields }] });
  });
  const verified = await checkMetaSetup(['--verify']);
  assert(verified.ok);
  assert.match(verified.message, /Unified Login/);
  assert.equal(paths.length, 2);
  assigned = [{ id: account, username: 'anothertestaccount' }];
  assert(!(await checkMetaSetup(['--subscribe'])).ok);
  assert.equal(paths.length, 3);
  assert(paths.at(-1)?.endsWith('/me/assigned_instagram_accounts'));
});

test('subscription changes require an exact match on both Hugo identifiers', async () => {
  for (const identity of [
    { ...target, id: '999' },
    { ...target, username: 'someone_else' },
  ]) {
    const { client, writes } = mockClient(identity);
    assert(!(await checkMetaSetup(['--subscribe'], () => client)).ok);
    assert.deepEqual(writes, []);
  }
});

test('Meta subscription checks never write and opt-in registration preserves existing fields', async () => {
  const { client, writes } = mockClient(target, ['comments', metaFields[0]]);
  assert(!(await checkMetaSetup(['--verify'], () => client)).ok);
  assert.deepEqual(writes, []);
  assert((await checkMetaSetup(['--subscribe'], () => client)).ok);
  assert((await checkMetaSetup(['--subscribe'], () => client)).ok);
  assert.deepEqual(writes, [['comments', ...metaFields]]);
  assert.equal(process.env.META_DM_MODE, 'verify');
});

test('subscription readback is mandatory and provider messages cannot leak through setup errors', async () => {
  const { client, writes } = mockClient();
  client.subscriptions = async () => [];
  assert(!(await checkMetaSetup(['--subscribe'], () => client)).ok);
  assert.equal(writes.length, 1);
  client.subscriptions = async () => {
    throw new Error(process.env.META_IG_ACCESS_TOKEN);
  };
  const result = await checkMetaSetup(['--subscribe'], () => client);
  assert.equal(result.ok, false);
  assert(!result.message.includes(process.env.META_IG_ACCESS_TOKEN!));
  assert.equal(writes.length, 1);
});
