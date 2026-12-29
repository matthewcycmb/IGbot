// Real Meta transport, setup handler and outbox. Only Graph and Resend are simulated.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test, type TestContext } from 'node:test';
import { POST } from '../src/app/api/hugo-connect/route';
import { deliverConfirmation, queueConfirmation, recoverConfirmations } from '../src/server/booking-receipts';
import { mac, seal, token } from '../src/server/config';
import { controlDb, db, owner, transaction, type Thread } from '../src/server/db';
import { metaBinding, metaChatId } from '../src/server/meta-config';
import { readPreferences, savePreferences, setupTurn } from '../src/server/personal-setup';

const schema = 'proactive_receipt_' + randomBytes(12).toString('hex');
const origin = 'https://bot.example';
const account = '17841400000000001';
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
  const access = token();
  process.env = {
    NODE_ENV: 'test',
    DATABASE_URL: url.href,
    APP_SECRET: token(),
    APP_ORIGIN: origin,
    APPROVED_SCOPE: 'bot',
    BOT_HANDLE: 'hugothedog.co',
    IGBOT_DIRECT_MESSAGES: '1',
    META_DM_MODE: 'active',
    META_LOGIN: 'unified',
    META_IG_ACCOUNT_ID: account,
    META_IG_APP_ID: '100001',
    META_IG_ACCESS_TOKEN: access,
    META_APP_SECRET: token(),
    META_VERIFY_TOKEN: token(),
    HUGO_PERSONAL_SETUP: '1',
    HUGO_RECEIPT_EMAIL: 'resend',
    HUGO_RECEIPT_FROM: 'receipts@hugo.example.org',
    HUGO_RESEND_API_KEY: 're_' + 'a'.repeat(32),
  };
  await db().query('CREATE SCHEMA ' + schema);
  created = true;
  assert.equal((await db().query('SELECT current_schema() AS name')).rows[0].name, schema);
  await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  await db().query(`UPDATE organizer SET active=true, account_id='fixture',self_id='fixture-self',
    bot_handle='hugothedog.co',enabled_at=now()-interval '1 hour',bot_direct_since=now()-interval '1 hour'`);
  await db().query(
    "UPDATE organizer SET meta_dm_key=$1,meta_dm_since=now()-interval '1 hour', meta_credential=$2,meta_checked_at=now()",
    [metaBinding(await owner()), mac('meta-credential', access)],
  );
});
after(async () => {
  try {
    if (created) await db().query('DROP SCHEMA ' + schema + ' CASCADE');
  } finally {
    await Promise.all([db().end(), controlDb().end()]);
  }
});

async function fixture(t: TestContext, peer: string, afterPhoto?: () => Promise<void>) {
  const chat = metaChatId(account, peer);
  const actor = mac('reservation-actor', peer);
  const email = 'user' + peer + '@example.org';
  const {
    rows: [thread],
  } = await db().query<Thread>(
    `INSERT INTO threads(id,name,is_group,selected,bot_approved,direct_peer,meta_recipient,started_at)
      VALUES($1,'Private',false,true,true,$2,$3,now()-interval '1 hour') RETURNING *`,
    [chat, mac('participant', JSON.stringify([chat, peer])), seal(chat, peer)],
  );
  await db().query('INSERT INTO bot_meta_windows(chat_id,inbound_at) VALUES($1,clock_timestamp())', [chat]);
  const deliveries: string[] = [];
  const invitations: string[] = [];
  const emails: string[] = [];
  const codes: string[] = [];
  // next/og loads its embedded WebAssembly module from a local data URL once.
  const localFetch = globalThis.fetch;
  let inlineAssets = 0;
  const network = t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && input.startsWith('data:application/octet-stream;base64,')) {
      inlineAssets++;
      return localFetch(input, init);
    }
    const req = new Request(input, init);
    assert.equal(req.method, 'POST');
    const body = await req.json();
    if (req.url === 'https://api.resend.com/emails') {
      assert.deepEqual(body.to, [email]);
      assert.equal(body.from, process.env.HUGO_RECEIPT_FROM);
      if (body.attachments) {
        assert.equal(body.attachments[0].filename, 'hugo-confirmation.png');
        assert.match(body.subject, /Big Way.*waitlist confirmation/i);
        emails.push(body.text);
        deliveries.push('receipt');
      } else {
        const code = /\b\d{6}\b/.exec(body.subject)?.[0];
        assert(code);
        assert.doesNotMatch(body.text, /Big Way|Coquitlam/i);
        codes.push(code);
        deliveries.push('code');
      }
      return Response.json({ id: randomUUID() });
    }
    assert.equal(req.url, 'https://graph.facebook.com/v27.0/' + account + '/messages');
    assert.equal(body.recipient.id, peer);
    if (body.message.attachment?.type === 'image') {
      assert.match(body.message.attachment.payload.url, /\/api\/hugo-confirmation\/[\w-]{43}\.png$/);
      deliveries.push('photo');
      await afterPhoto?.();
    } else if (
      body.message.text ===
      'Want this receipt by email too? Finish verifying your email on the setup page you already opened.'
    ) {
      deliveries.push('finish');
    } else {
      const text = body.message.text;
      assert.match(text, /receipt.*email|email.*receipt/is);
      const link = /https:\/\/bot\.example\/connect#([\w-]{43})\b/.exec(text);
      assert(link);
      invitations.push(link[1]);
      deliveries.push('invite');
    }
    return Response.json({ recipient_id: peer, message_id: 'sent-' + deliveries.length });
  });
  // Transport errors are caught by the worker. An unexpected destination or
  // malformed body must still fail the test even if no message was accepted.
  t.after(() => assert.equal(network.mock.callCount() - inlineAssets, deliveries.length));

  async function booking(source: string, partySize: number) {
    const id = await transaction((c) =>
      queueConfirmation(c, chat, peer, source, {
        kind: 'snappy',
        storeId: 5065,
        practice: false,
        partySize,
        confirmedAt: new Date().toISOString(),
      }),
    );
    assert(id);
    await Promise.all([deliverConfirmation(id), deliverConfirmation(id)]);
    return id;
  }
  let cookie = '',
    tag = '';
  async function post(action: string, values: object = {}) {
    const res = await POST(
      new Request(origin + '/api/hugo-connect', {
        method: 'POST',
        headers: { origin, cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...(tag ? { tag } : {}), ...values }),
      }),
    );
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie')!.split(';')[0];
    const body = await res.json();
    if (body.tag) tag = body.tag;
    return { status: res.status, ...body };
  }
  async function pair() {
    const start = await post('begin', { token: invitations[0] });
    assert.equal(start.state, 'pending');
    assert.equal(start.receiptPending, true);
    assert.equal((await post('saveReceiptEmail', { email })).status, 403);
    const text = 'link ' + start.code;
    await transaction((c) => setupTurn(c, thread, token(), text, async () => true));
    assert.equal((await post('status')).state, 'pending');
    const result = await transaction((c) => setupTurn(c, thread, actor, text, async () => true));
    assert.match(result?.text ?? '', /verified/i);
    const profile = await post('status');
    assert.equal(profile.state, 'ready');
    assert.equal(profile.receiptPending, true);
    assert.equal((await post('saveReceiptEmail', { email })).receiptPending, true);
    assert.equal((await post('sendReceiptCode', { email })).receipts, 'pending');
    assert.equal(codes.length, 1);
  }
  const verify = () => post('verifyReceiptCode', { email, code: codes[0] });
  return { actor, chat, thread, email, booking, deliveries, emails, pair, post, verify };
}

test('a first receipt initiates its own private setup and verification releases exactly that receipt once', async (t) => {
  const f = await fixture(t, '9007199254740993');
  await db().query('UPDATE threads SET setup_offered=true WHERE id=$1', [f.chat]);
  await transaction((c) =>
    savePreferences(c, f.actor, { name: 'Rae', area: 'Coquitlam', email: 'unverified@example.org' }),
  );
  const id = await f.booking('first', 4);
  assert.deepEqual(f.deliveries, ['photo', 'invite']);
  // The photo URL has expired before setup completes. Regenerate the verified
  // receipt for email without resending a photo or opening a new invitation.
  await db().query(
    `UPDATE bot_booking_receipts SET created_at=now()-interval '12 minutes',
    image=NULL,image_key=NULL,image_until=NULL WHERE id=$1`,
    [id],
  );
  await Promise.all([recoverConfirmations(), deliverConfirmation(id)]);
  await f.pair();
  assert.deepEqual(f.deliveries, ['photo', 'invite', 'code']);
  const profile = await readPreferences(db(), f.actor);
  assert.equal(profile?.name, 'Rae');
  assert.equal(profile?.area, 'Coquitlam');
  assert.equal(profile?.email, f.email);
  const verified = await Promise.all([f.verify(), f.verify()]);
  assert.deepEqual(verified.map((r) => r.status).sort(), [200, 400]);
  assert.equal((await f.post('status')).receipts, 'enabled');
  assert.deepEqual(f.deliveries, ['photo', 'invite', 'code', 'receipt']);
  assert.match(f.emails[0], /Coquitlam[\s\S]*Party of 4/);
  await Promise.all([recoverConfirmations(), deliverConfirmation(id)]);
  await f.booking('next', 3);
  assert.deepEqual(f.deliveries.slice(4).sort(), ['photo', 'receipt']);
  assert.match(f.emails[1], /Party of 3/);
  assert.equal((await f.post('disableReceipts')).receipts, 'off');
  await f.booking('opted-out', 2);
  assert.deepEqual(f.deliveries.slice(6), ['photo']);
});

test('a stale receipt cannot be released by an email code even when the user finishes verification', async (t) => {
  const f = await fixture(t, '9007199254740994');
  const id = await f.booking('older', 4);
  assert.deepEqual(f.deliveries, ['photo', 'invite']);
  await f.pair();
  await db().query("UPDATE bot_booking_receipts SET created_at=now()-interval '31 minutes' WHERE id=$1", [
    id,
  ]);
  assert.notEqual((await f.post('status')).receiptPending, true);
  assert.equal((await f.verify()).receipts, 'enabled');
  await Promise.all([deliverConfirmation(id), recoverConfirmations()]);
  assert.deepEqual(f.deliveries, ['photo', 'invite', 'code']);
});

test('ignoring an invitation or declining it cannot create repeated prompts or release an email', async (t) => {
  const f = await fixture(t, '9007199254740995');
  await f.booking('first', 4);
  await f.booking('ignored', 3);
  const thread = (await db().query<Thread>('SELECT * FROM threads WHERE id=$1', [f.chat])).rows[0];
  await transaction((c) => setupTurn(c, thread, f.actor, 'maybe later', async () => true));
  await f.booking('declined', 2);
  assert.deepEqual(f.deliveries, ['photo', 'invite', 'photo', 'photo']);
});

test('a Meta cooldown after the photo defers only the invitation and recovery sends it once', async (t) => {
  const f = await fixture(t, '9007199254740996', async () => {
    // Another send trips the provider cooldown while the photo is in flight.
    const held = await db()
      .query(`INSERT INTO bot_provider_calls(account_key,route,status,completed_at,retry_at)
      SELECT account_key,route,429,now(),now()+interval '30 seconds' FROM bot_provider_calls
      WHERE NOT held AND completed_at IS NULL ORDER BY id DESC LIMIT 1`);
    assert.equal(held.rowCount, 1);
  });
  const id = await f.booking('delayed', 2);
  assert.deepEqual(f.deliveries, ['photo']);
  assert.ok((await db().query('SELECT 1 FROM bot_provider_calls WHERE held')).rowCount);
  await db().query('UPDATE bot_provider_calls SET retry_at=NULL WHERE status=429');
  await db().query("UPDATE bot_booking_receipts SET created_at=now()-interval '12 seconds' WHERE id=$1", [
    id,
  ]);
  await Promise.all([recoverConfirmations(), recoverConfirmations()]);
  assert.deepEqual(f.deliveries, ['photo', 'invite']);
  await deliverConfirmation(id);
  assert.deepEqual(f.deliveries, ['photo', 'invite']);
  await f.pair();
  assert.equal((await f.verify()).receipts, 'enabled');
  assert.deepEqual(f.deliveries, ['photo', 'invite', 'code', 'receipt']);
});

test('an already paired setup page receives the pending receipt without a second link', async (t) => {
  const f = await fixture(t, '9007199254740997');
  const welcome = await transaction((c) => setupTurn(c, f.thread, f.actor, 'hi', async () => true));
  assert(welcome?.setupToken);
  const start = await f.post('begin', { token: welcome.setupToken });
  assert.equal(start.state, 'pending');
  await transaction((c) => setupTurn(c, f.thread, f.actor, 'link ' + start.code, async () => true));
  const before = await f.post('status');
  assert.equal(before.state, 'ready');
  assert.notEqual(before.receiptPending, true);
  await f.booking('in-progress', 2);
  assert.deepEqual(f.deliveries, ['photo', 'finish']);
  const after = await f.post('status');
  assert.equal(after.state, 'ready');
  assert.equal(after.receiptPending, true);
  assert.equal(after.tag, before.tag);
});
