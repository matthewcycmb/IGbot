import { strict as assert } from 'node:assert';
import { createHmac } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import type {
  GetAccountResponse,
  GetChatResponse,
  GetMessageReactionsListResponse,
  GetMessagesListResponse,
  SendMessageResponse,
  StartAuthIntentResponse,
} from '@unipile/sdk';
import {
  parseEvent,
  parseChatUpdate,
  parseReadHint,
  ProviderError,
  Unipile,
  verifyWebhook,
} from '../src/provider';

const stamp = '2026-12-23T18:00:00.000Z';
const account = {
  object: 'Account',
  id: 'acc_123',
  user_id: '100',
  name: 'Matt',
  application_id: 'app_1',
  provider: 'instagram',
  created_at: stamp,
  status: 'running',
  is_locked: false,
  metadata: {},
} satisfies GetAccountResponse;
const chat = {
  object: 'Chat',
  id: '301',
  user_id: '301',
  name: 'Alex',
  type: '1to1',
  provider: 'instagram',
  is_readonly: false,
  restrictions: [],
  is_group: false,
  is_1to1: true,
} satisfies Partial<GetChatResponse>;
const dm = {
  object: 'Message',
  id: 'mid_31',
  text: 'Yes',
  sender_id: '301',
  chat_id: chat.id,
  provider: 'instagram',
  timestamp: stamp,
  is_sender: false,
  is_hidden: false,
  is_event: false,
  is_deleted: false,
  quoted: { object: 'QuotedMessage', id: 'mid_30', text: 'Private', attachments: [] },
} satisfies Partial<GetMessagesListResponse['data'][number]>;
const reaction = {
  object: 'Reaction',
  value: '❤️',
  is_sender: false,
  sender: {
    object: 'User',
    id: 'profile-id',
    type: 'individual',
    display_name: 'Alex',
    specifics: { messaging_identifier: dm.sender_id },
  },
} satisfies GetMessageReactionsListResponse['data'][number];
const selfReaction = {
  ...reaction,
  value: '❤',
  is_sender: true,
  sender: { ...reaction.sender, id: account.user_id, specifics: undefined },
};

function event(type: string, payload: object, overrides: object = {}) {
  return JSON.stringify({
    id: 'evt_123',
    type,
    payload,
    created_at: stamp,
    application_id: account.application_id,
    account_id: account.id,
    account_provider: account.provider,
    ...overrides,
  });
}

test('a read receipt can wake a watch without retaining the reader or creating a message', () => {
  const payload = { chat_id: chat.id, message_id: dm.id, user_id: 'private-reader', timestamp: stamp };
  const raw = event('message.receipt.read', payload);
  assert.deepEqual(parseReadHint(raw), {
    accountId: account.id,
    chatId: chat.id,
    messageId: dm.id,
    at: stamp,
  });
  assert.equal(parseEvent(raw), null);
  for (const invalid of [
    event('message.receipt.delivery', payload),
    event('message.receipt.read', { ...payload, timestamp: 'later' }),
    event('message.receipt.read', { ...payload, message_id: undefined }),
    event('message.receipt.read', payload, { account_provider: 'linkedin' }),
    'bad',
  ])
    assert.equal(parseReadHint(invalid), undefined);
});

test('chat updates expose only a timestamp and routing fields, never a preview or a message', () => {
  const payload = { ...chat, last_message_timestamp: stamp, last_message: dm };
  const raw = event('chat.update', payload);
  assert.deepEqual(parseChatUpdate(raw), {
    accountId: account.id,
    id: chat.id,
    group: false,
    lastMessageAt: stamp,
  });
  assert.equal(parseEvent(raw), null);
  for (const sample of [
    event('message.new', payload),
    event('chat.update', chat),
    event('chat.update', { ...payload, is_readonly: true }),
    event('chat.update', payload, { account_provider: 'linkedin' }),
    'invalid',
  ])
    assert.equal(parseChatUpdate(sample), undefined);
});

test('v2 HMAC verifies the exact UTF-8 request and rejects tampering, replays and malformed headers', () => {
  const body = event('message.new', { ...dm, text: 'Ça marche 👌' });
  const now = Date.parse(stamp);
  const timestamp = now / 1000;
  const mac = createHmac('sha256', 'secret')
    .update(timestamp + '.' + body)
    .digest('hex');
  const signature = 't=' + timestamp + ',v0=' + mac;
  assert(verifyWebhook(body, signature, 'secret', now));
  assert(!verifyWebhook(body + ' ', signature, 'secret', now));
  assert(!verifyWebhook(body, signature, 'other', now));
  assert(!verifyWebhook(body, signature, 'secret', now + 301000));
  assert(!verifyWebhook(body, signature, 'secret', now - 301000));
  for (const bad of ['', 'v1=123', signature.slice(0, -1), signature + ',v0=' + mac]) {
    assert(!verifyWebhook(body, bad, 'secret', now));
  }
});

test('webhooks normalize author, quoted ID, updates and deletions without leaking unrelated data', () => {
  const base = { accountId: account.id, eventId: 'evt_123' };
  const message = {
    id: dm.id,
    chatId: chat.id,
    senderId: dm.sender_id,
    self: false,
    text: dm.text,
    at: stamp,
    replyTo: dm.quoted.id,
  };
  assert.deepEqual(parseEvent(event('message.new', dm)), { ...base, kind: 'new', message });
  assert.deepEqual(parseEvent(event('message.update', { ...dm, is_sender: true, sender_id: '100' })), {
    ...base,
    kind: 'update',
    message: { ...message, self: true, senderId: '100' },
  });
  const removed = {
    ...base,
    kind: 'delete',
    message: { id: dm.id, chatId: chat.id, senderId: '', self: false, text: '', at: stamp },
  };
  assert.deepEqual(parseEvent(event('message.delete', { id: dm.id, chat_id: chat.id })), removed);
  assert.deepEqual(parseEvent(event('message.update', { ...dm, is_deleted: true })), removed);
});

test('uppercase provider names, ISO offsets and empty optional metadata preserve original message time', () => {
  const parsed = parseEvent(
    event(
      'message.new',
      {
        ...dm,
        timestamp: '2026-12-23T10:00:00-08:00',
        quoted: null,
        forwarded: null,
        view_mode: null,
      },
      { created_at: '2026-12-23T18:00:04Z', account_provider: 'INSTAGRAM' },
    ),
  );
  assert(parsed?.kind === 'new');
  assert.equal(parsed.message.at, stamp);
  assert.equal(parsed.message.replyTo, undefined);
});

test('unsupported or incomplete messages and other providers are ignored', () => {
  assert.equal(parseEvent('not JSON'), null);
  assert.equal(parseEvent(event('message.reaction.new', dm)), null);
  assert.equal(parseEvent(event('message.new', dm, { account_provider: 'telegram' })), null);
  for (const change of [
    { text: '' },
    { is_hidden: true },
    { sender_id: null },
    { timestamp: 'Friday' },
    { is_event: true },
    { is_disappearing: true },
    { view_mode: 'once' },
    { forwarded: {} },
    { provider: 'telegram' },
    { is_sender: undefined },
  ]) {
    assert.equal(parseEvent(event('message.new', { ...dm, ...change })), null);
  }
});

test('account binding needs matching account IDs and propagates the authenticated state', () => {
  const base = { accountId: account.id, eventId: 'evt_123' };
  for (const type of ['account.add', 'account.reconnect']) {
    const payload = { account, state: 'nonce' };
    assert.deepEqual(parseEvent(event(type, payload)), { ...base, kind: 'connected', state: 'nonce' });
    assert.equal(parseEvent(event(type, payload, { account_id: 'acc_wrong' })), null);
  }
  assert.deepEqual(parseEvent(event('account.remove', { account: { id: account.id } })), {
    ...base,
    kind: 'removed',
  });
});

test('account signals distinguish temporary interruptions from required authentication', async (t) => {
  const base = { accountId: account.id, eventId: 'evt_123' };
  for (const [signal, kind] of [
    ['status.running', 'connected'],
    ['unlocked', 'connected'],
    ['status.errored', 'interrupted'],
    ['status.degraded', 'interrupted'],
    ['locked', 'interrupted'],
    ['status.disconnected', 'disconnected'],
    ['status.partial', 'disconnected'],
  ]) {
    assert.deepEqual(parseEvent(event('account.' + signal, { timestamp: stamp })), {
      ...base,
      kind,
      ...(signal === 'locked' && { restriction: true }),
    });
  }
  for (const [change, kind] of [
    [{ status: 'running' }, 'connected'],
    [{ is_locked: true }, 'interrupted'],
    [{ status: 'errored' }, 'interrupted'],
    [{ status: 'degraded' }, 'interrupted'],
    [{ status: 'partial' }, 'disconnected'],
    [{ status: 'disconnected', is_locked: true }, 'disconnected'],
    [{ status: 'unknown' }, 'disconnected'],
  ] as const) {
    const raw = { ...account, ...change };
    assert.deepEqual(parseEvent(event('account.reconnect', { account: raw })), {
      ...base,
      kind,
      ...(raw.is_locked && { restriction: true }),
    });
    const { api } = mockApi(t, raw);
    const current = await api.account(account.id);
    assert.equal(current.active, kind === 'connected');
    assert.equal(!!current.restriction, raw.is_locked);
    assert.equal(!!current.requiresAuth, kind === 'disconnected');
  }
});

test('reaction updates bind the exact target, actor, event ID and envelope time without profile metadata', () => {
  const payload = { chat_id: chat.id, message_id: dm.id, reaction };
  const expected = {
    id: 'evt_123',
    chatId: chat.id,
    replyTo: dm.id,
    senderId: dm.sender_id,
    self: false,
    text: '❤',
    at: stamp,
  };
  assert.deepEqual(parseEvent(event('message.reaction.new', payload)), {
    accountId: account.id,
    eventId: expected.id,
    kind: 'reaction',
    removed: false,
    message: expected,
  });
  assert.deepEqual(parseEvent(event('message.reaction.delete', { ...payload, reaction: selfReaction })), {
    accountId: account.id,
    eventId: expected.id,
    kind: 'reaction',
    removed: true,
    message: { ...expected, senderId: account.user_id, self: true, text: '❤' },
  });
  for (const change of [
    { message_id: undefined },
    { chat_id: '' },
    { reaction: '❤️' },
    { reaction: { ...reaction, value: '\uFE0F' } },
    { reaction: { ...reaction, value: '❤️\uFE0F' } },
    { reaction: { ...reaction, value: ' ❤️' } },
    { reaction: { ...reaction, is_sender: undefined } },
    { reaction: { ...reaction, sender: undefined } },
  ]) {
    assert.equal(parseEvent(event('message.reaction.new', { ...payload, ...change })), null);
  }
});

function mockApi(t: TestContext, ...responses: unknown[]) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get('X-API-KEY'), 'key');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    calls.push({ url, method: init.method!, body: init.body && JSON.parse(String(init.body)) });
    const reply = responses.shift();
    return reply instanceof Response ? reply : Response.json(reply);
  });
  return { api: new Unipile('key'), calls };
}

test('only a matching message sender links an Instagram profile to its messaging ID', async (t) => {
  const { api } = mockApi(t, {
    data: [
      { ...dm, sender: reaction.sender },
      { ...dm, id: 'wrong', sender: { ...reaction.sender, specifics: { messaging_identifier: 'other' } } },
      { ...dm, id: 'missing', sender: { id: 'profile-id' } },
    ],
  });
  const messages = await api.messages(account.id, chat.id);
  assert.deepEqual(
    messages.map((m) => m.profileId),
    ['profile-id', undefined, undefined],
  );
  assert(messages.every((m) => m.senderId === dm.sender_id && !('sender' in m)));
});

test('message lookup exposes the provider backoff without retrying or leaking the response', async (t) => {
  const res = new Response('Private', { status: 429, headers: { 'retry-after': '312' } });
  const { api, calls } = mockApi(t, res);
  await assert.rejects(
    api.messages(account.id, chat.id),
    (e) =>
      e instanceof ProviderError &&
      e.status === 429 &&
      e.retryAfter === 312 &&
      !e.message.includes('Private'),
  );
  assert.equal(calls.length, 1);
});

test('reaction snapshots use the target endpoint, normalize actors and paginate by cursor or offset', async (t) => {
  const cursor = 'opaque&next=1';
  const { api, calls } = mockApi(
    t,
    { data: [reaction], next_cursor: cursor },
    { data: [selfReaction] },
    { data: [reaction], total_count: 2 },
    { data: [selfReaction], total_count: 2 },
  );
  const expected = [
    { self: false, senderId: dm.sender_id, value: '❤' },
    { self: true, senderId: account.user_id, value: '❤' },
  ];
  const list = () => api.reactions(account.id, chat.id, 'mid/a?x');
  assert.deepEqual(await list(), expected);
  assert.deepEqual(await list(), expected);
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.equal(call.method, 'GET');
    assert.equal(new URL(call.url).pathname, '/v2/acc_123/chats/301/messages/mid%2Fa%3Fx/reactions');
  }
  assert.equal(new URL(calls[1].url).searchParams.get('cursor'), cursor);
  assert.equal(new URL(calls[3].url).searchParams.get('offset'), '1');
});

test('reaction snapshots reject partial, ambiguous and non-progressing results', async (t) => {
  const { api, calls } = mockApi(
    t,
    { data: [reaction, { value: '❤' }] },
    { data: [reaction, { ...reaction, value: '✅' }] },
    { data: [reaction], next_cursor: 'same' },
    { data: [reaction], next_cursor: 'same' },
    { data: [], total_count: 1 },
  );
  for (let i = 0; i < 4; i++) await assert.rejects(api.reactions(account.id, chat.id, dm.id), ProviderError);
  assert.equal(calls.length, 5);
});

test('group bot uses only the hosted password form with its username prefilled', async (t) => {
  const ok = { link: 'https://auth.unipile.com/session' };
  const { api, calls } = mockApi(t, ok, ok);
  const callback = 'http://127.0.0.1:3375/api/callback';
  for (const reconnect of [undefined, account.id]) {
    const link = await api.authLink(callback, 'state', reconnect, {
      method: 'credentials',
      loginHint: 'crew.bot',
    });
    assert.equal(link, ok.link);
    const request = calls.at(-1)!;
    assert.equal(request.url, 'https://api.unipile.com/v2/auth/link');
    assert.deepEqual(request.body, {
      ...(reconnect ? { account_id: reconnect } : { providers: 'instagram' }),
      redirect_uri: callback,
      state: 'state',
      expires_on: (request.body as { expires_on: string }).expires_on,
      config: { instagram: { allow_methods: ['credentials'] }, global: { login_hint: 'crew.bot' } },
    });
  }
});

test('hosted login limits new sessions to Instagram and reconnects the same account', async (t) => {
  const ok = { object: 'HostedAuthLink', link: 'https://auth.unipile.com/session' };
  const { api, calls } = mockApi(
    t,
    ok,
    ok,
    { link: 'https://auth.unipile.com.example.org/' },
    account,
    { ...account, is_locked: true },
    { ...account, id: 'acc_999' },
    { success: true },
  );
  const callback = 'https://local.example.com/auth';
  assert.equal(await api.authLink(callback, 'state'), ok.link);
  await api.authLink(callback, 'state', account.id);
  for (const [i, request] of calls.entries()) {
    const input = request.body as { expires_on: string };
    assert.equal(request.url, 'https://api.unipile.com/v2/auth/link');
    assert.equal(request.method, 'POST');
    assert(Date.parse(input.expires_on) > Date.now());
    assert.deepEqual(input, {
      ...(i ? { account_id: account.id } : { providers: 'instagram' }),
      state: 'state',
      redirect_uri: callback,
      expires_on: input.expires_on,
      config: { instagram: { allow_methods: ['unilogin'] } },
    });
  }
  await assert.rejects(api.authLink(callback, 'state'), ProviderError);
  assert.deepEqual(await api.account(account.id), {
    id: account.id,
    userId: '100',
    name: 'Matt',
    active: true,
  });
  assert.equal((await api.account(account.id)).active, false);
  await assert.rejects(api.account(account.id), ProviderError);
  await api.remove(account.id);
  assert.equal(calls.at(-1)?.method, 'DELETE');
  assert.equal(calls.at(-1)?.url, 'https://api.unipile.com/v2/accounts/acc_123');
});

function pairing() {
  return {
    object: 'AuthenticationCheckpoint',
    intent_id: 'acc_private',
    checkpoint: {
      type: 'UNILOGIN',
      extension_code: 'ABCD-EFGH-2345',
      extension_code_expires_at: new Date(Date.now() + 120000).toISOString(),
      expires_at: new Date(Date.now() + 600000).toISOString(),
      extension_store_urls: { chrome: 'https://store.example/private' },
      extension_download_urls: {},
    },
  } satisfies StartAuthIntentResponse;
}

test('Instagram pairing sends only UniLogin fields and exposes the code until the earlier deadline', async (t) => {
  const pair = pairing();
  const expiresAt = new Date(Date.now() + 60000).toISOString();
  const { api, calls } = mockApi(
    t,
    { ...pair, name: 'Private', user_id: '100' },
    { ...pair, checkpoint: { ...pair.checkpoint, expires_at: expiresAt } },
  );
  const code = pair.checkpoint.extension_code;
  assert.deepEqual(await api.pairExtension('state'), {
    code,
    expiresAt: pair.checkpoint.extension_code_expires_at,
  });
  assert.deepEqual(await api.pairExtension('reconnect', account.id), { code, expiresAt });
  assert.deepEqual(calls, [
    {
      url: 'https://api.unipile.com/v2/auth/intent',
      method: 'POST',
      body: { provider: 'instagram', unilogin: true, state: 'state' },
    },
    {
      url: 'https://api.unipile.com/v2/auth/intent',
      method: 'POST',
      body: { provider: 'instagram', unilogin: true, state: 'reconnect', account_id: account.id },
    },
  ]);
});

test('pairing rejects invalid or expired checkpoints and keeps provider details private', async (t) => {
  const pair = pairing();
  const expired = new Date(Date.now() - 10000).toISOString();
  const invalid = [
    account,
    { ...pair, object: 'Account' },
    { ...pair, intent_id: undefined },
    { ...pair, checkpoint: null },
    ...[
      { type: 'PASSKEY' },
      { type: 'PROCESS_STOPPED' },
      { extension_code: 'ABCD-EFGH-01IL' },
      { extension_code: 'abcd-efgh-2345' },
      { extension_code: 'ABCDEFGH2345' },
      { extension_code: 'ABCD-EFGH-2345/private' },
      { extension_code_expires_at: expired },
      { extension_code_expires_at: undefined },
      { expires_at: expired },
      { expires_at: 'not a date' },
      { expires_at: '2099-01-01T00:00:00' },
    ].map((change) => ({ ...pair, checkpoint: { ...pair.checkpoint, ...change } })),
    Response.json(pair, { status: 403 }),
  ];
  const { api, calls } = mockApi(t, ...invalid);
  await assert.rejects(api.pairExtension(''), ProviderError);
  await assert.rejects(api.pairExtension('state', ''), ProviderError);
  assert.equal(calls.length, 0);
  for (const _ of invalid) {
    await assert.rejects(
      api.pairExtension('state'),
      (e) =>
        e instanceof ProviderError &&
        !e.message.includes('private') &&
        !e.message.includes(pair.checkpoint.extension_code),
    );
  }
  assert.equal(calls.length, invalid.length);
});

test("only eligible chats and this thread's messages are returned, oldest first", async (t) => {
  const cursor = 'next & page';
  const restricted = { ...chat, restrictions: ['send_message'] };
  const { api, calls } = mockApi(
    t,
    {
      data: [
        chat,
        { ...chat, type: 'group', id: '5' },
        restricted,
        { ...chat, is_readonly: true },
        { ...chat, type: 'channel' },
        { ...chat, disappearing_messages_timer: 'seen' },
      ],
      next_cursor: cursor,
    },
    { ...chat, user_id: 'different-profile-id', user: { specifics: { messaging_identifier: '301' } } },
    restricted,
    {
      data: [
        dm,
        { ...dm, id: 'prev', timestamp: '2026-12-23T17:59:00Z' },
        { ...dm, chat_id: 'wrong' },
        { ...dm, is_deleted: true },
      ],
    },
  );
  const direct = { id: chat.id, peerId: '301', name: chat.name, group: false };
  assert.deepEqual(await api.chats(account.id, cursor), {
    items: [direct, { id: '5', group: true, name: chat.name }],
    cursor,
  });
  assert.equal(new URL(calls[0].url).searchParams.get('cursor'), cursor);
  assert.deepEqual(await api.chat(account.id, chat.id), direct);
  await assert.rejects(api.chat(account.id, chat.id), ProviderError);
  const messages = await api.messages(account.id, chat.id);
  assert.deepEqual(
    messages.map((m) => m.id),
    ['prev', dm.id],
  );
  assert.equal(calls.at(-1)?.url, 'https://api.unipile.com/v2/acc_123/chats/301/messages?limit=20');
});

test('webhook-only alias candidates preserve strict delivery IDs and omit preview text', async (t) => {
  const group = {
    ...chat,
    id: 'group',
    type: 'group',
    last_message: { object: 'MessagePreview', id: dm.id, text: 'private preview' },
  };
  const { api } = mockApi(
    t,
    group,
    group,
    { data: [group, { ...chat, last_message: { text: 'private' } }] },
    { ...group, is_readonly: true },
  );
  await assert.rejects(api.chat(account.id, 'alias'), ProviderError);
  const candidate = { id: 'group', name: chat.name, group: true, lastMessageId: dm.id };
  assert.deepEqual(await api.chat(account.id, 'alias', 'webhook'), candidate);
  assert.deepEqual((await api.chats(account.id)).items, [
    candidate,
    { id: chat.id, name: chat.name, group: false, peerId: chat.user_id },
  ]);
  await assert.rejects(api.chat(account.id, 'alias', 'webhook'), ProviderError);
});

test('a timestamp-only Instagram chat list retains a normalized routing hint', async (t) => {
  const { api } = mockApi(t, { data: [{ ...chat, last_message_timestamp: '2026-12-23T11:00:00-07:00' }] });
  const { items } = await api.chats(account.id);
  assert.equal(items[0].lastMessageAt, stamp);
  assert.equal(items[0].lastMessageId, undefined);
});

test('active chat recovery requests only messages after the cutoff and enforces it locally', async (t) => {
  const after = new Date(stamp);
  const { api, calls } = mockApi(t, {
    data: [
      dm,
      { ...dm, id: 'earlier', timestamp: new Date(after.getTime() - 1).toISOString() },
      { ...dm, id: 'newer', timestamp: new Date(after.getTime() + 1).toISOString() },
    ],
  });
  const rows = await api.messages(account.id, chat.id, after);
  assert.deepEqual(
    rows.map((m) => m.id),
    ['newer'],
  );
  assert.equal(new URL(calls[0].url).searchParams.get('after'), stamp);
  assert.equal(new URL(calls[0].url).searchParams.get('limit'), '20');
});

test('unsupported Instagram after filter falls back to a bounded read with the same cutoff', async (t) => {
  const after = new Date(stamp);
  const later = { ...dm, id: 'later', timestamp: new Date(after.getTime() + 1).toISOString() };
  const page = { data: [dm, later, { ...later, chat_id: 'other' }] };
  const { api, calls } = mockApi(t, new Response('', { status: 501 }), page, page);
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await api.messages(account.id, chat.id, after);
    assert.deepEqual(
      result.map((m) => m.id),
      ['later'],
    );
  }
  assert.deepEqual(
    calls.map((c) => new URL(c.url).searchParams.has('after')),
    [true, false, false],
  );
  assert(calls.every((c) => new URL(c.url).searchParams.get('limit') === '20' && c.method === 'GET'));
});

test('refused message access cannot trigger the date filter fallback', async (t) => {
  const { api, calls } = mockApi(t, new Response('', { status: 403 }));
  await assert.rejects(api.messages(account.id, chat.id, new Date(stamp)), ProviderError);
  assert.equal(calls.length, 1);
});

test('single sends use existing thread IDs and never retry uncertain responses or expose errors', async (t) => {
  const sent = { object: 'MessageSent', message_id: 'mid_33' } satisfies SendMessageResponse;
  const { api, calls } = mockApi(
    t,
    sent,
    { ...sent, message_id: null },
    Response.json({ description: 'Sensitive detail' }, { status: 429 }),
  );
  assert.deepEqual(await api.send(account.id, chat.id, 'Lunch?', dm.id), { id: sent.message_id });
  assert.deepEqual(calls[0], {
    method: 'POST',
    url: 'https://api.unipile.com/v2/acc_123/chats/301/messages/send',
    body: { text: 'Lunch?', quote_id: dm.id },
  });
  await assert.rejects(api.send(account.id, chat.id, 'Lunch?'), ProviderError);
  await assert.rejects(
    api.send(account.id, chat.id, 'Lunch?'),
    (e) => e instanceof ProviderError && e.status === 429 && !e.message.includes('Sensitive'),
  );
  await assert.rejects(api.send(account.id, '..', 'Lunch?'), ProviderError);
  assert.equal(calls.length, 3);
});
