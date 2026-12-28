// Signed DMs through the real queue. Graph, Unipile and the waitlist are offline fixtures.
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { POST } from '../src/app/api/meta/route';
import { mac, open } from '../src/server/config';
import { controlDb, db, owner, transaction, type Thread } from '../src/server/db';
import { deliverNext } from '../src/server/deliver';
import { checkedMetaFormQuestion, clearMetaFormAttempt } from '../src/server/form-flow';
import type { BotReply } from '../src/server/group-bot';
import { metaBinding } from '../src/server/meta-config';
import { processNext, type Client } from '../src/server/process';
import type { FormTransport } from '../src/server/waitlist';

test('signed Meta DM questions survive missing Graph history, submission still requires it', async (t) => {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    !/^\/[\w-]+_test$/.test(url.pathname)
  )
    throw Error('Use a local test database ending in _test');
  const schema = 'meta_forms_' + randomBytes(10).toString('hex');
  url.searchParams.set('options', '-c search_path=' + schema);
  const secret = randomBytes(32).toString('hex');
  const account = '17841400000000001';
  let peer = '9007199254740993';
  const token = randomBytes(32).toString('hex');
  process.env = {
    NODE_ENV: 'test',
    APPROVED_SCOPE: 'bot',
    DATABASE_URL: url.href,
    APP_SECRET: randomBytes(32).toString('hex'),
    BOT_HANDLE: 'hugothedog.co',
    IGBOT_DIRECT_MESSAGES: '1',
    META_DM_MODE: 'active',
    META_LOGIN: 'unified',
    META_IG_ACCOUNT_ID: account,
    META_IG_APP_ID: '100001',
    META_IG_ACCESS_TOKEN: token,
    META_APP_SECRET: secret,
    META_VERIFY_TOKEN: randomBytes(32).toString('hex'),
    HUGO_WEB_ENABLED: '1',
    HUGO_BIG_WAY_STORES: '5065',
  };
  await db().query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    try {
      await db().query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await Promise.all([db().end(), controlDb().end()]);
    }
  });
  assert.equal((await db().query('SELECT current_schema() AS name')).rows[0].name, schema);
  await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  await db().query(`UPDATE organizer SET active=true,account_id='fixture',self_id='fixture-self',
    bot_handle='hugothedog.co',enabled_at=now()-interval '5 seconds',bot_direct_since=now()-interval '5 seconds'`);
  await db().query(
    `UPDATE organizer SET meta_dm_key=$1,meta_dm_since=now()-interval '5 seconds',
    meta_credential=$2,meta_checked_at=now()`,
    [metaBinding(await owner()), mac('meta-credential', token)],
  );

  const replies: string[] = [];
  const reads: URL[] = [];
  const message = (id: string, text: string, self: boolean) => ({
    id,
    message: text,
    created_time: new Date().toISOString(),
    from: { id: self ? account : peer },
    to: { data: [{ id: self ? peer : account }] },
  });
  const transcript: ReturnType<typeof message>[] = [];
  let haveHistory = false;
  const submissions: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
    const dest = new URL(input);
    assert.equal(dest.origin, 'https://graph.facebook.com');
    if (init.method === 'GET') {
      reads.push(dest);
      if (dest.pathname.endsWith('/conversations')) {
        const chat = (id: string, user: string) => ({
          id,
          participants: { data: [{ id: account }, { id: user }] },
        });
        return Response.json({
          data: [chat('other', '7001'), ...(haveHistory ? [chat('correct', peer)] : [])],
        });
      }
      assert.equal(dest.pathname, '/v27.0/correct');
      return Response.json({ id: 'correct', messages: { data: [...transcript].reverse() } });
    }
    assert.equal(init.method, 'POST');
    assert.equal(dest.pathname, '/v27.0/' + account + '/messages');
    const body = JSON.parse(String(init.body));
    assert.equal(body.recipient.id, peer);
    assert.equal(body.reply_to, undefined);
    if (body.sender_action) return Response.json({ recipient_id: peer });
    replies.push(body.message.text);
    transcript.push(message('out-' + replies.length, body.message.text, true));
    return Response.json({ recipient_id: peer, message_id: 'out-' + replies.length });
  });
  const browser: FormTransport = {
    async inspectSnappy() {
      return { fingerprint: 'fixture' };
    },
    async submitSnappy(_url, _street, _fingerprint, values, _consent, beforeFill) {
      assert(beforeFill && (await beforeFill()));
      submissions.push(values);
      return 'confirmed';
    },
  };
  const forbidden = async () => assert.fail('Unexpected Unipile request');
  const api: Client = {
    account: forbidden,
    chat: forbidden,
    chats: forbidden,
    messages: forbidden,
    reactions: forbidden,
    send: forbidden,
  };
  async function receive(mid: string, text: string) {
    transcript.push(message(mid, text, false));
    const messaging = [
      { sender: { id: peer }, recipient: { id: account }, timestamp: Date.now(), message: { mid, text } },
    ];
    const body = JSON.stringify({ object: 'instagram', entry: [{ id: account, messaging }] });
    const signature = createHmac('sha256', secret).update(body).digest('hex');
    const response = await POST(
      new Request('https://bot.example/api/meta', {
        method: 'POST',
        body,
        headers: { 'x-hub-signature-256': 'sha256=' + signature },
      }),
    );
    assert.equal(response.status, 200);
    assert(await processNext(api, undefined, browser));
  }
  async function deliver() {
    assert(await deliverNext(api, undefined, browser));
    assert.equal(await deliverNext(api, undefined, browser), false);
  }
  await receive('schedule', 'remind me in 10 minutes to stretch');
  await deliver();
  await receive('start', 'Can you book a table at bigway for me');
  await deliver();
  assert.equal(replies[1], 'Which Big Way location?');
  await receive('place', 'Coquitlam');
  await transaction(async (c) => {
    const thread = (await c.query<Thread>('SELECT * FROM threads')).rows[0];
    const pending = (await c.query("SELECT reply_body FROM deliveries WHERE plan_id='place'")).rows[0];
    const { form, text } = open<BotReply>(thread.id, pending.reply_body);
    assert(form && !form.submit);
    const accepts = () => checkedMetaFormQuestion(c, thread, 'place', form, text);
    assert(await accepts());
    assert.equal(await clearMetaFormAttempt(c, thread, 'place', form), false);
    assert.equal(await clearMetaFormAttempt(c, thread, 'place', { ...form, submit: true }), false);
    assert.equal(await checkedMetaFormQuestion(c, thread, 'place', form, 'changed'), false);
    assert.equal(await checkedMetaFormQuestion(c, thread, 'place', { ...form, submit: true }, text), false);
    assert.equal(
      await checkedMetaFormQuestion(c, thread, 'place', { ...form, sender: 'other' }, text),
      false,
    );
    await c.query('SAVEPOINT revoke');
    await c.query("UPDATE message_marks SET digest=NULL WHERE message_id='start'");
    assert.equal(await accepts(), false);
    await c.query('ROLLBACK TO SAVEPOINT revoke');
    await c.query("DELETE FROM message_marks WHERE message_id='place'");
    assert.equal(await accepts(), false);
    await c.query('ROLLBACK TO SAVEPOINT revoke');
  });
  await deliver();
  assert.match(replies[2], /Coquitlam.*name.*mobile number.*party size\?/);
  await receive('check', 'Yo u there');
  await deliver();
  assert.match(replies[3], /I.m here.*Coquitlam.*name.*mobile number.*party size\?/);
  await db().query("UPDATE deliveries SET due_at=now() WHERE kind='chat_reminder'");
  await deliver();
  assert.match(replies[4], /stretch/i);
  await receive('check2', 'hugo u there');
  await deliver();
  assert.match(replies[5], /I.m here.*Coquitlam.*name.*mobile number.*party size\?/);
  assert.equal(reads.length, 0);
  assert.equal(submissions.length, 0);
  await receive('details', 'Casey Vale, +16045550123, 3');
  await transaction(async (c) => {
    const thread = (await c.query<Thread>('SELECT * FROM threads')).rows[0];
    const pending = (await c.query("SELECT reply_body FROM deliveries WHERE plan_id='details'")).rows[0];
    const { form } = open<BotReply>(thread.id, pending.reply_body);
    assert(form?.submit);
    assert.equal(await clearMetaFormAttempt(c, thread, 'place', form), false);
    assert.equal(await clearMetaFormAttempt(c, thread, 'details', { ...form, id: 'stale' }), false);
    assert.equal((await c.query('SELECT 1 FROM bot_actions')).rowCount, 1);
  });
  await deliver();
  assert.equal(reads.length, 1);
  assert.equal(submissions.length, 0);
  assert.match(replies[6], /couldn’t verify.*didn’t submit/i);
  assert.equal((await db().query('SELECT 1 FROM bot_actions')).rowCount, 0);
  assert.doesNotMatch(replies.join(' '), /Casey Vale|16045550123|you.re on the waitlist/i);

  // Another peer. Unified Login may ignore user_id and return several chats.
  await db().query('DELETE FROM bot_provider_calls');
  peer = '9007199254740994';
  haveHistory = true;
  replies.length = transcript.length = reads.length = 0;
  await receive('new-request', 'book Big Way Coquitlam for two');
  await deliver();
  assert.match(replies[0], /Coquitlam.*name.*mobile number\?/);
  assert.equal(reads.length, 0);
  await receive('new-details', 'Casey Vale, +16045550123');
  await deliver();
  assert.equal(reads.length, 2);
  assert.equal(reads[0].searchParams.get('user_id'), peer);
  assert.equal(reads[0].searchParams.get('platform'), 'instagram');
  assert.equal(reads[0].searchParams.get('fields'), 'id,participants');
  assert.equal(reads[1].pathname, '/v27.0/correct');
  assert.deepEqual(submissions, [{ name: 'Casey Vale', phone: '+16045550123', partySize: '2' }]);
  assert.match(replies[1], /on the waitlist.*Coquitlam.*for 2/i);
  assert.doesNotMatch(replies.join(' '), /Casey Vale|16045550123/);
});
