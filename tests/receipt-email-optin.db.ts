import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { before, after, test, type TestContext } from 'node:test';
import { mac, token } from '../src/server/config';
import { db, controlDb, transaction } from '../src/server/db';
import { readPreferences, verifiedReceiptEmail } from '../src/server/personal-setup';
import {
  beginReceiptCode,
  consumeReceiptCode,
  deliveredReceiptCode,
  pendingReceiptCode,
} from '../src/server/receipt-email-optin';
import { POST } from '../src/app/api/hugo-connect/route';

const schema = 'receipt_optin_' + randomBytes(12).toString('hex');
const origin = 'https://bot.example';
let created = false;
before(async () => {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !/^\/[\w-]+_test$/.test(url.pathname)
  )
    throw Error('Use a local PostgreSQL test database ending in _test');
  url.searchParams.set('options', '-c search_path=' + schema);
  process.env = {
    NODE_ENV: 'test',
    DATABASE_URL: url.href,
    HUGO_CLOUD: '0',
    APP_SECRET: token(),
    APP_ORIGIN: origin,
    APPROVED_SCOPE: 'bot',
    IGBOT_DIRECT_MESSAGES: '1',
    HUGO_PERSONAL_SETUP: '1',
    META_DM_MODE: 'active',
    HUGO_RECEIPT_EMAIL: 'resend',
    HUGO_RECEIPT_FROM: 'receipts@hugo.example.org',
    HUGO_RESEND_API_KEY: 're_' + 'a'.repeat(32),
  };
  const check = (
    await db().query("SELECT current_database() AS name, current_setting('search_path') AS path")
  ).rows[0];
  assert.equal(check.name, url.pathname.slice(1));
  assert.equal(check.path, schema);
  await db().query('CREATE SCHEMA ' + schema);
  created = true;
  await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
});
after(async () => {
  try {
    if (created) await db().query('DROP SCHEMA ' + schema + ' CASCADE');
  } finally {
    await Promise.all([db().end(), controlDb().end()]);
  }
});

async function setup(verified = true) {
  const actor = token(),
    chat = 'meta:' + token(),
    id = token(),
    browser = mac('setup-session', id),
    tag = mac('setup-tab', browser);
  await db().query(
    "INSERT INTO threads(id,name,is_group,selected,stopped,bot_approved,direct_peer) VALUES($1,'Private',false,true,false,true,'peer')",
    [chat],
  );
  await db().query(
    "INSERT INTO bot_setup_sessions(actor_key,chat_id,browser_key,verified,expires_at) VALUES($1,$2,$3,$4,now()+interval '10 minutes')",
    [actor, chat, browser, verified],
  );
  const post = async (action: string, data: object = {}) => {
    const response = await POST(
      new Request(origin + '/api/hugo-connect', {
        method: 'POST',
        headers: { origin, cookie: '__Host-hugo-setup=' + id, 'content-type': 'application/json' },
        body: JSON.stringify({ tag, action, ...data }),
      }),
    );
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    return { status: response.status, ...(await response.json()) };
  };
  const save = (email: string) =>
    post('save', { email, name: 'Rae', phone: '', calendar: false, area: 'Coquitlam' });
  const address = async () => verifiedReceiptEmail(await readPreferences(db(), actor));
  return { post, save, actor, browser, address };
}

function mail(t: TestContext, delivered = true) {
  const codes: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(request.url, 'https://api.resend.com/emails');
    assert.equal(request.method, 'POST');
    const payload = await request.json();
    assert.equal(payload.to.length, 1);
    assert.match(payload.to[0], /@example\.org$/);
    const code = /\b\d{6}\b/.exec(payload.subject)?.[0];
    assert.ok(code);
    assert.doesNotMatch(JSON.stringify(payload), /Coquitlam|Rae/);
    codes.push(code);
    return Response.json({ id: randomUUID() }, { status: delivered ? 200 : 400 });
  });
  return codes;
}

test('a receipt address needs private pairing and an explicit, single-use opt-in for that exact address', async (t) => {
  const codes = mail(t);
  const a = await setup(),
    b = await setup(false);
  const email = 'booking@example.org',
    changed = 'changed@example.org';
  assert.equal((await b.post('sendReceiptCode', { email })).state, 'expired');
  assert.equal((await a.save(email)).receipts, 'off');
  assert.equal(
    (
      await a.post('save', {
        name: '',
        area: '',
        phone: '',
        calendar: false,
        email,
        emailReceiptOptIn: { address: email, verifiedAt: new Date().toISOString() },
      })
    ).status,
    400,
  );
  assert.equal((await a.post('sendReceiptCode', { email: changed })).status, 409);
  assert.equal(codes.length, 0);
  assert.equal(await a.address(), undefined);
  const sends = await Promise.all([
    a.post('sendReceiptCode', { email }),
    a.post('sendReceiptCode', { email }),
  ]);
  assert.deepEqual(sends.map((r) => r.status).sort(), [200, 429]);
  const second = await setup();
  await second.save(email);
  assert.equal((await second.post('sendReceiptCode', { email })).status, 429);
  assert.equal(codes.length, 1);
  const [code] = codes;
  assert.equal((await a.post('status')).receipts, 'pending');
  assert.equal(await a.address(), undefined);
  assert(!sends.some((r) => Object.hasOwn(r, 'code')));
  assert.equal((await a.post('verifyReceiptCode', { code, email: changed })).status, 400);
  const replies = await Promise.all([
    a.post('verifyReceiptCode', { code, email }),
    a.post('verifyReceiptCode', { code, email }),
  ]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 400]);
  assert.equal((await a.post('status')).receipts, 'enabled');
  assert.equal(await a.address(), email);
  assert.equal((await a.save(email)).receipts, 'enabled');
  assert.equal((await a.save(changed)).receipts, 'off');
  assert.equal((await a.post('sendReceiptCode', { email: changed })).status, 429);
  assert.equal((await a.save(email)).receipts, 'off');
  assert.equal(await a.address(), undefined);
  assert.equal((await a.post('verifyReceiptCode', { code, email })).status, 400);
  assert.equal(codes.length, 1);
});

test('opt-out survives future saves and remains accessible with sending disabled', async (t) => {
  const codes = mail(t),
    a = await setup();
  const email = 'unsubscribe@example.org';
  await a.save(email);
  assert.equal((await a.post('sendReceiptCode', { email })).receipts, 'pending');
  assert.equal((await a.post('verifyReceiptCode', { email, code: codes[0] })).receipts, 'enabled');
  const sender = process.env.HUGO_RECEIPT_EMAIL!;
  process.env.HUGO_RECEIPT_EMAIL = 'off';
  t.after(() => {
    process.env.HUGO_RECEIPT_EMAIL = sender;
  });
  assert.equal((await a.post('disableReceipts')).receipts, 'off');
  assert.equal((await a.save(email)).receipts, 'off');
  assert.equal(await a.address(), undefined);
});

test('a failed delivery, expired code, changed browser and five guesses never authorize mail', async (t) => {
  const codes = mail(t, false);
  const a = await setup(),
    email = 'undelivered@example.org';
  await a.save(email);
  assert.equal((await a.post('sendReceiptCode', { email })).status, 503);
  assert.equal((await a.post('status')).receipts, 'off');
  assert.equal((await a.post('verifyReceiptCode', { email, code: codes[0] })).status, 400);
  const b = await setup();
  await b.save('second@example.org');
  const p = (await readPreferences(db(), b.actor))!;
  await transaction(async (c) => {
    const ticket = (await beginReceiptCode(c, b.actor, b.browser, p))!;
    assert(ticket);
    assert.equal(await deliveredReceiptCode(c, b.browser, { ...p, revision: token() }, ticket), false);
    assert(await deliveredReceiptCode(c, b.browser, p, ticket));
    assert.equal(await consumeReceiptCode(c, token(), p, ticket.code), false);
    const wrong = ticket.code === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) assert.equal(await consumeReceiptCode(c, b.browser, p, wrong), false);
    assert.equal(await pendingReceiptCode(c, b.browser, p), false);
    assert.equal(await consumeReceiptCode(c, b.browser, p, ticket.code), false);
    const updated = { ...p, email: 'expired@example.org', revision: token() };
    const fresh = (await beginReceiptCode(c, token(), b.browser, updated))!;
    assert(await deliveredReceiptCode(c, b.browser, updated, fresh));
    await c.query("UPDATE bot_live_handoffs SET expires_at=clock_timestamp()-interval '1 second'");
    assert.equal(await consumeReceiptCode(c, b.browser, updated, fresh.code), false);
  });
  assert.equal(await b.address(), undefined);
});

test('hourly verification budgets survive a new setup and apply across aliases of one mailbox', async (t) => {
  const now = Date.now();
  let elapsed = 0;
  t.mock.method(Date, 'now', () => now + elapsed);
  const actor = token();
  const reserve = (who: string, email: string) =>
    transaction((c) => beginReceiptCode(c, who, token(), { email, revision: token() }));
  for (let i = 0; i < 5; ++i) {
    assert(await reserve(actor, 'different-' + i + '@example.org'));
    elapsed += 61_000;
  }
  assert.equal(await reserve(actor, 'another@example.org'), undefined);
  elapsed += 3_600_000;
  assert(await reserve(actor, 'another@example.org'));

  // Advance only the mocked recipient's cooldown, leaving the hourly bucket intact.
  const address = 'aliases@example.org';
  for (let i = 0; i < 5; ++i) {
    assert(await reserve(token(), 'aliases+' + i + '@example.org'));
    await db().query(
      "UPDATE bot_receipt_mail_limits SET last_sent=clock_timestamp()-interval '61 seconds' WHERE bucket=$1",
      [mac('mail-limit:code', address)],
    );
  }
  assert.equal(await reserve(token(), address), undefined);
});
