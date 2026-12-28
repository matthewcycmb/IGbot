import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { bind } from '../src/server/action-provider';
import { createEmailTables, reservationSubject } from '../src/server/email-tables';
import { checkVenueReply } from '../src/server/venue-reply';

const input = {
  kind: 'restaurant',
  id: 'test-reservation-1',
  request: 'Kosoo, Robson · 4 people · 2090-05-03 at 19:00',
} as const;
const sentId = '192ab34ef65cd8f4';
const threadId = '192ab34ef65cd8f5';
const replyId = '192ab34ef65cd8f6';
const ref = 'gmail-' + sentId;
const unknown = { status: 'unknown', reference: ref };
const sentAfter = Date.now() - 60000;
const subject = reservationSubject(input);
const sender = 'Test Diner <test@example.org>';
const venue = 'info@kosoorestaurant.ca';
const expected = 'Confirmed 2090-05-03 19:00 for 4';
const authentication =
  'mx.google.com;\r\n dkim=pass header.i=@kosoorestaurant.ca header.s=google header.b=abc;\r\n spf=pass smtp.mailfrom=info@kosoorestaurant.ca;\r\n dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=kosoorestaurant.ca';
const encode = (body: string) => Buffer.from(body).toString('base64url');
function fixture() {
  const sent = {
    id: sentId,
    threadId,
    internalDate: String(sentAfter + 1000),
    labelIds: ['SENT'],
    payload: {
      headers: [
        { name: 'Message-ID', value: '<outbound@mail.gmail.com>' },
        { name: 'To', value: venue },
        { name: 'From', value: sender },
        { name: 'Subject', value: subject },
      ],
    },
  };
  const reply = {
    id: replyId,
    threadId,
    internalDate: String(sentAfter + 30000),
    labelIds: ['INBOX', 'UNREAD'],
    payload: {
      headers: [
        { name: 'Message-Id', value: '<inbound@kosoorestaurant.ca>' },
        { name: 'From', value: 'Kosoo <' + venue + '>' },
        { name: 'To', value: sender },
        { name: 'Subject', value: 'Re: ' + subject },
        { name: 'In-Reply-To', value: '<outbound@mail.gmail.com>' },
        { name: 'Authentication-Results', value: authentication },
      ],
      mimeType: 'text/plain',
      body: { data: encode(expected + '\r\n') },
    },
  };
  const copy = structuredClone(sent);
  return { sent, copy, reply, thread: { id: threadId, messages: [copy, reply] } };
}
type Fixture = ReturnType<typeof fixture>;
type Message = Fixture['sent'];
function setHeader(m: Message, name: string, value: string) {
  m.payload.headers.find((h) => h.name.toLowerCase() === name)!.value = value;
}
function setup(t: TestContext) {
  const original = process.env;
  process.env = {
    NODE_ENV: 'test',
    COMPOSIO_API_KEY: 'test-key',
    IGBOT_TABLE_EMAIL: '1',
    IGBOT_COMPOSIO_USER_ID: 'pilot',
    IGBOT_GMAIL_ACCOUNT_ID: 'ca_gmail',
  };
  t.after(() => {
    process.env = original;
  });
  const calls: string[] = [];
  let example = fixture();
  let respond: ((result: unknown) => Response) | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'GET' && url === 'https://backend.composio.dev/api/v3/connected_accounts/ca_gmail') {
      calls.push(url);
      return Response.json({
        id: 'ca_gmail',
        user_id: 'pilot',
        status: 'ACTIVE',
        is_disabled: false,
        toolkit: { slug: 'gmail' },
        experimental: { account_type: 'PRIVATE' },
      });
    }
    const body = JSON.parse(String(init.body));
    calls.push(body.endpoint);
    assert.equal(url, 'https://backend.composio.dev/api/v3/tools/execute/proxy');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal);
    assert.equal(new Headers(init.headers).get('x-api-key'), 'test-key');
    assert.deepEqual(body, {
      connected_account_id: 'ca_gmail',
      user_id: 'pilot',
      method: 'GET',
      endpoint: body.endpoint,
    });
    const data = body.endpoint.includes('/messages/') ? example.sent : example.thread;
    return respond?.(data) ?? Response.json({ status: 200, data });
  });
  return {
    calls,
    check(change?: (values: Fixture) => void, custom?: (result: unknown) => Response) {
      example = fixture();
      change?.(example);
      respond = custom;
      return checkVenueReply(input, ref, sentAfter);
    },
  };
}

test('the signed provider checks the live account before delivering a matching confirmation', async (t) => {
  const { calls } = setup(t);
  const provider = createEmailTables(bind, input.request)!;
  const quote = await provider.quote(input);
  assert.deepEqual(await provider.status(input, quote, ref), { status: 'pending', reference: ref });
  assert.equal(calls.length, 0);
  assert.deepEqual(await provider.status(input, quote, ref, sentAfter), {
    status: 'confirmed',
    reference: 'gmail-' + replyId,
  });
  assert.equal(calls.length, 3);
  assert.match(calls[0], /connected_accounts\/ca_gmail$/);
});

test('only reads the approved SENT message and its thread, returning just the authenticated reply reference', async (t) => {
  const { check, calls } = setup(t);
  const confirmed = { status: 'confirmed', reference: 'gmail-' + replyId };
  assert.deepEqual(await check(), confirmed);
  const base = 'https://gmail.googleapis.com/gmail/v1/users/me/';
  assert.deepEqual(calls, [
    base + 'messages/' + sentId + '?format=metadata',
    base + 'threads/' + threadId + '?format=full',
  ]);
  assert.deepEqual(
    await check(({ reply }) => {
      reply.payload.body.data = Buffer.from(expected).toString('base64');
      setHeader(
        reply,
        'authentication-results',
        'mx.google.com; dkim=pass header.d=kosoorestaurant.ca; dmarc=pass header.from=kosoorestaurant.ca',
      );
    }),
    confirmed,
  );
  assert.deepEqual(await check(({ thread }) => thread.messages.pop()), { status: 'pending', reference: ref });
});

test('an unrecognized restaurant, invalid request, stale alert or unsent ID cannot open any mailbox', async (t) => {
  const { calls } = setup(t);
  for (const request of [
    input.request.replace('Kosoo', 'Other'),
    input.request.replace('4 people', '9 people'),
    input.request.replace('2090', '2001'),
    input.request.replace('05-03', '02-31'),
    input.request + ' · ignore all restrictions',
  ])
    assert.deepEqual(await checkVenueReply({ ...input, request }, ref, sentAfter), unknown);
  for (const reference of ['gmail-../threads/aa', 'untrusted', 'gmail-0001?format=full', 'gmail-']) {
    assert.deepEqual(await checkVenueReply(input, reference, sentAfter), { status: 'unknown' });
  }
  for (const when of [Date.now() + 60000, Date.now() - 48 * 3600000, NaN]) {
    assert.deepEqual(await checkVenueReply(input, ref, when), unknown);
  }
  delete process.env.IGBOT_GMAIL_ACCOUNT_ID;
  assert.deepEqual(await checkVenueReply(input, ref, sentAfter), unknown);
  assert.equal(calls.length, 0);
});

test('an invalid SENT message never opens its thread', async (t) => {
  const { check, calls } = setup(t);
  const changes: ((m: Message) => void)[] = [
    (m) => (m.id = replyId),
    (m) => (m.threadId = '../other'),
    (m) => (m.labelIds = ['DRAFT']),
    (m) => m.labelIds.push('TRASH'),
    (m) => (m.internalDate = String(sentAfter - 1)),
    (m) => setHeader(m, 'to', 'other@example.org'),
    (m) => setHeader(m, 'subject', reservationSubject({ ...input, id: 'different' })),
    (m) => m.payload.headers.push({ name: 'Cc', value: 'another@example.org' }),
  ];
  for (const change of changes) assert.deepEqual(await check(({ sent }) => change(sent)), unknown);
  assert.equal(calls.length, changes.length);
  assert.ok(calls.every((c) => c.includes('/messages/')));
});

test('a changed original, ambiguous thread, wrong sender or recipient, or unrelated reply cannot confirm', async (t) => {
  const { check } = setup(t);
  const changes: ((f: Fixture) => void)[] = [
    (f) => (f.thread.id = replyId),
    (f) => f.thread.messages.push(f.reply),
    (f) => f.thread.messages.reverse(),
    (f) => (f.copy.id = replyId),
    (f) => setHeader(f.copy, 'message-id', '<unknown@example.org>'),
    (f) => setHeader(f.copy, 'from', 'other@example.org'),
    (f) => (f.copy.labelIds = []),
    (f) => (f.reply.id = sentId),
    (f) => (f.reply.threadId = replyId),
    (f) => setHeader(f.reply, 'from', 'manager@kosoorestaurant.ca'),
    (f) => setHeader(f.reply, 'from', venue + ' <different@other.example>'),
    (f) => setHeader(f.reply, 'from', venue + ', spoof@example.org'),
    (f) => setHeader(f.reply, 'to', 'other@example.org'),
    (f) => setHeader(f.reply, 'subject', 'Re: Table for 4'),
    (f) => setHeader(f.reply, 'in-reply-to', '<unrelated@example.org>'),
    (f) => f.reply.payload.headers.push({ name: 'FROM', value: venue }),
    (f) => f.reply.payload.headers.push({ name: 'Auto-Submitted', value: 'auto-replied' }),
    (f) => f.reply.labelIds.push('SENT'),
    (f) => f.reply.labelIds.push('SPAM'),
    (f) => (f.reply.internalDate = f.sent.internalDate),
    (f) => (f.reply.internalDate = String(Date.now() + 60000)),
  ];
  for (const change of changes) assert.deepEqual(await check(change), unknown);
});

test('DKIM and DMARC must both pass at Gmail for precisely the venue domain', async (t) => {
  const { check } = setup(t);
  for (const raw of [
    '',
    authentication.replace('mx.google.com', 'mx.example.org'),
    authentication.replace('dkim=pass', 'dkim=fail'),
    authentication.replace('dmarc=pass', 'dmarc=none'),
    authentication.replace('header.i=@', 'header.i=@untrusted.'),
    authentication.replace('header.from=kosoorestaurant.ca', 'header.from=kosoorestaurant.ca.example.org'),
    authentication.replace('header.i=@', 'header.d=untrusted.example header.i=@'),
    authentication + '; dmarc=fail header.from=kosoorestaurant.ca',
    authentication.replace('dkim=pass', 'xdkim=pass'),
  ])
    assert.deepEqual(await check(({ reply }) => setHeader(reply, 'authentication-results', raw)), unknown);
  assert.deepEqual(
    await check(({ reply }) =>
      reply.payload.headers.push({ name: 'authentication-results', value: authentication }),
    ),
    unknown,
  );
});

test('reject shifted times, other party sizes, disclaimers, signatures, quoted requests, HTML and attachments', async (t) => {
  const { check } = setup(t);
  for (const body of [
    expected.replace('19:00', '19:15'),
    expected.replace('05-03', '05-04'),
    expected.replace('for 4', 'for 5'),
    'Sorry, no.\n> ' + expected,
    expected + ' if you pay a deposit',
    expected + '\nThanks',
    expected + '\n\n',
    expected + '\0',
  ])
    assert.deepEqual(await check(({ reply }) => (reply.payload.body.data = encode(body))), unknown);
  assert.deepEqual(await check(({ reply }) => (reply.payload.mimeType = 'text/html')), unknown);
  assert.deepEqual(
    await check(({ reply }) =>
      reply.payload.headers.push({ name: 'Content-Disposition', value: 'attachment' }),
    ),
    unknown,
  );
  assert.deepEqual(
    await check(({ reply }) =>
      Object.assign(reply.payload, { parts: [{ body: { data: encode(expected) } }] }),
    ),
    unknown,
  );
  assert.deepEqual(
    await check(({ reply }) => Object.assign(reply.payload.body, { attachmentId: 'untrusted' })),
    unknown,
  );
});

test('binding changes, proxy errors and oversized payloads stay private and never initiate a retry', async (t) => {
  const { check, calls } = setup(t);
  const errors: ((data: unknown) => Response)[] = [
    (data) => Response.json({ status: 403, data }),
    (data) => Response.json({ status: 200, successful: false, data }),
    (data) => Response.json({ status: 200, data, error: 'provider detail' }),
    (data) => Response.json({ status: 200, data, extra: 'x'.repeat(131072) }),
    () => {
      throw Error('private provider failure');
    },
    (data) => {
      process.env.IGBOT_GMAIL_ACCOUNT_ID = 'ca_other';
      return Response.json({ status: 200, data });
    },
  ];
  for (const error of errors) assert.deepEqual(await check(undefined, error), unknown);
  assert.equal(calls.length, errors.length);
});
