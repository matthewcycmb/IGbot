import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { parseMetaEvents, verifyMetaSignature } from '../src/server/meta-events';

const accountId = '17841400000000001';
const senderId = '9007199254740993';
const secret = 'a'.repeat(32);
const verifyToken = 'v'.repeat(43);
const endpoint = 'https://example.invalid/api/meta';
const timestamp = Date.parse('2026-12-28T16:34:52.112Z');
const header = { sender: { id: senderId }, recipient: { id: accountId }, timestamp };
const item = { mid: 'm_1', text: 'remind me at noon' };
const incoming = { ...header, message: item };
const envelope = (...messaging: unknown[]) => ({
  object: 'instagram',
  entry: [{ id: accountId, time: timestamp, messaging }],
});
const parse = (...messaging: unknown[]) => parseMetaEvents(envelope(...messaging), accountId, timestamp);

function signature(body: string) {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
}

test('Meta validates the original bytes including Unicode and whitespace', () => {
  const raw =
    JSON.stringify(envelope({ ...incoming, message: { ...item, text: 'Café ❤️' } }), null, 2) + '\r\n';
  const signed = signature(raw);
  const bytes = Buffer.from(raw);
  assert(verifyMetaSignature(bytes, signed, secret));
  assert(!verifyMetaSignature(Buffer.from(JSON.stringify(JSON.parse(raw))), signed, secret));
  assert(!verifyMetaSignature(bytes, signed, verifyToken));
  for (const invalid of ['', 'sha1=123', 'sha256=f', 'sha256=' + '0'.repeat(64), signed + ', ' + signed])
    assert(!verifyMetaSignature(bytes, invalid, secret));
});

test('Meta keeps IGSIDs exact, deduplicates batches and preserves swipe targets without metadata', () => {
  const second = {
    ...incoming,
    timestamp: timestamp + 1,
    message: {
      mid: 'm_2',
      text: 'stop',
      reply_to: { mid: 'm_1', text: 'private' },
      quick_reply: { payload: 'private' },
      attachments: [{ type: 'image', payload: { url: 'private' } }],
    },
  };
  const events = parseMetaEvents(
    [envelope(second, null), envelope(incoming, second), envelope(incoming)],
    accountId,
    timestamp,
  );
  assert.deepEqual(
    events.map((x) => x.id),
    ['m_1', 'm_2'],
  );
  const [first, reply] = events;
  assert.deepEqual(first, {
    kind: 'new',
    eventId: first.eventId,
    senderId,
    accountId,
    at: new Date(timestamp).toISOString(),
    text: item.text,
    id: item.mid,
  });
  assert.match(first.eventId, /^meta:[\w-]{43}$/);
  assert.equal(reply.replyTo, 'm_1');
  assert.equal(reply.text, 'stop');
  assert(!JSON.stringify(events).includes('private'));
  assert.equal(parse({ ...incoming, timestamp: timestamp - 1 })[0].eventId, first.eventId);
  assert.notEqual(parse({ ...incoming, sender: { id: '9007199254740992' } })[0].eventId, first.eventId);
});

test('Meta preserves the final opt-out in a full 1,000-update batch and keeps stable event IDs on retry', () => {
  const batch = envelope(
    ...Array.from({ length: 1000 }, (_, i) => ({
      ...header,
      sender: { id: String(i + 1) },
      message: { mid: 'm_' + i, text: i === 999 ? 'stop' : 'hello' },
    })),
  );
  const parsed = parseMetaEvents(batch, accountId, timestamp);
  const repeated = parseMetaEvents(batch, accountId, timestamp + 60000);
  assert.equal(parsed.length, 1000);
  assert.equal(parsed.at(-1)?.text, 'stop');
  assert.deepEqual(repeated, parsed);
});

test('Meta edits and deletions are separate events and never authorize a fresh message', () => {
  const edit = { mid: item.mid, text: 'reschedule', num_edit: '1' };
  const events = parse(
    incoming,
    { ...header, message_edit: edit },
    { ...header, message_edit: { ...edit, num_edit: 2 } },
    { ...incoming, message: { ...item, is_deleted: true } },
  );
  assert.deepEqual(
    events.map((x) => x.kind),
    ['new', 'edit', 'edit', 'delete'],
  );
  assert.equal(new Set(events.map((x) => x.eventId)).size, 4);
  assert(events.every((x) => x.id === item.mid));
  assert.equal(events.at(-1)?.text, '');
});

test('Meta heart, emoji replacement and unreact keep the target and original event time', () => {
  const mid = 'our_prompt';
  const heart = { ...header, reaction: { mid, action: 'react', reaction: 'love' } };
  const other = { ...header, timestamp: timestamp + 10, reaction: { mid, action: 'react', emoji: '👍' } };
  const withdrawal = { ...header, timestamp: timestamp + 20, reaction: { mid, action: 'unreact' } };
  const events = parse(withdrawal, heart, other, withdrawal);
  assert.equal(events.length, 3);
  assert(events.every((x) => x.kind === 'reaction' && x.replyTo === mid && x.id === x.eventId));
  assert.deepEqual(
    events.map((x) => [x.text, x.removed]),
    [
      ['❤️', false],
      ['👍', false],
      ['❤️', true],
    ],
  );
  assert.equal(events.at(-1)?.at, new Date(timestamp + 20).toISOString());
});

test('Meta excludes foreign senders, groups, echoes, self tests, receipts, handovers and media-only updates', () => {
  for (const bad of [
    { object: 'page', entry: envelope(incoming).entry },
    { object: 'instagram', entry: [{ id: '123', messaging: [incoming] }] },
    { object: 'instagram', entry: [{ id: accountId, standby: [incoming] }] },
    { object: 'instagram', entry: [{ id: accountId, changes: [{ field: 'comments', value: incoming }] }] },
  ])
    assert.deepEqual(parseMetaEvents(bad, accountId, timestamp), []);
  const unsupported = [
    { ...incoming, sender: { id: accountId } },
    { ...incoming, recipient: { id: '123' } },
    { ...incoming, recipient: [{ id: accountId }, { id: '123' }] },
    { ...incoming, sender: { id: Number(senderId) } },
    { ...incoming, is_group: true },
    { ...incoming, group: true },
    { ...incoming, thread_type: 'GROUP_CHAT' },
    { ...incoming, recipient: { id: accountId, type: 'group' } },
    { ...incoming, group_id: '123' },
    { ...incoming, is_echo: true },
    { ...incoming, message_edit: item },
    { ...incoming, message: { mid: 'm', attachments: [{ type: 'audio', payload: { url: 'ignored' } }] } },
    { ...incoming, message: { mid: 'm', quick_reply: { payload: 'send' } } },
    { ...header, reaction: { action: 'react', mid: 'm' } },
    { ...header, read: { mid: 'm' } },
    { ...header, postback: { payload: 'stop' } },
    { ...incoming, message: { ...item, admin_text: 'handoff' } },
    ...['is_echo', 'is_self', 'is_self_reply', 'is_replay', 'is_unsupported', 'is_group'].map((flag) => ({
      ...incoming,
      message: { ...item, [flag]: true },
    })),
  ];
  assert.deepEqual(parse(...unsupported), []);
  assert.equal(parse(...unsupported, incoming).length, 1);
});

test('Maybe later postbacks stay silent and cannot open a private message window', () => {
  const later = { ...header, postback: { mid: 'offer', title: 'Maybe later', payload: 'HUGO_SETUP_LATER' } };
  assert.deepEqual(parse(later, later), []);
  assert.deepEqual(parse(later, incoming), parse(incoming));
});

test('Meta ignores invalid event times and keeps the original timestamp on a delayed stop', () => {
  for (const bad of [
    undefined,
    NaN,
    0,
    timestamp + 61_000,
    timestamp - 36 * 3600_000 - 1,
    'yesterday',
    timestamp / 1000,
  ])
    assert.deepEqual(parse({ ...incoming, timestamp: bad }), []);
  const past = timestamp - 30 * 3600_000;
  assert.equal(
    parse({ ...incoming, timestamp: past, message: { ...item, text: 'stop' } })[0].at,
    new Date(past).toISOString(),
  );
});

function isolate(t: TestContext) {
  const original = process.env;
  process.env = { NODE_ENV: 'test', APPROVED_SCOPE: 'bot', META_VERIFY_TOKEN: verifyToken };
  t.after(() => {
    process.env = original;
  });
  t.mock.method(globalThis, 'fetch', async () => assert.fail('No outbound requests during webhook checks'));
}

test('Meta GET answers only the exact challenge before activation and never caches the handshake', async (t) => {
  isolate(t);
  const { GET } = await import('../src/app/api/meta/route');
  const check = (q: string) => GET(new Request(endpoint + '?' + q));
  const query = 'hub.mode=subscribe&hub.challenge=00123456&hub.verify_token=' + verifyToken;
  const ok = check(query);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '00123456');
  assert.match(ok.headers.get('Cache-Control')!, /no-store/);
  assert.match(ok.headers.get('Content-Type')!, /^text\/plain/);
  for (const bad of [
    query.replace('subscribe', 'unsubscribe'),
    query + '&hub.challenge=7',
    query.replace(verifyToken, secret),
    query.replace('00123456', 'script'),
  ]) {
    const response = check(bad);
    assert.equal(response.status, 403);
    assert.equal(await response.text(), '');
  }
  process.env.META_APP_SECRET = verifyToken;
  assert.equal(check(query).status, 503);
  process.env.META_APP_SECRET = secret;
  process.env.META_IG_ACCESS_TOKEN = verifyToken;
  assert.equal(check(query).status, 503);
  delete process.env.META_VERIFY_TOKEN;
  assert.equal(check(query).status, 503);
});

test('Meta POST authenticates raw bytes before parsing and fails closed if a live worker cannot accept the batch', async (t) => {
  isolate(t);
  const { POST } = await import('../src/app/api/meta/route');
  const post = async (body: string, sig = signature(body)) => {
    const req = new Request(endpoint, {
      method: 'POST',
      headers: { 'x-hub-signature-256': sig, 'content-type': 'application/json' },
      body,
    });
    const res = await POST(req);
    assert.equal(await res.text(), '');
    return res.status;
  };
  const raw = JSON.stringify(envelope({ ...incoming, timestamp: Date.now() }));
  assert.equal(await post(raw), 503);
  Object.assign(process.env, {
    META_APP_SECRET: secret,
    META_IG_ACCOUNT_ID: accountId,
    IGBOT_DIRECT_MESSAGES: '1',
    HUGO_CLOUD: '1',
  });
  assert.equal(await post(raw, ''), 401);
  assert.equal(await post('broken', signature(raw)), 401);
  assert.equal(await post('broken'), 400);
  assert.equal(await post(raw + ' ', signature(raw)), 401);
  assert.equal(
    await post(JSON.stringify(envelope({ ...header, timestamp: Date.now(), read: { mid: '1' } }))),
    200,
  );
  assert.equal(await post(raw), 503);
  assert.equal(await post('x'.repeat(4 * 1024 * 1024 + 1)), 413);
});
