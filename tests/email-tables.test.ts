import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { bind, createActionProvider, type ActionRequest } from '../src/server/action-provider';
import { createEmailTables, reservationSubject } from '../src/server/email-tables';

const input: ActionRequest = {
  id: 'table-1',
  kind: 'restaurant',
  request: 'Kosoo, Robson · 4 people · 2090-05-03 at 19:00',
};
const account = {
  id: 'ca_gmail',
  user_id: 'pilot',
  toolkit: { slug: 'gmail' },
  status: 'ACTIVE',
  is_disabled: false,
  experimental: { account_type: 'PRIVATE' },
  auth_config: { is_disabled: false },
};
const send = { status: 200, data: { id: '1c978a1b3f', threadId: 'thread', labelIds: ['SENT'] } };
const pending = { status: 'pending', reference: 'gmail-' + send.data.id };
const now = Date.parse('2090-05-01T19:00:00-07:00');

function setup(t: TestContext, respond?: (n: number) => Response) {
  const original = process.env;
  process.env = {
    NODE_ENV: 'test',
    IGBOT_TABLE_EMAIL: '1',
    COMPOSIO_API_KEY: 'local-only-key',
    IGBOT_COMPOSIO_USER_ID: 'pilot',
    IGBOT_GMAIL_ACCOUNT_ID: 'ca_gmail',
  };
  t.after(() => {
    process.env = original;
  });
  t.mock.method(Date, 'now', () => now);
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (respond) return respond(calls.length);
    return Response.json(calls.length === 1 ? account : send);
  });
  return calls;
}

test('only the enabled operator account and listed Vancouver locations can supply email quotes', async (t) => {
  const calls = setup(t);
  for (const key of [
    'COMPOSIO_API_KEY',
    'IGBOT_COMPOSIO_USER_ID',
    'IGBOT_GMAIL_ACCOUNT_ID',
    'IGBOT_TABLE_EMAIL',
  ]) {
    const saved = process.env[key]!;
    delete process.env[key];
    assert.equal(createEmailTables(bind, input.request), undefined);
    process.env[key] = saved;
  }
  const api = createEmailTables(bind)!;
  assert.equal(createActionProvider('restaurant', input.request)?.channel, 'venue-email');
  assert.equal(createActionProvider('flight', input.request, 'venue-email'), undefined);
  for (const request of [
    '',
    'Kosoo, Robson',
    ' ' + input.request,
    input.request + ' · special requests',
    input.request + '\nBcc: bad@example.invalid',
    input.request.replace('Robson', 'Toronto'),
    input.request.replace('Kosoo', 'Kosoo alternate@example.invalid'),
    input.request.replace('Kosoo, Robson', "Johnny's on Oak, Vancouver"),
    input.request.replace('2090', '2000'),
    input.request.replace('05-03', '02-30'),
    input.request.replace('19:00', '24:07'),
    input.request.replace('4 people', '9 people'),
    input.request.replace('4 people', '0 people'),
    input.request.replace('4 people', '4 guests'),
  ]) {
    assert.equal(createEmailTables(bind, request), undefined);
    await assert.rejects(api.quote({ ...input, request }));
  }
  await assert.rejects(api.quote({ ...input, kind: 'purchase' }));
  assert.deepEqual(calls, []);
});

test('exact signed review matches one fixed Gmail message and sends only once, with no reservation claim', async (t) => {
  const calls = setup(t);
  const api = createEmailTables(bind, input.request)!;
  const quote = await api.quote(input);
  assert.equal(quote.provider, 'venue-email');
  assert.equal(quote.total, '0.00');
  assert.equal(quote.currency, 'CAD');
  assert.equal(Date.parse(quote.expiresAt), now + 300000);
  assert.match(quote.terms, /one reservation request.*Gmail.*sender address.*separate monitoring checkbox/);
  assert.equal(calls.length, 0);
  const subject = reservationSubject(input);
  assert.match(subject, /^Table for 4 on 2090-05-03 at 19:00 \[Hugo [A-F0-9]{12}\]$/);
  assert.notEqual(subject, reservationSubject({ ...input, id: 'table-2' }));
  const [result, duplicate] = await Promise.all([api.commit(input, quote), api.commit(input, quote)]);
  assert.deepEqual(result, pending);
  assert.notEqual(duplicate.status, 'confirmed');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://backend.composio.dev/api/v3/connected_accounts/ca_gmail');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[1].url, 'https://backend.composio.dev/api/v3/tools/execute/proxy');
  assert.equal(calls[1].init.method, 'POST');
  for (const { init } of calls) {
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(new Headers(init.headers).get('x-api-key'), 'local-only-key');
    assert(init.signal);
  }
  const args = JSON.parse(String(calls[1].init.body));
  assert.deepEqual(args, {
    connected_account_id: 'ca_gmail',
    user_id: 'pilot',
    method: 'POST',
    endpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    body: { raw: args.body.raw },
  });
  const mime = Buffer.from(args.body.raw, 'base64url').toString();
  const [headers, encoded] = mime.split('\r\n\r\n');
  const body = Buffer.from(encoded, 'base64').toString();
  assert.equal(headers.split('\r\n')[0], 'To: info@kosoorestaurant.ca');
  assert.equal(headers.split('\r\n')[1], 'Subject: ' + subject);
  assert.doesNotMatch(headers, /^(?:from|cc|bcc|reply-to|sender|date):/im);
  assert.match(
    body,
    /for 4 at Kosoo Robson \(1128 Robson Street, Vancouver\) on 2090-05-03 at 19:00 Vancouver time/,
  );
  assert.match(body, /no deposit.*booking fee.*other charge/);
  assert.match(body, /plain text without a signature or quoted text.*Confirmed 2090-05-03 19:00 for 4$/);
  assert.equal(quote.summary, 'To: info@kosoorestaurant.ca · Subject: ' + subject + ' · Message: ' + body);
  assert.doesNotMatch(JSON.stringify(quote), /ca_gmail|local-only-key|table-1/);
  assert.deepEqual(await api.status(input, quote, pending.reference), pending);
  assert.deepEqual(await api.status(input, quote), { status: 'unknown' });
  assert.equal(calls.length, 2);
});

test('binding rejects changed destinations, consent text, request, keys, account and operator before HTTP', async (t) => {
  const calls = setup(t);
  const api = createEmailTables(bind, input.request)!;
  const quote = await api.quote(input);
  for (const edit of [
    { summary: quote.summary.replace('info@kosoorestaurant.ca', 'other@example.invalid') },
    { terms: 'Send without approval' },
    { total: '1.00' },
    { provider: 'phone' as const },
    { test: true },
    { expiresAt: new Date(now + 86400000).toISOString() },
  ])
    assert.deepEqual(await api.commit(input, { ...quote, ...edit }), { status: 'failed' });
  assert.deepEqual(await api.commit({ ...input, id: 'other' }, quote), { status: 'failed' });
  assert.deepEqual(
    await api.commit({ ...input, request: input.request.replace('4 people', '8 people') }, quote),
    { status: 'failed' },
  );
  for (const key of ['COMPOSIO_API_KEY', 'IGBOT_COMPOSIO_USER_ID', 'IGBOT_GMAIL_ACCOUNT_ID']) {
    const saved = process.env[key]!;
    process.env[key] = saved + '2';
    assert.deepEqual(await api.commit(input, quote), { status: 'failed' });
    assert.deepEqual(await createEmailTables(bind)!.commit(input, quote), { status: 'failed' });
    process.env[key] = saved;
  }
  process.env.IGBOT_TABLE_EMAIL = '0';
  assert.deepEqual(await api.commit(input, quote), { status: 'failed' });
  assert.equal(calls.length, 0);
});

test('venue lead time applies at request and immediately before sending', async (t) => {
  let clock = now;
  const calls = setup(t, () => {
    clock += 1000;
    return Response.json(account);
  });
  t.mock.method(Date, 'now', () => clock);
  const longLead = { ...input, request: input.request.replace('Kosoo, Robson', 'Sun Bo Kong, Vancouver') };
  const api = createEmailTables(bind, longLead.request)!;
  const quote = await api.quote(longLead);
  assert.deepEqual(await api.commit(longLead, quote), { status: 'failed' });
  assert.equal(calls.length, 1);
  assert.equal(createEmailTables(bind, longLead.request), undefined);
  assert.equal(
    createEmailTables(
      bind,
      input.request
        .replace('Kosoo, Robson', 'Luppolo, Vancouver')
        .replace('05-03', '05-01')
        .replace('19:00', '20:00'),
    ),
    undefined,
  );
});

test('a disabled, foreign, shared or disconnected Gmail account cannot send', async (t) => {
  let patch: object = {};
  const calls = setup(t, () => Response.json({ ...account, ...patch }));
  for (const mismatch of [
    { id: 'ca_other' },
    { user_id: 'operator' },
    { toolkit: { slug: 'googlecalendar' } },
    { status: 'EXPIRED' },
    { is_disabled: true },
    { auth_config: { is_disabled: true } },
    { experimental: { account_type: 'SHARED' } },
  ]) {
    patch = mismatch;
    const api = createEmailTables(bind)!;
    assert.deepEqual(await api.commit(input, await api.quote(input)), { status: 'failed' });
  }
  assert(calls.every(({ init }) => init.method === 'GET'));
});

test('a lost, malformed or draft-only result never confirms a table and never triggers automatic retries', async (t) => {
  let result: unknown;
  const calls = setup(t, (n) => {
    if (n % 2) return Response.json(account);
    if (!result) throw Error('secret upstream error');
    return Response.json(result);
  });
  for (const invalid of [
    undefined,
    { status: 200, data: {} },
    { status: 202, data: send.data },
    { ...send, successful: false },
    { ...send, error: 'not sent' },
    { ...send, data: { id: 'bad/id' } },
    { ...send, data: { id: 'abc', labelIds: ['DRAFT'] } },
  ]) {
    result = invalid;
    const before = calls.length;
    const api = createEmailTables(bind)!;
    const quote = await api.quote(input);
    assert.deepEqual(await api.commit(input, quote), { status: 'unknown' });
    assert.deepEqual(await api.commit(input, quote), { status: 'unknown' });
    assert.equal(calls.length, before + 2);
  }
});

test('monitoring needs a matching signed review, Gmail ID, explicit time and freshly verified account', async (t) => {
  const calls = setup(t, () => Response.json({ ...account, user_id: 'not-owner' }));
  const api = createEmailTables(bind)!;
  const quote = await api.quote(input);
  for (const consent of [undefined, 0, -1, NaN, now + 60000]) {
    assert.deepEqual(await api.status(input, quote, pending.reference, consent), pending);
  }
  for (const invalid of [undefined, 'other-id', 'gmail-', 'gmail-../read']) {
    assert.deepEqual(await api.status(input, quote, invalid, now), { status: 'unknown' });
  }
  assert.deepEqual(await api.status(input, { ...quote, summary: 'changed' }, pending.reference, now), {
    status: 'unknown',
  });
  assert.equal(calls.length, 0);
  assert.deepEqual(await api.status(input, quote, pending.reference, now), pending);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'GET');
});

test('after separate consent the adapter checks only the authorized Gmail message and its thread', async (t) => {
  const message = {
    id: send.data.id,
    threadId: 'af01',
    internalDate: String(now - 1000),
    labelIds: ['SENT'],
    payload: {
      headers: [
        { name: 'From', value: 'pilot@example.invalid' },
        { name: 'To', value: 'info@kosoorestaurant.ca' },
        { name: 'Message-ID', value: '<sent@example.invalid>' },
        { name: 'Subject', value: reservationSubject(input) },
      ],
    },
  };
  const calls = setup(t, (n) =>
    Response.json(
      n === 1
        ? account
        : {
            status: 200,
            data: n === 2 ? message : { id: message.threadId, messages: [message] },
          },
    ),
  );
  const api = createEmailTables(bind)!;
  const quote = await api.quote(input);
  assert.deepEqual(await api.status(input, quote, pending.reference, now - 2000), pending);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, 'https://backend.composio.dev/api/v3/connected_accounts/ca_gmail');
  assert.deepEqual(
    calls.slice(1).map(({ init }) => JSON.parse(String(init.body))),
    ['messages/' + send.data.id + '?format=metadata', 'threads/' + message.threadId + '?format=full'].map(
      (path) => ({
        connected_account_id: 'ca_gmail',
        user_id: 'pilot',
        method: 'GET',
        endpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/' + path,
      }),
    ),
  );
});

test('commit and reply monitoring both stop on an account switch during the live owner check', async (t) => {
  const calls = setup(t, () => {
    process.env.IGBOT_GMAIL_ACCOUNT_ID = 'ca_changed';
    return Response.json(account);
  });
  const api = createEmailTables(bind)!;
  const quote = await api.quote(input);
  assert.deepEqual(await api.commit(input, quote), { status: 'failed' });
  process.env.IGBOT_GMAIL_ACCOUNT_ID = 'ca_gmail';
  assert.deepEqual(await api.status(input, quote, pending.reference, now), pending);
  assert.equal(calls.length, 2);
  assert(calls.every(({ init }) => init.method === 'GET'));
});
