import { mac } from '../src/server/config';
import { metaBinding } from '../src/server/meta-config';
import { strict as assert } from 'node:assert';
import { after, before, test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { controlDb, db, type Thread } from '../src/server/db';
const schema = 'pay_' + randomBytes(12).toString('hex');
let created = false;

before(async () => {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || !/^\/[\w-]+_test$/.test(url.pathname))
    throw new Error('Set TEST_DATABASE_URL to a dedicated database ending in _test');
  url.searchParams.set('options', '-c search_path=' + schema);
  process.env.DATABASE_URL = url.href;
  process.env.APPROVED_SCOPE = 'bot';
  process.env.HUGO_WEB_ENABLED = '1';
  process.env.IGBOT_DIRECT_MESSAGES = '1';
  process.env.APP_SECRET = randomBytes(32).toString('hex');
  const pool = db();
  const {
    rows: [check],
  } = await pool.query("SELECT current_database() AS name, current_setting('search_path') AS path");
  assert.equal(check.name, url.pathname.slice(1));
  assert.equal(check.path, schema);
  await pool.query('CREATE SCHEMA ' + schema);
  created = true;
  await pool.query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
});
after(async () => {
  if (!created) return;
  try {
    await db().query('DROP SCHEMA ' + schema + ' CASCADE');
  } finally {
    await Promise.all([db().end(), controlDb().end()]);
  }
});

import { Resolver } from 'node:dns/promises';
import https, { type RequestOptions } from 'node:https';
import { Readable, Writable } from 'node:stream';
import { claimPayment, invitePayment, paymentRequest, privateCheckout } from '../src/server/private-checkout';
import { practicePayment } from '../src/server/practice-payment';
import { GET as quote, POST as receipt } from '../src/app/practice-pay/[id]/route';
import { POST as approve } from '../src/app/checkout/route';
import { chatVoice } from '../src/server/chat-voice';

test('one private chat, immutable sandbox totals, edit invalidation and a single durable order claim', async (t) => {
  const chat = 'meta:' + 'm'.repeat(43);
  const base = 'https://hugo-instagram.vercel.app';
  Object.assign(process.env, {
    HUGO_WEB_AGENT: '1',
    HUGO_CONCIERGE: '1',
    META_DM_MODE: 'active',
    APP_ORIGIN: base,
    HUGO_LINK_CHECKOUT: '1',
    HUGO_CHECKOUT_TEST_CHAT: chat,
    HUGO_PAYMENT_MODE: 'sandbox',
    META_LOGIN: 'instagram',
    META_IG_ACCOUNT_ID: '123',
    META_IG_APP_ID: '456',
    META_APP_SECRET: 'a'.repeat(36),
    META_VERIFY_TOKEN: 'b'.repeat(36),
    META_IG_ACCESS_TOKEN: 'c'.repeat(36),
    HUGO_PAYMENT_LIVE: '0',
    HUGO_PAYMENT_LIMIT_CENTS: '2500',
    HUGO_PAYMENT_MERCHANTS: JSON.stringify([
      { origin: base, merchant: 'Birch Bistro', prefix: '/practice-pay/', currency: 'CAD', mode: 'sandbox' },
    ]),
    EVERVAULT_TEAM_ID: 'team_practice',
    EVERVAULT_APP_ID: 'app_practice',
    EVERVAULT_API_KEY: 'test'.repeat(8),
    EVERVAULT_CA_CERTIFICATE_ID: randomUUID(),
    BROWSERBASE_PROJECT_ID: randomUUID(),
    BROWSERBASE_API_KEY: 'mock'.repeat(8),
  });
  await db().query(
    "UPDATE organizer SET active=true,account_id='pilot',self_id='self',bot_handle='hugothedog.co',meta_checked_at=now(),bot_direct_since=now()-interval '2 hours',meta_dm_since=now()-interval '2 hours',meta_dm_key='meta'",
  );
  const owner = (await db().query('SELECT * FROM organizer')).rows[0];
  await db().query('UPDATE organizer SET meta_dm_key=$1,meta_credential=$2', [
    metaBinding(owner),
    mac('meta-credential', process.env.META_IG_ACCESS_TOKEN!),
  ]);
  const thread = (
    await db().query<Thread>(
      "INSERT INTO threads(id,name,is_group,selected,bot_approved,direct_peer,meta_recipient,started_at) VALUES ($1,'Checkout',false,true,true,'peer','opaque',now()-interval '1 hour') RETURNING *",
      [chat],
    )
  ).rows[0];
  const m = { text: 'hugo test takeout', at: new Date().toISOString(), senderId: 'peer', id: 'm1' };
  assert(!paymentRequest(m, { ...thread, id: 'meta:' + 'x'.repeat(43) }));
  assert(!paymentRequest(m, { ...thread, is_group: true }));
  const first = paymentRequest(m, thread);
  assert(first?.question);
  const last = { ...m, id: 'reply', senderId: 'owner', text: chatVoice(first.question) };
  const request = paymentRequest({ ...m, id: 'm2', text: '2 veggie tacos' }, thread, last);
  assert(request?.url);
  const url = request.url;
  const id = new URL(url).pathname.split('/').at(-1)!;
  const context = { params: Promise.resolve({ id }) };
  assert.equal(practicePayment(id)?.amount_cents, '1200');
  assert(!practicePayment(id.replace('_2_', '_3_')));
  const html = await (await quote(new Request(url), context)).text();
  t.mock.method(Resolver.prototype, 'resolve4', async (host: string) => {
    assert.equal(host, new URL(base).hostname);
    return ['93.184.216.34'];
  });
  t.mock.method(https, 'request', (target: URL, options: RequestOptions, respond: (r: Readable) => void) => {
    assert.equal(target.href, url);
    assert.equal(options.method, 'GET');
    return new Writable({
      final(done) {
        respond(
          Object.assign(Readable.from([Buffer.from(html)]), {
            statusCode: 200,
            headers: { 'content-type': 'text/html' },
          }),
        );
        done();
      },
    });
  });
  t.mock.method(globalThis, 'fetch', async () => {
    throw Error('No network');
  });
  await db().query("INSERT INTO message_marks(chat_id,message_id,digest) VALUES($1,'m2','signed')", [chat]);
  const reply = await invitePayment(url, thread, 'actor', 'm2');
  const raw = reply.text.split('/checkout#')[1];
  assert.match(reply.text, /\$12\.00 CAD/);
  assert(!(await privateCheckout(raw)));
  await db().query(
    "INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,status) VALUES($1,'m2',1,'reply',now(),'sent')",
    [chat],
  );
  const view = await privateCheckout(raw);
  assert(view && 'amountCents' in view && view.amountCents === 1200);
  assert(!JSON.stringify(view).includes('test'.repeat(8)));
  assert.equal((await db().query('SELECT * FROM bot_web_budget')).rowCount, 0);
  const command = {
    token: raw,
    action: 'approve',
    amountCents: 1200,
    currency: 'CAD',
    card: { number: '4242424242424242', cvc: '123', expMonth: '12', expYear: '2030' },
  };
  const post = (origin: string, data: unknown) =>
    approve(
      new Request(base + '/checkout', {
        method: 'POST',
        headers: { origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      }),
    );
  assert.equal((await post(base, command)).status, 410);
  assert.equal((await post('https://other.shop', { action: 'view', token: raw })).status, 410);
  assert.equal((await post(base, { action: 'view', token: raw })).status, 200);
  await db().query('UPDATE threads SET muted=true WHERE id=$1', [chat]);
  assert(!(await privateCheckout(raw)));
  await db().query('UPDATE threads SET muted=false WHERE id=$1', [chat]);
  await db().query('UPDATE message_marks SET digest=NULL WHERE chat_id=$1', [chat]);
  assert(!(await privateCheckout(raw)));
  await db().query("UPDATE message_marks SET digest='signed' WHERE chat_id=$1", [chat]);
  await db().query(
    "INSERT INTO message_marks(chat_id,message_id,digest,recorded_at) SELECT chat_id,'other','ok',recorded_at FROM message_marks WHERE chat_id=$1 AND message_id='m2'",
    [chat],
  );
  assert(!(await privateCheckout(raw)));
  await db().query("DELETE FROM message_marks WHERE message_id='other'");
  process.env.META_IG_APP_ID = '12345';
  assert(!(await privateCheckout(raw)));
  process.env.META_IG_APP_ID = '456';
  const malformed = {
    ...command.card,
    number: 'ev:Tk9D:' + 'x'.repeat(96),
    cvc: 'ev:Tk9D:' + 'y'.repeat(96),
  };
  assert.equal((await post(base, { ...command, card: malformed })).status, 410);
  assert(await privateCheckout(raw));
  const cipher = (c: string) => 'ev:Tk9D:' + (c.repeat(32) + ':').repeat(3) + '$';
  const card = { ...command.card, number: cipher('a'), cvc: cipher('b') };
  await post(base, { ...command, card, amountCents: 599 });
  assert(!(await privateCheckout(raw)));
  assert.equal((await db().query('SELECT * FROM bot_web_budget')).rowCount, 0);
  const action = randomUUID();
  const claims = await Promise.all(
    Array.from({ length: 6 }, () => claimPayment(action, 'actor', chat, '/practice-pay/' + id)),
  );
  assert.equal(claims.filter(Boolean).length, 1);
  assert(!(await claimPayment(randomUUID(), 'other', chat, '/practice-pay/' + id)));
  const body = new URLSearchParams({
    ...practicePayment(id)!,
    pan: '4242424242424242',
    code: '123',
    month: '12',
    year: '2030',
  });
  const merchant = () =>
    receipt(new Request(url, { method: 'POST', headers: { 'Idempotency-Key': action }, body }), context);
  const verified = await (await merchant()).json();
  assert.equal(verified.amount_cents, 1200);
  assert.equal(verified.status, 'paid');
  assert.deepEqual(verified, await (await merchant()).json());
  body.set('code', '000');
  assert.equal((await merchant()).status, 404);
});

test('directory hints are sealed, one-use across workers, scoped by form and peer, and expire', async () => {
  const { storeDirectoryHint, readDirectoryHint } = await import('../src/server/meta-approval');
  const peer = randomUUID(),
    form = randomUUID(),
    id = 't_' + randomUUID();
  await storeDirectoryHint(peer, form, id, Date.now() + 60_000);
  const key = mac('meta-approval', JSON.stringify([peer, form]));
  const row = (await db().query('SELECT payload FROM bot_live_handoffs WHERE token_key=$1', [key])).rows[0];
  assert(!row.payload.includes(Buffer.from(id)));
  assert.equal(await readDirectoryHint(peer, randomUUID()), undefined);
  assert.equal(await readDirectoryHint(randomUUID(), form), undefined);
  const reads = await Promise.all([readDirectoryHint(peer, form), readDirectoryHint(peer, form)]);
  assert.deepEqual(reads.filter(Boolean), [id]);
  await storeDirectoryHint(peer, form, id, Date.now() - 1000);
  assert.equal(await readDirectoryHint(peer, form), undefined);
});
