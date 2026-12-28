import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProviderError, Unipile, type RemoteMessage } from '../src/provider';
import { executePin, pinRequest } from '../src/server/bot-pins';

const now = Date.now();
const thread = {
  id: 'dinner-club',
  bot_approved: true,
  selected: true,
  is_group: true,
  muted: false,
  stopped: false,
  started_at: new Date(now - 5000),
};
const original: RemoteMessage = {
  chatId: thread.id,
  self: false,
  senderId: 'friend',
  id: 'to-pin',
  text: 'meet at gate 3',
  at: new Date(now - 1000).toISOString(),
};
const request: RemoteMessage = {
  ...original,
  id: 'request',
  text: '@igbot can u pin this pls?',
  replyTo: original.id,
  at: new Date(now).toISOString(),
  senderId: 'requester',
};
const recent = [original, request];
const action = pinRequest('can u pin this pls?', request, recent)!.pin!;

test('only an explicit request pointing at one recent message creates a pin action', () => {
  for (const text of ['pin this', 'Pin it!', '/pin', 'could you pin that message for us?', 'pin this pls']) {
    const command = { ...request, text };
    const result = pinRequest(text, command, [original, command])!;
    assert.equal(result.pin?.messageId, original.id);
    assert.equal(result.pin?.pinned, true);
    assert.doesNotMatch(result.text, /pinned/);
    assert(!JSON.stringify(result).includes(original.text));
  }
  for (const text of [
    'what’s my PIN?',
    'don’t pin this',
    'pin someone-else',
    'idk if we should pin this',
    'can u pin it and buy tickets',
  ]) {
    assert.equal(pinRequest(text, { ...request, text }, recent), undefined);
  }
  assert.equal(pinRequest('pin this', { ...request, senderId: 'owner' }, recent), undefined);
  const hint = pinRequest('pin this', { ...request, replyTo: undefined }, recent)!;
  assert.match(hint.text, /reply/);
  assert(!hint.pin);
  assert(!pinRequest('pin this', request, [request])!.pin);
  assert(
    !pinRequest('pin this', request, [{ ...original, at: new Date(now - 86400000).toISOString() }])!.pin,
  );
  assert(!pinRequest('pin this', request, [original, ...Array(20).fill(request)])!.pin);
});

test('pin and unpin use the quoted message and only report success after the provider confirms', async () => {
  const calls: unknown[][] = [];
  const api = {
    pinMessage: async (...args: unknown[]) => {
      calls.push(args);
    },
  };
  const response = await executePin(api, 'account', thread, action, recent);
  assert.match(response, /^pinned/);
  const unpin = { ...request, text: '/unpin' };
  const remove = pinRequest(unpin.text, unpin, [original, unpin])!.pin!;
  assert.match(await executePin(api, 'account', thread, remove, [original, unpin]), /^unpinned/);
  assert.deepEqual(calls, [
    ['account', thread.id, original.id, true],
    ['account', thread.id, original.id, false],
  ]);
});

test('no writes for a different group, edit, deletion, opt-out or stale message', async () => {
  let writes = 0;
  const api = {
    pinMessage: async () => {
      writes++;
    },
  };
  for (const change of [
    { id: 'other-group' },
    { bot_approved: false },
    { muted: true },
    { stopped: true },
    { selected: false },
    { is_group: false },
    { started_at: new Date(now) },
  ]) {
    await executePin(api, 'account', { ...thread, ...change }, action, recent);
  }
  for (const messages of [
    [original],
    [request],
    [{ ...original, text: 'edited' }, request],
    [{ ...original, chatId: 'other' }, request],
    [original, { ...request, self: true }],
    [original, { ...request, replyTo: 'other' }],
    [original, { ...request, text: 'cancel' }],
  ])
    await executePin(api, 'account', thread, action, messages);
  assert.equal(writes, 0);
});

test('Instagram uses the native message endpoint for both changes and never retries an uncertain write', async (t) => {
  const calls: unknown[] = [];
  const api = new Unipile('test-key');
  const responses = [
    Response.json({ object: 'MessagePinUpdated' }),
    Response.json({ object: 'MessagePinUpdated' }),
    Response.json({ object: 'Unexpected' }),
    new Response('secret failure details', { status: 403 }),
  ];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push([url, init.method, JSON.parse(String(init.body))]);
    return responses.shift();
  });
  for (const pinned of [true, false]) await api.pinMessage('account', 'group/1', 'a?b', pinned);
  assert.deepEqual(
    calls,
    [true, false].map((pin_status) => [
      'https://api.unipile.com/v2/account/chats/group%2F1/messages/a%3Fb/pin',
      'POST',
      { pin_status },
    ]),
  );
  await assert.rejects(api.pinMessage('account', 'group', '..', true), ProviderError);
  assert.match(await executePin(api, 'account', thread, action, recent), /couldn’t confirm/);
  assert.match(await executePin(api, 'account', thread, action, recent), /instagram won’t let me/);
  assert.equal(calls.length, 4);
});
