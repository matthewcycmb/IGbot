import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import {
  receiptEmailAvailable,
  sendReceiptCode,
  sendReceiptMail,
  sendPracticeMail,
} from '../src/server/receipt-email';

const address = 'customer@example.org';
const self = 'pilot@example.org';
const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const message = {
  subject: 'Café 2 – 予約 at 3pm 🐶',
  text: 'Appointment\nTomorrow at 3pm',
  id: '_'.repeat(43),
  image,
};
const real = { ...message, to: address };
const sender = {
  HUGO_RECEIPT_EMAIL: 'resend',
  HUGO_RECEIPT_FROM: 'receipts@hugo.example.org',
  HUGO_RESEND_API_KEY: 're_' + 'a'.repeat(32),
};
const account = {
  id: 'ca_gmail',
  user_id: 'operator',
  toolkit: { slug: 'gmail' },
  status: 'ACTIVE',
  is_disabled: false,
  experimental: { account_type: 'PRIVATE' },
};
const profile = { status: 200, data: { emailAddress: self } };
const sent = { id: randomUUID() };
const mail = 'https://gmail.googleapis.com/gmail/v1/users/me';
const proxy = 'https://backend.composio.dev/api/v3/tools/execute/proxy';
function setup(t: TestContext, respond: (i: number) => unknown) {
  const env = process.env;
  process.env = {
    NODE_ENV: 'test',
    ...sender,
    COMPOSIO_API_KEY: 'test-private',
    IGBOT_COMPOSIO_USER_ID: account.user_id,
    IGBOT_GMAIL_ACCOUNT_ID: account.id,
  };
  t.after(() => {
    process.env = env;
  });
  const calls: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(new Request(input, init));
    const result = respond(calls.length - 1);
    if (result instanceof Error) throw result;
    return result instanceof Response ? result : Response.json(result);
  });
  return calls;
}
test('only an explicit dedicated sender can issue a PIN or deliver a customer receipt', async (t) => {
  const calls = setup(t, () => ({ id: randomUUID() }));
  assert(receiptEmailAvailable());
  for (const config of [
    { HUGO_RECEIPT_EMAIL: 'gmail' },
    { HUGO_RECEIPT_EMAIL: '' },
    { HUGO_RECEIPT_FROM: '' },
    { HUGO_RECEIPT_FROM: self + '\r\nBcc: ' + address },
    { HUGO_RESEND_API_KEY: '' },
    { HUGO_RESEND_API_KEY: 'another-provider' },
  ]) {
    Object.assign(process.env, sender, config);
    assert(!receiptEmailAvailable());
    assert(!(await sendReceiptCode(address, '012345')));
    assert(!(await sendReceiptMail(real)));
  }
  assert.equal(calls.length, 0);
});
test('Resend PIN and confirmation use separate idempotency keys, one recipient and a local PNG', async (t) => {
  const calls = setup(t, () => ({ id: randomUUID() }));
  assert(await sendReceiptCode(address, '001543'));
  assert(await sendReceiptMail(real));
  assert.equal(calls.length, 2);
  for (const req of calls) {
    assert.equal(req.url, 'https://api.resend.com/emails');
    assert.equal(req.method, 'POST');
    assert.equal(req.redirect, 'error');
    assert.equal(req.cache, 'no-store');
    assert.equal(req.headers.get('Authorization'), 'Bearer ' + sender.HUGO_RESEND_API_KEY);
    assert(!req.headers.get('Idempotency-Key')!.includes('001543'));
    assert.equal(req.headers.get('x-api-key'), null);
  }
  const pin = await calls[0].json();
  assert.match(pin.subject, /\b001543\b/);
  assert.match(pin.text, /\b001543\b/);
  assert.deepEqual(pin.to, [address]);
  assert(!pin.attachments);
  assert.equal(calls[1].headers.get('Idempotency-Key'), 'hugo-confirmation/' + message.id);
  assert.deepEqual(await calls[1].json(), {
    from: sender.HUGO_RECEIPT_FROM,
    to: [address],
    subject: message.subject,
    text: message.text,
    attachments: [{ filename: 'hugo-confirmation.png', content: image.toString('base64') }],
  });
});
test('no injected recipients, extra fields, oversized files or malformed input reach a provider', async (t) => {
  const calls = setup(t, () => ({ id: randomUUID() }));
  for (const code of ['', '12345', '1234567', '123456\n', 'abcdef'])
    assert(!(await sendReceiptCode(address, code)));
  for (const to of [address + ',' + self, 'invalid', address + '\r\nBcc: ' + self]) {
    assert(!(await sendReceiptCode(to, '123456')));
    assert(!(await sendReceiptMail({ ...real, to })));
  }
  for (const proposal of [
    { subject: 'ok\nBcc: ' + self },
    { cc: self },
    { text: '' },
    { id: message.id + 'x' },
    { image: Buffer.from('foreign') },
    { image: Buffer.alloc(5 * 1024 * 1024 + 1) },
  ]) {
    assert(!(await sendReceiptMail({ ...real, ...proposal })));
    assert(!(await sendPracticeMail({ ...message, ...proposal })));
  }
  assert(!(await sendPracticeMail(real)));
  assert.equal(calls.length, 0);
});
test('errors and uncertain receipts cause no resend or fallback to Gmail', async (t) => {
  const responses = [
    new Error('socket lost'),
    new Response('login'),
    Response.json({ id: randomUUID() }, { status: 429 }),
    { id: randomUUID(), error: 'bad' },
    { id: 'bad' },
    {},
  ];
  const calls = setup(t, (i) => responses[i]);
  for (const _ of responses) assert(!(await sendReceiptMail(real)));
  assert.equal(calls.length, responses.length);
  assert(calls.every((req) => req.url === 'https://api.resend.com/emails'));
});
test('practice reads only its connected Gmail profile and sends the PNG solely to that mailbox', async (t) => {
  const calls = setup(t, (i) => [account, profile, sent][i]);
  assert(receiptEmailAvailable());
  assert(await sendPracticeMail(message));
  assert.equal(calls.length, 3);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, 'https://backend.composio.dev/api/v3/connected_accounts/' + account.id);
  for (const req of calls.slice(0, 2)) {
    assert.equal(req.redirect, 'error');
    assert.equal(req.cache, 'no-store');
    assert.equal(req.headers.get('x-api-key'), 'test-private');
    assert.equal(req.headers.get('Authorization'), null);
  }
  const context = { user_id: account.user_id, connected_account_id: account.id };
  assert.equal(calls[1].url, proxy);
  assert.deepEqual(await calls[1].json(), { ...context, method: 'GET', endpoint: mail + '/profile' });
  assert.equal(calls[2].url, 'https://api.resend.com/emails');
  const body = await calls[2].json();
  assert.deepEqual(body.to, [self]);
  assert.equal(body.from, sender.HUGO_RECEIPT_FROM);
  assert.equal(body.subject, '[Hugo practice] ' + message.subject);
  assert.equal(body.attachments[0].content, image.toString('base64'));
  delete process.env.HUGO_RECEIPT_EMAIL;
  assert(!(await sendPracticeMail(message)));
  assert.equal(calls.length, 3);
});
test('shared, disabled, changed, mismatched and ambiguous Gmail connections fail closed', async (t) => {
  let next: unknown[] = [];
  const calls = setup(t, () => next.shift());
  for (const invalid of [
    { ...account, id: 'ca_other' },
    { ...account, user_id: 'another' },
    { ...account, toolkit: { slug: 'drive' } },
    { ...account, experimental: { account_type: 'SHARED' } },
    { ...account, is_disabled: true },
    { ...account, auth_config: { is_disabled: true } },
  ]) {
    next = [invalid, profile, sent];
    assert(!(await sendPracticeMail(message)));
    assert.equal(next.length, 2);
  }
  for (const bad of [
    { status: 200, data: { emailAddress: self + ',' + address } },
    { ...profile, status: 403 },
    { ...profile, successful: false },
  ]) {
    next = [account, bad, sent];
    assert(!(await sendPracticeMail(message)));
    assert.equal(next.length, 1);
  }
  for (const result of [new Error('lost'), { ...sent, error: 'bad' }, { id: 'invalid' }]) {
    const before = calls.length;
    next = [account, profile, result];
    assert(!(await sendPracticeMail(message)));
    assert.equal(calls.length, before + 3);
  }
});
test('connector revocation during the profile lookup prevents submission', async (t) => {
  const calls = setup(t, (i) => {
    if (i === 1) delete process.env.IGBOT_GMAIL_ACCOUNT_ID;
    return [account, profile, sent][i];
  });
  assert(!(await sendPracticeMail(message)));
  assert.equal(calls.length, 2);
});
