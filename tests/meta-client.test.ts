import assert from 'node:assert/strict';
import { beforeEach, test, type TestContext } from 'node:test';
import {
  MetaClient,
  MetaError,
  fitsMetaText,
  metaFields,
  metaRoutes,
  metaWelcome,
  setupInfo,
  receiptInvite,
  reminderInvite,
  type MetaRoute,
} from '../src/server/meta-client';

const account = '17841400123456789',
  app = '11111111111111111',
  peer = '230012341000123456789';
const token = 'IG-secret'.repeat(9);
const active = new Date(Date.now() - 60_000);
const user = { user_id: account, id: '400', username: 'hugothedog.co' };
const receipt = { recipient_id: peer, message_id: 'mid.123' };
const chatId = 't_1234';
const idRow = { data: [{ id: chatId }] };
const match = { id: chatId, participants: { data: [{ id: peer }, { id: account }] } };
const unrelated = { id: 'other', participants: { data: [{ id: '456' }, { id: account }] } };
const multi = { data: [unrelated, match] };
const incoming = {
  id: 'm1',
  created_time: '2026-01-02T03:04:05+0000',
  message: 'hi',
  from: { id: peer },
  to: { data: [{ id: account }] },
};
const outgoing = {
  id: 'm2',
  created_time: '2026-01-02T03:04:06Z',
  message: 'hey',
  reply_to: { mid: 'm1' },
  from: { id: account },
  to: { data: [{ id: peer }] },
};
const error = (kind: MetaError['kind']) => (e: unknown) => e instanceof MetaError && e.kind === kind;
beforeEach((t) => {
  assert.ok('mock' in t);
  const original = process.env;
  process.env = {
    NODE_ENV: 'test',
    META_IG_ACCOUNT_ID: account,
    META_IG_ACCESS_TOKEN: token,
    META_IG_APP_ID: app,
  };
  t.after(() => {
    process.env = original;
  });
  t.mock.method(globalThis, 'fetch', async () => assert.fail('No live requests allowed'));
});
function fixture(t: TestContext, ...responses: unknown[]) {
  const calls: Request[] = [];
  const routes: MetaRoute[] = [];
  const origin =
    process.env.META_LOGIN === 'unified' ? 'https://graph.facebook.com' : 'https://graph.instagram.com';
  const client = new MetaClient((route, dispatch) => {
    routes.push(route);
    return dispatch();
  });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    calls.push(req);
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next instanceof Response ? next : Response.json(next);
  });
  t.after(() => {
    for (const request of calls) {
      const url = new URL(request.url);
      assert.equal(url.origin, origin);
      assert(!request.url.includes(token));
      assert.equal(request.headers.get('Authorization'), 'Bearer ' + token);
      assert.equal(request.redirect, 'error');
      assert.equal(request.cache, 'no-store');
    }
    assert(!JSON.stringify(client).includes(token));
    assert(
      routes.every((r) => Object.values(metaRoutes).includes(r) && !r.includes(peer) && !r.includes(account)),
    );
  });
  return { client, calls, routes };
}

test('Meta client requires an Instagram ID, bearer token and strict version', () => {
  for (const [key, value] of [
    ['META_IG_ACCOUNT_ID', '../me'],
    ['META_IG_ACCOUNT_ID', '0'],
    ['META_IG_ACCESS_TOKEN', ''],
    ['META_IG_ACCESS_TOKEN', 'token\nbad'],
    ['META_GRAPH_VERSION', 'v27.0?bad'],
    ['META_LOGIN', 'facebook'],
    ['META_LOGIN', 'https://example.org'],
    ['META_LOGIN', ''],
  ]) {
    const env = process.env[key];
    process.env[key] = value;
    assert.throws(() => new MetaClient(), error('configuration'));
    if (env === undefined) delete process.env[key];
    else process.env[key] = env;
  }
});
test('Unified Login pins the system token to Facebook Graph for assigned IG assets, subscriptions and DMs', async (t) => {
  process.env.META_LOGIN = 'unified';
  const hugo = { id: account, username: user.username };
  const { client, calls, routes } = fixture(
    t,
    { data: [{ id: '88', username: 'someone_else' }, hugo], paging: { cursors: { after: 'cursor' } } },
    { data: [{ id: app, subscribed_fields: metaFields }] },
    { success: true },
    multi,
    { id: chatId, messages: { data: [incoming] } },
    receipt,
    new Error(token),
  );
  process.env.META_LOGIN = 'instagram';
  process.env.META_IG_ACCESS_TOKEN = 'changed';
  assert.deepEqual(await client.identity(), hugo);
  assert.deepEqual(await client.subscriptions(), metaFields);
  assert(await client.subscribe());
  assert.equal((await client.history(peer))[0].id, incoming.id);
  assert.deepEqual(await client.send(peer, 'hi', undefined, active), { id: 'mid.123' });
  await assert.rejects(client.send(peer, 'hi', undefined, active), (e) => {
    assert(e instanceof MetaError && e.kind === 'unavailable');
    return !(JSON.stringify(e) + e.stack).includes(token);
  });
  const base = 'https://graph.facebook.com/v27.0/';
  assert.equal(calls[0].url, base + 'me/assigned_instagram_accounts?fields=id,username');
  assert.equal(calls[1].url, base + account + '/subscribed_apps');
  assert.equal(
    calls[2].url,
    base + account + '/subscribed_apps?subscribed_fields=messages,message_reactions',
  );
  assert.equal(calls[2].method, 'POST');
  assert.equal(
    calls[3].url,
    base + account + '/conversations?user_id=' + peer + '&platform=instagram&fields=id,participants&limit=50',
  );
  assert.equal(new URL(calls[4].url).pathname, '/v27.0/' + chatId);
  assert.equal(calls[5].url, base + account + '/messages');
  assert.equal(calls[5].method, 'POST');
  assert.deepEqual(await calls[5].json(), { recipient: { id: peer }, message: { text: 'hi' } });
  assert.deepEqual(routes, [
    metaRoutes.assignments,
    metaRoutes.subscriptions,
    metaRoutes.subscribe,
    metaRoutes.conversations,
    metaRoutes.conversation,
    metaRoutes.send,
    metaRoutes.send,
  ]);
});

test('Unified Login rejects incomplete, unassigned, ambiguous or mismatched Hugo identities', async (t) => {
  process.env.META_LOGIN = 'unified';
  const hugo = { id: account, username: user.username };
  const wrongName = { ...hugo, username: 'anotheraccount' };
  const wrongId = { ...hugo, id: '88' };
  const invalid = [
    hugo,
    { data: [user] },
    { data: [] },
    { data: [wrongName] },
    { data: [wrongId] },
    { data: [wrongId, wrongName] },
    { data: [hugo, wrongName] },
    { data: [hugo, wrongId] },
    { data: [{ ...hugo, id: Number(account) }] },
    { data: [hugo], paging: { next: 'https://graph.instagram.com/redirect' } },
  ];
  const { client, routes } = fixture(t, ...invalid);
  for (const _ of invalid) await assert.rejects(client.identity(), error('auth'));
  assert.deepEqual(routes, Array(invalid.length).fill(metaRoutes.assignments));
});

test('Instagram identity binds only the professional user_id, never an app-scoped or rounded id', async (t) => {
  const { client, calls } = fixture(
    t,
    user,
    { data: [user] },
    { ...user, user_id: '999', id: account },
    { id: account, username: user.username },
    { data: [user, user] },
    { ...user, user_id: Number(account) },
  );
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await client.identity(), { id: account, username: user.username });
  for (let i = 0; i < 4; i++) await assert.rejects(client.identity(), error('auth'));
  assert.equal(calls[0].url, 'https://graph.instagram.com/v27.0/me?fields=user_id,username');
});
test('live Unified Login subscriptions use app_id and require one unambiguous match', async (t) => {
  process.env.META_LOGIN = 'unified';
  const matched = { app_id: app, subscribed_fields: ['messages', 'message_reactions'] };
  const { client } = fixture(
    t,
    { data: [matched] },
    { data: [{ ...matched, app_id: '33' }] },
    { data: [{ ...matched, id: '33' }] },
    { data: [{ subscribed_fields: ['messages'] }] },
    { data: [matched, { id: app, subscribed_fields: ['messages'] }] },
  );
  assert.deepEqual(await client.subscriptions(), metaFields);
  assert.deepEqual(await client.subscriptions(), []);
  await assert.rejects(client.subscriptions(), error('unavailable'));
  await assert.rejects(client.subscriptions(), error('unavailable'));
  await assert.rejects(client.subscriptions(), error('invalid'));
});
test('subscription read checks exact app and registration posts only the requested fields', async (t) => {
  process.env.META_GRAPH_VERSION = 'v26.0';
  const other = { id: '34', subscribed_fields: ['comments'] };
  const mine = { id: app, subscribed_fields: ['messages'] };
  const { client, calls, routes } = fixture(
    t,
    { data: [other] },
    { data: [other, mine] },
    { success: true },
    { success: false },
    { data: [mine, mine] },
    { data: [mine], paging: { next: 'https://private.example' } },
  );
  assert.deepEqual(await client.subscriptions(), []);
  assert.deepEqual(await client.subscriptions(), ['messages']);
  assert(await client.subscribe());
  assert.deepEqual(metaFields, ['messages', 'message_reactions']);
  assert.equal(
    calls[2].url,
    'https://graph.instagram.com/v26.0/' +
      account +
      '/subscribed_apps?subscribed_fields=messages,message_reactions',
  );
  assert.equal(calls[2].method, 'POST');
  await assert.rejects(client.subscribe(), error('unavailable'));
  await assert.rejects(client.subscriptions(), error('invalid'));
  await assert.rejects(client.subscriptions(), error('unavailable'));
  await assert.rejects(client.subscribe(['messages&token=bad']), error('invalid'));
  assert.equal(routes.length, 6);
  delete process.env.META_IG_APP_ID;
  await assert.rejects(new MetaClient().subscribe(), error('configuration'));
});
test('send uses the exact IGSID, optional top-level reply and a matching response', async (t) => {
  const { client, calls, routes } = fixture(
    t,
    receipt,
    receipt,
    { ...receipt, recipient_id: '888' },
    { success: true },
  );
  assert.deepEqual(await client.send(peer, 'hello', 'source', active), { id: 'mid.123' });
  await client.send(peer, 'hi', undefined, active);
  assert.equal(calls[0].url, 'https://graph.instagram.com/v27.0/' + account + '/messages');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(await calls[0].json(), {
    recipient: { id: peer },
    message: { text: 'hello' },
    reply_to: { mid: 'source' },
  });
  assert.deepEqual(await calls[1].json(), { recipient: { id: peer }, message: { text: 'hi' } });
  for (let i = 0; i < 2; i++)
    await assert.rejects(client.send(peer, 'hi', undefined, active), error('unavailable'));
  assert.deepEqual(routes, Array(4).fill(metaRoutes.send));
});
const setupToken = 'a'.repeat(42) + 'w';
const setupOrigin = 'https://hugo.example';
const setupLink = setupOrigin + '/connect#' + setupToken;
const badTemplate = () => Response.json({ error: { code: 100, error_subcode: 2018397 } }, { status: 400 });

test('a reminder setup invitation uses the private connection button and only an exact server template', async (t) => {
  process.env.APP_ORIGIN = setupOrigin;
  const { client, calls } = fixture(t, receipt);
  await client.send(peer, reminderInvite, undefined, active, setupToken);
  const payload = (await calls[0].json()).message.attachment.payload;
  assert.equal(payload.text, reminderInvite);
  assert.equal(payload.buttons[0].url, setupLink);
  await assert.rejects(client.send(peer, reminderInvite + ' altered', undefined, active, setupToken));
  assert.equal(calls.length, 1);
});

test('only a trusted setup delivery can show the two Instagram buttons', async (t) => {
  process.env.APP_ORIGIN = setupOrigin + '/';
  process.env.META_LOGIN = 'unified';
  assert.equal(
    metaWelcome,
    "hey, i'm hugo 🐶 your ai personal assistant.\n\ni can help you make plans, book appointments and remember stuff.\n\nwhat can i help with?",
  );
  assert.match(setupInfo, /verify your email for automatic receipts/i);
  const { client, calls, routes } = fixture(t, receipt, receipt, receipt);
  assert.deepEqual(await client.send(peer, metaWelcome, undefined, active, setupToken), {
    id: receipt.message_id,
  });
  assert.equal(calls[0].url, 'https://graph.facebook.com/v27.0/' + account + '/messages');
  assert.deepEqual(await calls[0].json(), {
    recipient: { id: peer },
    message: {
      attachment: {
        type: 'template',
        payload: {
          template_type: 'button',
          text: metaWelcome,
          buttons: [
            { type: 'web_url', title: 'Set up Hugo', url: setupLink },
            { type: 'postback', title: 'Maybe later', payload: 'HUGO_SETUP_LATER' },
          ],
        },
      },
    },
  });
  await client.send(peer, metaWelcome, undefined, active);
  assert.deepEqual(await calls[1].json(), { recipient: { id: peer }, message: { text: metaWelcome } });
  await client.send(peer, metaWelcome, undefined, active, setupToken, true);
  const plain = await calls[2].json();
  assert.equal(plain.recipient.id, peer);
  assert.deepEqual(Object.keys(plain.message), ['text']);
  assert(plain.message.text.endsWith('\n' + setupLink));
  assert.deepEqual(routes, Array(3).fill(metaRoutes.send));
});
test('a verified booking can offer email receipts with a private setup button or a metered plain link', async (t) => {
  process.env.APP_ORIGIN = setupOrigin;
  const row = { ...outgoing };
  const copied = { ...incoming, message: setupLink };
  const { client, calls, routes } = fixture(
    t,
    badTemplate(),
    receipt,
    idRow,
    { id: chatId, messages: { data: [row, copied] } },
    new Error('uncertain'),
  );
  assert.deepEqual(await client.send(peer, receiptInvite, undefined, active, setupToken), {
    id: receipt.message_id,
  });
  assert.deepEqual(routes, [metaRoutes.send, metaRoutes.send]);
  const card = await calls[0].json();
  assert.deepEqual(card, {
    recipient: { id: peer },
    message: {
      attachment: {
        type: 'template',
        payload: {
          template_type: 'button',
          text: receiptInvite,
          buttons: [
            { type: 'web_url', title: 'Email receipts', url: setupLink },
            { type: 'postback', title: 'Maybe later', payload: 'HUGO_SETUP_LATER' },
          ],
        },
      },
    },
  });
  const fallback = await calls[1].json();
  assert.equal(fallback.recipient.id, peer);
  row.message = fallback.message.text;
  assert(row.message.startsWith(receiptInvite));
  assert(row.message.endsWith('\n' + setupLink));
  const history = await client.history(peer);
  assert.equal(history.at(-1)?.text, receiptInvite);
  assert(!JSON.stringify(history).includes(setupToken));
  await assert.rejects(client.send(peer, receiptInvite, undefined, active, setupToken), error('unavailable'));
  assert.equal(routes.filter((r) => r === metaRoutes.send).length, 3);
});
test('rejects malformed setup links, untrusted text and quoted templates before Graph admission', async (t) => {
  const { client, routes } = fixture(t);
  for (const site of [
    'http://hugo.example',
    setupOrigin + '?',
    setupOrigin + '/other',
    'https://user@hugo.example',
    'invalid',
  ]) {
    process.env.APP_ORIGIN = site;
    await assert.rejects(
      client.send(peer, metaWelcome, undefined, active, setupToken),
      error('configuration'),
    );
  }
  process.env.APP_ORIGIN = setupOrigin;
  for (const unsafe of ['', 'short', setupToken + 'a', 'x'.repeat(42) + '?', setupToken + '\n']) {
    await assert.rejects(client.send(peer, metaWelcome, undefined, active, unsafe), error('invalid'));
  }
  await assert.rejects(client.send(peer, 'model text', undefined, active, setupToken), error('invalid'));
  await assert.rejects(client.send(peer, metaWelcome, 'mid', active, setupToken), error('invalid'));
  await assert.rejects(client.send(peer, receiptInvite, 'mid', active, setupToken), error('invalid'));
  await assert.rejects(
    client.send(peer, receiptInvite + '!', undefined, active, setupToken),
    error('invalid'),
  );
  await assert.rejects(client.send(peer, receiptInvite, undefined, active, 'short'), error('invalid'));
  await assert.rejects(client.send(peer, metaWelcome, undefined, active, undefined, true), error('invalid'));
  assert.equal(routes.length, 0);
});
test('recovering the plain setup link does not copy its token into chat memory', async (t) => {
  process.env.APP_ORIGIN = setupOrigin;
  const row = { ...outgoing };
  const { client, calls } = fixture(t, receipt, idRow, { id: chatId, messages: { data: [row] } });
  await client.send(peer, metaWelcome, undefined, active, setupToken, true);
  row.message = (await calls[0].json()).message.text;
  assert(row.message.includes(setupToken));
  const items = await client.history(peer);
  assert.equal(items[0].text, metaWelcome);
  assert(!JSON.stringify(items).includes(setupToken));
});
test('legacy setup links stay private when welcome copy changes', async (t) => {
  const row = {
    ...outgoing,
    message: 'previous invitation\n\nOpen this link or copy it into your browser.\n' + setupLink,
  };
  const { client } = fixture(t, idRow, { id: chatId, messages: { data: [row] } });
  const items = await client.history(peer);
  assert.equal(items[0].text, metaWelcome);
  assert(!JSON.stringify(items).includes(setupToken));
});
test('private waitlist links stay out of recovered Graph history in both directions', async (t) => {
  process.env.META_LOGIN = 'unified';
  const key = 'a_-'.repeat(14) + 'z';
  const link = 'https://hugo.example/waitlist#' + key;
  const wrapped = 'https://l.instagram.com/?u=' + encodeURIComponent(link) + '&extra=1';
  const cases = [
    link,
    wrapped,
    encodeURIComponent(wrapped),
    encodeURIComponent(encodeURIComponent(link.replace('/waitlist#', '/waitlist/live#'))),
    'https://www.browserbase.com/devtools-fullscreen/inspector.html?wss=' + key,
    link.replace('waitlist', 'wait\u200blist'),
    '100% ' + link.replace('/waitlist#', '%2f%77aitlist%23'),
    encodeURIComponent(link.replace('waitlist', 'cart')),
    'https://gosnappy.io/lineup/?force=true&storeId=5065&name=casey&telephone=6045550100',
    encodeURIComponent('https://gosnappy.io/lineup/?telephone=6045550100&storeId=5065'),
  ];
  const rows = cases.flatMap((value, i) => [
    { ...incoming, id: 'in' + i, message: 'what about ' + value + '?' },
    { ...outgoing, id: 'out' + i, message: 'finish here\n' + value },
  ]);
  const publicUrls = [
    'https://restaurant.example/waitlist#join-the-line-for-dinner',
    'https://restaurant.example/waitlist?storeId=5065',
    'https://gosnappy.io/lineup/?force=true&storeId=5065',
    'https://restaurant.example/waitlist/' + key,
    'https://restaurant.example/cart/123:4',
  ];
  rows.push(...publicUrls.map((message, i) => ({ ...incoming, id: 'public' + i, message })));
  const { client } = fixture(
    t,
    multi,
    { id: chatId, messages: { data: rows.slice(0, cases.length * 2) } },
    multi,
    { id: chatId, messages: { data: rows.slice(cases.length * 2) } },
  );
  const items = [...(await client.history(peer)), ...(await client.history(peer))];
  assert.equal(items.length, rows.length);
  for (const item of items) {
    const original = rows.find((row) => row.id === item.id)!;
    assert.equal(item.text, item.id.startsWith('public') ? original.message : '');
    assert(!item.emptyItem);
  }
});
test('an explicit rejected button payload gets one metered plain fallback and the 24h check runs again', async (t) => {
  process.env.APP_ORIGIN = setupOrigin;
  const { client, calls, routes } = fixture(t, badTemplate(), receipt, badTemplate(), badTemplate());
  assert.deepEqual(await client.send(peer, metaWelcome, undefined, active, setupToken), {
    id: receipt.message_id,
  });
  assert.equal((await calls[0].json()).message.attachment.type, 'template');
  const other = await calls[1].json();
  assert.equal(other.recipient.id, peer);
  assert(other.message.text.includes(metaWelcome));
  assert(other.message.text.endsWith('\n' + setupLink));
  await assert.rejects(client.send(peer, metaWelcome, undefined, active, setupToken), error('invalid'));
  assert.deepEqual(routes, Array(4).fill(metaRoutes.send));

  const start = new Date();
  let dispatches = 0;
  let now = +start;
  t.mock.method(Date, 'now', () => now);
  const expiring = new MetaClient(async (_route, dispatch) => {
    if (++dispatches === 1) return badTemplate();
    now += 86400000;
    return dispatch();
  });
  await assert.rejects(expiring.send(peer, metaWelcome, undefined, start, setupToken), error('window'));
  assert.equal(dispatches, 2);
  assert.equal(calls.length, 4);
});
test('no template retry on an ambiguous receipt, a policy, auth, rate or generic error', async (t) => {
  process.env.APP_ORIGIN = setupOrigin;
  const rejected = (code: number, subcode?: number, status = 400) =>
    Response.json({ error: { code, error_subcode: subcode } }, { status });
  const examples = [
    new Error('network'),
    new Response('not json'),
    { ...receipt, recipient_id: '222' },
    rejected(100),
    rejected(100, 2534037),
    rejected(100, 2534029),
    rejected(368),
    rejected(190),
    rejected(613),
    rejected(100, 2018397, 503),
    rejected(100, 2018397, 429),
    Response.json({ error: { code: 100, error_subcode: 2018397, is_transient: true } }, { status: 400 }),
    Response.json({ ...receipt, error: { code: 100, error_subcode: 2018397 } }, { status: 400 }),
  ];
  const { client, calls } = fixture(t, ...examples);
  for (const _ of examples)
    await assert.rejects(client.send(peer, metaWelcome, undefined, active, setupToken), MetaError);
  assert.equal(calls.length, examples.length);
  for (const request of calls) assert.equal((await request.json()).message.attachment.type, 'template');
});
test('rejects out-of-window, self, malformed and oversized sends before dispatch including delays', async (t) => {
  const { client, calls, routes } = fixture(t);
  assert(fitsMetaText('🦊'.repeat(250)));
  assert(!fitsMetaText('🦊'.repeat(250) + 'a'));
  for (const when of [new Date(Date.now() - 86400000), new Date(NaN), new Date(Date.now() + 60000)])
    await assert.rejects(client.send(peer, 'hello', undefined, when), error('window'));
  for (const id of [account, '', 'group:42', '../1'])
    await assert.rejects(client.send(id, 'hi', undefined, active), error('invalid'));
  for (const message of [' ', '汉'.repeat(334)])
    await assert.rejects(client.send(peer, message, undefined, active), error('invalid'));
  await assert.rejects(client.send(peer, 'hello', '', active), error('invalid'));
  assert.equal(routes.length, 0);
  const start = Date.now();
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const paused = new MetaClient((_r, dispatch) => {
    now += 86400000;
    return dispatch();
  });
  await assert.rejects(paused.send(peer, 'hi', undefined, new Date(start)), error('window'));
  assert.equal(calls.length, 0);
});
test('bounded form preflight reads only the authorized conversation and verifies both sides', async (t) => {
  const { client, calls, routes } = fixture(t, idRow, {
    id: chatId,
    messages: { data: [outgoing, incoming] },
  });
  const items = await client.history(peer);
  assert.deepEqual(items, [
    { id: 'm1', at: '2026-01-02T03:04:05.000Z', text: 'hi', self: false },
    { id: 'm2', at: '2026-01-02T03:04:06.000Z', text: 'hey', self: true, replyTo: 'm1' },
  ]);
  assert.equal(
    calls[0].url,
    'https://graph.instagram.com/v27.0/' + account + '/conversations?user_id=' + peer,
  );
  assert.equal(
    new URL(calls[1].url).searchParams.get('fields'),
    'messages.limit(20){id,created_time,from,to,message}',
  );
  assert.deepEqual(routes, [metaRoutes.conversations, metaRoutes.conversation]);
});
test('only a truly empty incoming Graph row can be a phone preview', async (t) => {
  process.env.META_LOGIN = 'unified';
  const blank = { ...incoming, message: '' };
  const { client, calls } = fixture(t, multi, {
    id: chatId,
    messages: {
      data: [
        { ...blank, id: 'preview' },
        { ...blank, id: 'attachment', attachments: { data: [{ id: 'file' }] } },
        { ...blank, id: 'share', shares: { data: [{ link: 'https://example.org' }] } },
        { ...blank, id: 'null', message: null },
        { ...blank, id: 'quoted', reply_to: { mid: 'prior' } },
        { ...blank, id: 'redacted', message: 'https://example.org/connect#' + 'a'.repeat(43) },
        { ...blank, id: 'cancel', message: 'cancel' },
        { ...outgoing, message: '' },
      ],
    },
  });
  const page = await client.history(peer);
  assert.deepEqual(
    page.filter((m) => m.emptyItem).map((m) => m.id),
    ['preview'],
  );
  assert.equal(page.length, 8);
  const fields = new URL(calls[1].url).searchParams.get('fields')!;
  for (const field of ['attachments', 'shares', 'reply_to']) assert(fields.includes(field));
  assert(!JSON.stringify(page).includes('https://example.org'));
});

test('Unified Login can overfill the requested page without extending context or hiding a foreign peer', async (t) => {
  process.env.META_LOGIN = 'unified';
  const rows = Array.from({ length: 21 }, (_, i) => ({
    ...incoming,
    id: 'm' + i,
    created_time: new Date(active.getTime() - i * 1000).toISOString(),
  }));
  const { client } = fixture(t, multi, { id: chatId, messages: { data: rows } }, multi, {
    id: chatId,
    messages: { data: [...rows, { ...outgoing, from: { id: '444' } }] },
  });
  assert.deepEqual(
    (await client.history(peer)).map((m) => m.id),
    rows
      .slice(0, 20)
      .reverse()
      .map((m) => m.id),
  );
  await assert.rejects(client.history(peer), error('unavailable'));
});
test('only form approvals reuse the verified conversation ID, and every approval reads live messages', async (t) => {
  process.env.META_LOGIN = 'unified';
  process.env.META_IG_APP_ID = '331';
  const page = { id: chatId, messages: { data: [incoming] } };
  const revised = { ...incoming, id: 'approval2', message: 'cancel' };
  const { client, calls } = fixture(
    t,
    multi,
    page,
    multi,
    page,
    {
      id: chatId,
      messages: { data: [revised, outgoing] },
    },
    multi,
    page,
  );
  await client.history(peer);
  await client.history(peer, { bookingApproval: incoming.id });
  const messages = await new MetaClient().history(peer, { bookingApproval: revised.id });
  assert.equal(messages.find((m) => m.id === revised.id)?.text, 'cancel');
  assert(!messages.some((m) => m.id === incoming.id));
  await client.history(peer);
  const lookup = '/v27.0/' + account + '/conversations';
  const read = '/v27.0/' + chatId;
  assert.deepEqual(
    calls.map((c) => new URL(c.url).pathname),
    [lookup, read, lookup, read, read, lookup, read],
  );
});

test('approval history evicts failed or mismatched hints without retrying a read or hiding new messages', async (t) => {
  process.env.META_LOGIN = 'unified';
  process.env.META_IG_APP_ID = '332';
  const good = { id: chatId, messages: { data: [incoming] } };
  const bad = [
    { ...good, id: 'different' },
    { id: chatId, messages: { data: [incoming, { ...outgoing, to: { data: [{ id: '77' }] } }] } },
    { id: chatId, messages: { data: [incoming, incoming] } },
    new Error('lost read'),
  ];
  const { client, routes } = fixture(
    t,
    multi,
    good,
    ...bad.flatMap((failure) => [failure, multi, good]),
    { id: chatId, messages: { data: [{ ...incoming, id: 'stop', message: 'stop' }] } },
    multi,
    good,
  );
  const read = () => client.history(peer, { bookingApproval: incoming.id });
  await read();
  for (const _ of bad) {
    const index = routes.length;
    await assert.rejects(read(), error('unavailable'));
    assert.deepEqual(routes.slice(index), [metaRoutes.conversation]);
    await read();
    assert.deepEqual(routes.slice(index + 1), [metaRoutes.conversations, metaRoutes.conversation]);
  }
  assert.equal((await read())[0].text, 'stop');
  await read();
  assert.deepEqual(routes.slice(-3), [
    metaRoutes.conversation,
    metaRoutes.conversations,
    metaRoutes.conversation,
  ]);
});

test('verified approval routes expire even when reused, and never cross account, app, credential, peer, version or host', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const recorded = new Map<string, { owner: string; user: string }>();
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    const [, , owner, path] = url.pathname.split('/');
    if (path === 'conversations') {
      const user = url.searchParams.get('user_id')!;
      const id = 'thread-' + recorded.size;
      recorded.set(id, { owner, user });
      return Response.json({ data: [{ id, participants: { data: [{ id: owner }, { id: user }] } }] });
    }
    const chat = recorded.get(owner)!;
    const message = { ...incoming, from: { id: chat.user }, to: { data: [{ id: chat.owner }] } };
    return Response.json({ id: owner, messages: { data: [message] } });
  });
  process.env.META_IG_APP_ID = '333';
  const read = (id = peer) => new MetaClient().history(id, { bookingApproval: incoming.id });
  await read();
  t.mock.timers.tick(240_000);
  await read();
  assert.equal(recorded.size, 1);
  t.mock.timers.tick(60_000);
  await read();
  assert.equal(recorded.size, 2);
  for (const [name, value] of [
    ['META_LOGIN', 'unified'],
    ['META_IG_ACCESS_TOKEN', 'new-token'],
    ['META_IG_APP_ID', '334'],
    ['META_IG_ACCOUNT_ID', '335'],
    ['META_GRAPH_VERSION', 'v28.0'],
  ]) {
    const count: number = recorded.size;
    process.env[name] = value;
    await read();
    await read();
    assert.equal(recorded.size, count + 1, name);
  }
  const count: number = recorded.size;
  for (let i = 0; i < 256; i++) await read(String(7000 + i));
  await read();
  assert.equal(recorded.size, count + 257);
});

test('history fails closed on mismatched participants, ambiguous chat, group, missing fields and duplicates', async (t) => {
  const invalidMessages = [
    [incoming, incoming],
    [{ ...incoming, from: { id: '333' } }],
    [{ ...outgoing, to: { data: [{ id: '3' }] } }],
    [{ ...incoming, to: { data: [{ id: account }, { id: '5' }] } }],
    [{ ...incoming, to: { data: [{ id: account }], paging: { next: 'private' } } }],
    [{ id: 'msg-only' }],
    [{ ...incoming, created_time: '2026-01-01T13:00:00' }],
    [],
  ];
  const { client, calls } = fixture(
    t,
    { data: [] },
    { data: [{ id: '1' }, { id: '2' }] },
    { ...idRow, paging: { next: 'bad' } },
    idRow,
    { id: 'other', messages: { data: [incoming] } },
    ...invalidMessages.flatMap((data) => [idRow, { id: chatId, messages: { data } }]),
  );
  for (let i = 0; i < 4 + invalidMessages.length; i++)
    await assert.rejects(client.history(peer), error('unavailable'));
  assert.equal(calls.length, 5 + 2 * invalidMessages.length);
});
test('Graph errors classify policy and rate limits without leaking secrets or replaying ambiguous sends', async (t) => {
  const cases: [number, number, number | undefined, MetaError['kind']][] = [
    [401, 190, undefined, 'auth'],
    [403, 10, undefined, 'auth'],
    [400, 10, 2534022, 'window'],
    [400, 10, 2018278, 'window'],
    [400, 368, undefined, 'restriction'],
    [400, 190, 459, 'restriction'],
    [400, 10, 1893063, 'restriction'],
    [400, 100, 2534029, 'restriction'],
    [429, 613, 2018338, 'restriction'],
    [429, 613, 2534040, 'rate_limit'],
    [400, 4, undefined, 'rate_limit'],
    [400, 551, undefined, 'invalid'],
    [400, 200, 1545041, 'invalid'],
    [500, 2, undefined, 'unavailable'],
  ];
  const { client, calls } = fixture(
    t,
    ...cases.map(([status, code, sub]) =>
      Response.json(
        { error: { message: token, code, error_subcode: sub } },
        { status, headers: { 'Retry-After': '12' } },
      ),
    ),
    new Error(token),
    new Response(token),
  );
  for (const [status, code, sub, kind] of cases)
    await assert.rejects(client.send(peer, 'hi', undefined, active), (e) => {
      assert(e instanceof MetaError);
      assert.equal(e.kind, kind);
      assert.equal(e.status, status);
      assert.equal(e.code, code);
      assert.equal(e.subcode, sub);
      assert.equal(e.retryAfter, kind === 'rate_limit' ? 12 : undefined);
      assert(!(JSON.stringify(e) + e.stack).includes(token));
      return true;
    });
  for (let i = 0; i < 2; i++)
    await assert.rejects(client.send(peer, 'hi', undefined, active), error('unavailable'));
  assert.equal(calls.length, cases.length + 2);
});

test('Unified Login never expands ambiguous or mismatched conversations', async (t) => {
  process.env.META_LOGIN = 'unified';
  const invalid = [
    idRow,
    { data: [unrelated] },
    { data: [match, { ...match, id: 'second' }] },
    { data: [match, { ...unrelated, id: chatId }] },
    { data: [{ id: chatId, participants: { data: [{ id: peer }, { id: account }, { id: '456' }] } }] },
  ];
  const { client, routes } = fixture(t, ...invalid);
  for (const _ of invalid) await assert.rejects(client.history(peer), error('unavailable'));
  assert.deepEqual(
    routes,
    invalid.map(() => metaRoutes.conversations),
  );
});

test('warming a booking resolves only its directory entry and still checks fresh cancellations on approval', async (t) => {
  process.env.META_IG_APP_ID = '77113';
  const stop = { ...incoming, id: 'm3', message: 'cancel', created_time: '2026-01-02T03:04:07Z' };
  const { client, calls, routes } = fixture(t, idRow, {
    id: chatId,
    messages: { data: [stop, outgoing, incoming] },
  });
  await client.prepareBooking(peer, 'table');
  assert.deepEqual(routes, [metaRoutes.conversations]);
  const messages = await client.history(peer, { bookingApproval: incoming.id, formId: 'table', turns: 3 });
  assert.deepEqual(routes, [metaRoutes.conversations, metaRoutes.conversation]);
  assert.equal(
    new URL(calls[1].url).searchParams.get('fields'),
    'messages.limit(8){id,created_time,from,to,message}',
  );
  assert.deepEqual(
    messages.map((m) => m.id),
    ['m1', 'm2', 'm3'],
  );
  assert.equal(messages.at(-1)?.text, 'cancel');
});

const confirmationPath = '/api/hugo-confirmation/' + ('A_b-'.repeat(10) + '36w') + '.png';
const confirmationImage = setupOrigin + confirmationPath;
for (const login of ['unified', 'instagram']) {
  test(
    'private confirmation image uses a single metered ' +
      login +
      ' send, without text or a reusable attachment',
    async (t) => {
      process.env.META_LOGIN = login;
      process.env.APP_ORIGIN = setupOrigin + '/';
      const { client, calls, routes } = fixture(t, receipt);
      assert.deepEqual(await client.sendPhoto(peer, confirmationImage, active), { id: receipt.message_id });
      assert.deepEqual(routes, [metaRoutes.send]);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, 'POST');
      assert.equal(new URL(calls[0].url).pathname, '/v27.0/' + account + '/messages');
      assert.equal(new URL(calls[0].url).search, '');
      assert.deepEqual(await calls[0].json(), {
        recipient: { id: peer },
        message: { attachment: { type: 'image', payload: { url: confirmationImage } } },
      });
    },
  );
}
test('private confirmation photos accept only a same-app opaque PNG, a valid recipient and a current messaging window', async (t) => {
  const { client, calls, routes } = fixture(t);
  for (const base of [
    'http://hugo.example',
    setupOrigin + '/other',
    'https://name@hugo.example',
    setupOrigin + '?',
  ]) {
    process.env.APP_ORIGIN = base;
    await assert.rejects(client.sendPhoto(peer, base + confirmationPath, active), error('configuration'));
  }
  process.env.APP_ORIGIN = setupOrigin;
  for (const url of [
    'https://other.example' + confirmationPath,
    setupOrigin + '@other.example' + confirmationPath,
    setupOrigin + '/public/..' + confirmationPath,
    confirmationImage.replace('confirmation', 'profile'),
    confirmationImage.replace('A_b-', '%2F_'),
    confirmationImage.replace('A_b-', 'AAB'),
    confirmationImage.replace('A_b-', 'AAbcd'),
    confirmationImage.replace('.png', '.jpg'),
    confirmationImage + '?secret=value',
    confirmationImage + '#',
    confirmationImage + '\n',
  ])
    await assert.rejects(client.sendPhoto(peer, url, active), error('invalid'));
  for (const destination of [account, 'bad', ''])
    await assert.rejects(client.sendPhoto(destination, confirmationImage, active), error('invalid'));
  for (const at of [new Date(NaN), new Date(Date.now() - 86400000), new Date(Date.now() + 30000)])
    await assert.rejects(client.sendPhoto(peer, confirmationImage, at), error('window'));
  assert.deepEqual(routes, []);
  const start = Date.now();
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const delayed = new MetaClient(async (_route, dispatch) => {
    now += 86400000;
    return dispatch();
  });
  await assert.rejects(delayed.sendPhoto(peer, confirmationImage, new Date(start)), error('window'));
  assert.equal(calls.length, 0);
});
test('uncertain image receipt, rejection and network failure cannot leak a URL or trigger another dispatch', async (t) => {
  process.env.APP_ORIGIN = setupOrigin;
  const { client, calls } = fixture(
    t,
    { ...receipt, recipient_id: '111' },
    { recipient_id: peer },
    badTemplate(),
    new Error(confirmationImage),
    Response.json({ error: { code: 368, message: confirmationImage } }, { status: 400 }),
  );
  for (const kind of ['unavailable', 'unavailable', 'invalid', 'unavailable', 'restriction'] as const) {
    const before = calls.length;
    await assert.rejects(
      client.sendPhoto(peer, confirmationImage, active),
      (e) => error(kind)(e) && !String(e).includes(confirmationImage),
    );
    assert.equal(calls.length, before + 1);
  }
});
test('private attachment URLs never enter recovered sender text', async (t) => {
  const { client } = fixture(t, idRow, {
    id: chatId,
    messages: {
      data: [
        { ...outgoing, id: 'photo', message: confirmationImage },
        {
          ...outgoing,
          id: 'attachment',
          message: null,
          attachments: [{ type: 'image', payload: { url: confirmationImage } }],
        },
        incoming,
      ],
    },
  });
  const messages = await client.history(peer);
  assert.equal(messages.length, 3);
  assert(!JSON.stringify(messages).includes(confirmationPath));
  assert(messages.every((m) => (m.self ? m.text === '' : m.text === incoming.message)));
});

test('hosted pay button requires trusted HTTPS, one definitive fallback and a live DM window', async (t) => {
  const url = 'https://buy.stripe.com/FictionalShop?client_reference_id=' + 'a'.repeat(43);
  const { client, calls } = fixture(t, badTemplate(), receipt, Response.json({}, { status: 503 }));
  const send = (payUrl: string, at = active) =>
    client.send(peer, 'Review and pay', undefined, at, undefined, false, payUrl);
  for (const bad of [
    url + '#leak',
    url + '&more=1',
    url.replace('stripe.com', 'stripe.com.evil.example'),
    url.replace('https', 'http'),
    url.slice(0, -1),
  ])
    await assert.rejects(send(bad), error('invalid'));
  await assert.rejects(send(url, new Date(Date.now() - 86400000)), error('window'));
  await send(url);
  assert.deepEqual((await calls[0].json()).message.attachment.payload.buttons, [
    { type: 'web_url', title: 'Pay securely', url },
  ]);
  assert.deepEqual((await calls[1].json()).message, { text: 'Review and pay\n' + url });
  await assert.rejects(send(url), error('unavailable'));
  assert.equal(calls.length, 3);
});
