// Signed DMs through the real queue. Graph, Unipile and the waitlist are offline fixtures.
import assert from 'node:assert/strict';
import https, { type RequestOptions } from 'node:https';
import { Resolver } from 'node:dns/promises';
import { Readable, Writable } from 'node:stream';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { GET as getPhoto } from '../src/app/api/hugo-confirmation/[file]/route';
import { POST } from '../src/app/api/meta/route';
import { POST as waitlistPost } from '../src/app/waitlist/route';
import { POST as setupPost } from '../src/app/api/hugo-connect/route';
import { POST as livePost } from '../src/app/api/waitlist/live/route';
import { startWaitlist } from '../src/server/waitlist-live';
import { offerWaitlist, takeWaitlist } from '../src/server/snappy-transfer';
import { deliverConfirmation, queueConfirmation, recoverConfirmations } from '../src/server/booking-receipts';
import { mac, open, seal } from '../src/server/config';
import { controlDb, db, owner, transaction, type Thread } from '../src/server/db';
import { deliverNext } from '../src/server/deliver';
import { checkedMetaFormQuestion, clearMetaFormAttempt } from '../src/server/form-flow';
import type { BotReply } from '../src/server/group-bot';
import type { SalonTools } from '../src/server/salon-flow';
import { BrowserCapacityError } from '../src/server/table-browser';
import { metaBinding, metaChatId } from '../src/server/meta-config';
import { withoutPhonePreviews } from '../src/server/meta-routing';
import { savePreferences } from '../src/server/personal-setup';
import { addSalonEvent, salonCalendarOwner } from '../src/server/salon-calendar';
import { history, processNext, type Client } from '../src/server/process';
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
  const photos: string[] = [];
  const checkouts: string[] = [];
  let failPhoto = false;
  function fetchPhoto(link: string) {
    const file = new URL(link).pathname.split('/').at(-1)!;
    return getPhoto(new Request(link), { params: Promise.resolve({ file }) });
  }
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
    if (body.message.attachment?.type === 'image') {
      const link = body.message.attachment.payload.url;
      photos.push(link);
      assert.deepEqual(body.message, { attachment: { type: 'image', payload: { url: link } } });
      assert.equal(new URL(link).origin, process.env.APP_ORIGIN);
      assert.match(link, /^https:\/\/[\w.-]+\/api\/hugo-confirmation\/[\w-]{43}\.png$/);
      // Instagram can fetch the image before acknowledging the POST. Its
      // short-lived token must already be committed and the file accessible.
      assert.equal((await fetchPhoto(link)).status, 200);
      if (failPhoto) throw Error('Lost photo acknowledgement');
      return Response.json({ recipient_id: peer, message_id: 'photo-' + photos.length });
    }
    if (body.message.attachment?.payload?.buttons?.[0]?.title === 'Pay securely') {
      const payload = body.message.attachment.payload;
      assert.equal(payload.template_type, 'button');
      assert.equal(payload.buttons.length, 1);
      assert.equal(payload.buttons[0].type, 'web_url');
      checkouts.push(payload.buttons[0].url);
      body.message.text = payload.text;
    }
    replies.push(body.message.text);
    transcript.push(message('out-' + replies.length, body.message.text, true));
    return Response.json({ recipient_id: peer, message_id: 'out-' + replies.length });
  });
  let browser: FormTransport = {
    async inspectSnappy() {
      return { fingerprint: 'fixture', waiting: 0 };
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
  process.env.APP_ORIGIN = 'https://bot.example';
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
  assert.equal((await db().query('SELECT 1 FROM bot_booking_receipts')).rowCount, 0);
  delete process.env.APP_ORIGIN;

  await t.test(
    'Big Way checks a different phone against only the requester’s own saved number',
    async (tc) => {
      const env = process.env;
      process.env = { ...env, HUGO_PERSONAL_SETUP: '1' };
      tc.after(() => {
        process.env = env;
        submissions.length = 0;
      });
      for (const mode of ['matching', 'confirm', 'no profile', 'change', 'cancel', 'altered prompt']) {
        await tc.test(mode, async () => {
          await db().query('DELETE FROM bot_provider_calls');
          peer = String(BigInt(peer) + 100n);
          haveHistory = true;
          replies.length = transcript.length = reads.length = submissions.length = 0;
          if (mode !== 'no profile')
            await transaction((c) =>
              savePreferences(c, mac('reservation-actor', peer), {
                name: 'Saved Name',
                // The cancellation case differs only in area code. Compare all digits,
                // even though Hugo may only display the last four entered by the user.
                phone:
                  mode === 'matching'
                    ? '(236) 555-0148'
                    : mode === 'cancel'
                      ? '+16045550148'
                      : '+12365550149',
              }),
            );
          const turn = async (id: string, text: string) => {
            await receive(id, text);
            await deliver();
            return replies.at(-1)!;
          };
          await turn('ask', 'join Big Way Coquitlam waitlist for 3');
          if (mode === 'confirm') {
            assert.match(await turn('number', '236 555 0148'), /name/i);
            assert.equal(submissions.length, 0);
          }
          const first = await turn('details', mode === 'confirm' ? 'Casey' : 'Casey, 236 555 0148');
          if (mode !== 'matching' && mode !== 'no profile') {
            assert.equal(submissions.length, 0);
            assert.match(first, /ending in 0148.*change number/i);
            assert.doesNotMatch(replies.join(' '), /0149|555|604|Saved Name|Casey/i);
            if (mode === 'confirm') {
              assert.match(await turn('uncertain', 'maybe'), /ending in 0148/i);
              assert.equal(submissions.length, 0);
              await turn('yes', 'yes');
            } else if (mode === 'change') {
              const question = await turn('change', 'change number');
              assert.match(question, /mobile number\?[\s\S]*promo texts/i);
              assert.doesNotMatch(question, /0148|0149|555|Saved Name|Casey/i);
              assert.equal(submissions.length, 0);
              await turn('fixed', '236 555 0149');
            } else if (mode === 'cancel') {
              assert.match(await turn('cancel', 'no'), /cancelled/i);
              assert.equal(submissions.length, 0);
              return;
            } else {
              transcript.at(-1)!.message = first.replace('0148', '0147');
              await turn('approve', 'yes');
              assert.equal(submissions.length, 0);
              assert.doesNotMatch(replies.join(' '), /you’re on the waitlist/i);
              return;
            }
          } else assert.equal(replies.length, 2);
          assert.match(replies.at(-1)!, /on the waitlist.*Coquitlam.*for 3/i);
          assert.deepEqual(submissions, [
            { name: 'Casey', phone: mode === 'change' ? '+12365550149' : '+12365550148', partySize: '3' },
          ]);
        });
      }
    },
  );

  for (const scenario of [
    'same second',
    'next second',
    'cancel after preview',
    'change after preview',
  ] as const) {
    await t.test('Coquitlam party of five with a history-only phone preview · ' + scenario, async () => {
      await db().query('DELETE FROM bot_provider_calls');
      peer = String(BigInt(peer) + 100n);
      haveHistory = true;
      replies.length = transcript.length = reads.length = 0;
      const chat = metaChatId(account, peer);
      const request = 'party-request';
      const contact = 'party-number';
      const text = 'Casey, 236 555 0151';
      await receive(request, 'can you book a table at bigway for 5 people in coquitlam centre');
      await deliver();
      assert.match(replies[0], /Coquitlam Centre for 5.*name.*mobile number/i);
      assert.match(replies[0], /live waitlist.*0 parties waiting/i);
      await receive(contact, text);
      // Graph rounds to seconds. The signed reply and its automatic card can
      // straddle a second boundary even when they arrive milliseconds apart.
      const stamp = Math.floor(Date.now() / 1000) * 1000;
      for (const [i, m] of transcript.entries())
        m.created_time = new Date(stamp - (2 - i) * 1000).toISOString();
      const card = message('phone-card', '', false);
      card.created_time = new Date(stamp + (scenario === 'next second' ? 1000 : 0)).toISOString();
      transcript.push(card);
      if (scenario === 'cancel after preview' || scenario === 'change after preview') {
        const change = scenario === 'cancel after preview' ? 'cancel' : 'actually make it six';
        transcript.push(message('real-change', change, false));
        assert(await deliverNext(api, undefined, browser));
        assert(await processNext(api, undefined, browser));
        assert.equal((await db().query('SELECT 1 FROM bot_actions WHERE chat_id=$1', [chat])).rowCount, 0);
        assert.equal(submissions.length, 0);
        await db().query('DELETE FROM bot_provider_calls');
        assert(await deliverNext(api, undefined, browser));
        await deliver();
        assert.equal(submissions.length, 0);
        assert.doesNotMatch(replies.join(' '), /on the waitlist/i);
        return;
      }
      await deliver();
      assert.equal(await processNext(api, undefined, browser), false);
      assert.equal(replies.length, 2);
      assert.match(replies[1], /on the waitlist.*Coquitlam.*for 5/i);
      assert.deepEqual(submissions, [{ name: 'Casey', phone: '+12365550151', partySize: '5' }]);
      assert.equal(
        (await db().query('SELECT 1 FROM message_marks WHERE chat_id=$1 AND message_id=$2', [chat, card.id]))
          .rowCount,
        0,
      );
      submissions.length = 0;
      if (scenario === 'next second')
        await transaction(async (c) => {
          const answer = { id: contact, text, self: false, at: new Date(stamp).toISOString() };
          const empty = {
            id: card.id,
            text: '',
            self: false,
            at: card.created_time,
            emptyItem: true as const,
          };
          const filtered = (source = answer, item = empty) =>
            withoutPhonePreviews(c, chat, account, peer, [source, item]);
          assert.deepEqual(await filtered(), [answer]);
          assert.equal((await filtered({ ...answer, id: 'unsigned' })).length, 2);
          assert.equal((await filtered({ ...answer, text: 'Casey, 236 555 0199' })).length, 2);
          assert.equal((await filtered(answer, { ...empty, id: request })).length, 2);
          assert.equal(
            (await filtered(answer, { ...empty, at: new Date(stamp + 2000).toISOString() })).length,
            2,
          );
          await c.query('UPDATE message_marks SET digest=NULL WHERE chat_id=$1 AND message_id=$2', [
            chat,
            contact,
          ]);
          assert.equal((await filtered()).length, 2);
        });
    });
  }

  for (const outcome of ['verification', 'unknown', 'confirmed'] as const) {
    await t.test('Coquitlam party of four · ' + outcome, async (tc) => {
      const previous = browser;
      tc.after(() => {
        browser = previous;
      });
      let attempts = 0;
      browser = {
        async inspectSnappy() {
          return { fingerprint: 'approved', waiting: 15 };
        },
        async submitSnappy(url, _street, fingerprint, fields, consent, current) {
          attempts++;
          assert.equal(url, 'https://gosnappy.io/lineup/?force=true&storeId=5065');
          assert.equal(fingerprint, 'approved');
          assert.equal(fields.partySize, '4');
          assert.equal(fields.phone, '+12365550151');
          assert.equal(consent.kind, 'mobile-after-notice');
          assert(current && (await current()));
          return outcome;
        },
      };
      await db().query('DELETE FROM bot_provider_calls');
      peer = String(BigInt(peer) + 100n);
      haveHistory = true;
      replies.length = transcript.length = reads.length = 0;
      await receive('four-request', 'yo hugo can u book me a table at bigway coquitlam for 4 ppl');
      await deliver();
      assert.match(replies[0], /Coquitlam for 4.*name.*mobile number/i);
      await receive('four-mobile', 'casey, 236 555 0151');
      transcript.push(message('four-card', '', false));
      await deliver();
      assert.equal(attempts, 1);
      assert.equal(replies.length, 2);
      assert.doesNotMatch(replies[1], /casey|555/i);
      if (outcome === 'confirmed') assert.match(replies[1], /on the waitlist.*Coquitlam.*for 4/i);
      if (outcome === 'verification')
        assert.match(replies[1], /verification.*didn’t join.*\nhttps:\/\/gosnappy.io/);
      if (outcome === 'unknown') {
        assert.match(replies[1], /check your texts/i);
        assert.doesNotMatch(replies[1], /https:|you’re on the waitlist/i);
      }
    });
  }

  for (const scenario of [
    'rejected',
    'invalid_mobile',
    'duplicate',
    'challenge',
    'limited',
    'closed',
    'same number',
    'link',
    'cancel',
    'edited notice',
  ] as const) {
    await t.test('Coquitlam · merchant ' + scenario, async (tc) => {
      const outcome =
        scenario === 'same number' ||
        scenario === 'link' ||
        scenario === 'cancel' ||
        scenario === 'edited notice'
          ? 'rejected'
          : scenario;
      const original = browser;
      tc.after(() => {
        browser = original;
      });
      const attempts: string[] = [];
      browser = {
        async inspectSnappy() {
          return { fingerprint: 'store-form', waiting: 3 };
        },
        async submitSnappy(_url, _street, _fingerprint, fields, consent, current) {
          assert(current && (await current()));
          assert.equal(fields.name, 'casey vale');
          assert.equal(fields.partySize, '4');
          attempts.push(fields.phone!);
          if (attempts.length === 1) return outcome;
          assert.equal(consent.promptId, 'out-2');
          return outcome === 'invalid_mobile' ? 'confirmed' : 'rejected';
        },
      };
      await db().query('DELETE FROM bot_provider_calls; DELETE FROM bot_web_budget');
      peer = String(BigInt(peer) + 100n);
      haveHistory = true;
      replies.length = transcript.length = reads.length = 0;
      const priorPhotos = photos.length;
      const chat = metaChatId(account, peer);
      const drafts = async () =>
        (await db().query('SELECT 1 FROM bot_actions WHERE chat_id=$1', [chat])).rowCount;
      await receive('merchant-request', 'hugo book me a table at bigway coquitlam');
      await deliver();
      await receive('merchant-mobile', 'casey vale 2365550152 and 4');
      transcript.push(message('merchant-card', '', false));
      await deliver();
      assert.deepEqual(attempts, ['+12365550152']);
      assert.equal(replies.length, 2);
      assert.equal(photos.length, priorPhotos);
      assert.doesNotMatch(replies[1], /casey|236555|couldn’t verify the result|you’re on the waitlist/i);
      if (outcome === 'rejected' || outcome === 'invalid_mobile') {
        assert.match(replies[1], /0152.*mobile number\?/s);
        assert.match(replies[1], /promo texts/);
        assert.equal(await drafts(), 1);
        if (
          scenario === 'same number' ||
          scenario === 'link' ||
          scenario === 'cancel' ||
          scenario === 'edited notice'
        ) {
          if (scenario === 'edited notice') transcript.at(-1)!.message = 'changed question';
          await receive(
            'no-replay',
            scenario === 'same number'
              ? '+1 (236) 555-0152'
              : scenario === 'edited notice'
                ? '236 555 0151'
                : scenario,
          );
          await deliver();
          assert.equal(attempts.length, 1);
          assert.equal(photos.length, priorPhotos);
          assert.equal(await drafts(), 0);
          if (scenario === 'link' || scenario === 'same number')
            assert.match(replies[2], /https:\/\/gosnappy.io\/lineup\/\?force=true&storeId=5065$/);
          if (scenario === 'cancel') assert.match(replies[2], /cancelled/i);
          return;
        }
        await receive('corrected-mobile', '236 555 0151');
        transcript.push(message('corrected-card', '', false));
        await deliver();
        assert.deepEqual(attempts, ['+12365550152', '+12365550151']);
        if (outcome === 'invalid_mobile') assert.match(replies[2], /on the waitlist.*Coquitlam.*for 4/i);
        else assert.match(replies[2], /Snappy.*https:\/\/gosnappy.io\/lineup/s);
      } else if (outcome === 'duplicate') {
        assert.match(replies[1], /already.*check/i);
        assert.doesNotMatch(replies[1], /https:/);
      } else if (outcome === 'limited') assert.match(replies[1], /later/i);
      else if (outcome === 'closed') assert.match(replies[1], /isn’t taking/i);
      else assert.match(replies[1], /verification.*https:\/\/gosnappy.io\/lineup/s);
      assert.equal(await drafts(), 0);
    });
  }

  for (const scenario of [
    'challenge',
    'verification',
    'wrong digits',
    'disabled',
    'expired',
    'stopped',
    'edit',
    'newer',
  ] as const) {
    await t.test('Snappy private handoff · ' + scenario, async (tc) => {
      const original = browser;
      tc.after(() => {
        browser = original;
        delete process.env.APP_ORIGIN;
        process.env.HUGO_BIG_WAY_STORES = '5065';
      });
      process.env.APP_ORIGIN = 'https://bot.example';
      let attempts = 0;
      const party = scenario === 'challenge' ? 4 : 5;
      browser = {
        async inspectSnappy() {
          return { fingerprint: 'reviewed', waiting: 11 };
        },
        async submitSnappy(_url, _street, _print, values, _notice, current) {
          assert(current && (await current()));
          assert.equal(values.partySize, String(party));
          attempts++;
          return scenario === 'verification' ? 'verification' : 'challenge';
        },
      };
      await db().query('DELETE FROM bot_provider_calls; DELETE FROM bot_web_budget');
      peer = String(BigInt(peer) + 100n);
      const chat = metaChatId(account, peer);
      haveHistory = true;
      const priorPhotos = photos.length;
      replies.length = transcript.length = reads.length = 0;
      await receive('request', 'hugo book me a table at bigway coquitlam centre for ' + party + ' ppl');
      await deliver();
      await receive('contact', 'casey 6045550100');
      transcript.push(message('preview', '', false));
      await deliver();
      assert.equal(replies.length, 2);
      assert.match(replies[1], /verification/i);
      assert.doesNotMatch(replies[1], /casey|604555|0100|gosnappy|you’re on the waitlist/i);
      const key = /https:\/\/bot\.example\/waitlist#([\w-]{43})$/.exec(replies[1])?.[1];
      assert(key);
      const thread = (await db().query<Thread>('SELECT * FROM threads WHERE id=$1', [chat])).rows[0];
      assert(!JSON.stringify(history(thread)).includes(key));
      const redeem = (digits = '0100', origin = 'https://bot.example') =>
        waitlistPost(
          new Request('https://bot.example/waitlist', {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify({ key, digits }),
          }),
        );
      assert.equal((await redeem('0100', 'https://wrong.example')).status, 410);
      assert.equal((await redeem('100')).status, 410);
      if (scenario === 'wrong digits') assert.equal((await redeem('0101')).status, 410);
      if (scenario === 'disabled') process.env.HUGO_BIG_WAY_STORES = '2979';
      if (scenario === 'expired')
        await db().query('UPDATE bot_live_handoffs SET expires_at=now() WHERE token_key=$1', [
          mac('waitlist-link', key),
        ]);
      if (scenario === 'stopped') await db().query('UPDATE threads SET stopped=true WHERE id=$1', [chat]);
      if (scenario === 'edit')
        await db().query(
          "UPDATE message_marks SET digest='changed' WHERE chat_id=$1 AND message_id='request'",
          [chat],
        );
      if (scenario === 'newer')
        await db().query("INSERT INTO message_marks(chat_id,message_id) VALUES($1,'cancel')", [chat]);
      const responses = await Promise.all([redeem(), redeem()]);
      const expected = scenario === 'verification' || scenario === 'challenge';
      assert.deepEqual(responses.map((r) => r.status).sort(), expected ? [200, 410] : [410, 410]);
      for (const response of responses) {
        assert.match(response.headers.get('cache-control')!, /no-store/);
        if (response.ok)
          assert.deepEqual(await response.json(), {
            url: 'https://gosnappy.io/lineup/?force=true&storeId=5065',
            branch: 'Coquitlam',
            party,
            name: 'casey',
            prefix: '604555',
          });
        else assert.equal(await response.text(), '');
      }
      assert.equal(photos.length, priorPhotos);
      assert.equal(attempts, 1);
    });
  }

  await t.test(
    'Live View · signed DM, paired devices, atomic admission and confirmed receipt only',
    async (tc) => {
      const prior = browser;
      const priorEnv = process.env;
      const beforePhotos = photos.length;
      tc.after(() => {
        browser = prior;
        process.env = priorEnv;
        photos.length = beforePhotos;
      });
      process.env = {
        ...priorEnv,
        APP_ORIGIN: 'https://bot.example',
        BROWSERBASE_PROJECT_ID: randomUUID(),
        BROWSERBASE_API_KEY: randomBytes(32).toString('hex'),
        HUGO_PERSONAL_SETUP: '1',
      };
      const fingerprint = 'a'.repeat(64);
      let attempts = 0;
      browser = {
        async inspectSnappy() {
          return { fingerprint, waiting: 11 };
        },
        async submitSnappy() {
          attempts++;
          return 'challenge';
        },
      };
      await db().query('DELETE FROM bot_provider_calls; DELETE FROM bot_web_budget');
      peer = String(BigInt(peer) + 100n);
      const chat = metaChatId(account, peer);
      haveHistory = true;
      replies.length = transcript.length = reads.length = 0;
      await receive('live-start', 'hugo can you book a table at bigway coquitlam for 5 ppl?');
      await deliver();
      await receive('live-info', 'casey 6045550100');
      await deliver();
      const link = replies[1];
      assert.match(link, /https:\/\/bot\.example\/waitlist\/live#[\w-]{43}$/);
      assert.doesNotMatch(link, /casey|604555|0100|gosnappy|you’re on the waitlist/i);
      const key = link.split('#')[1];
      const thread = (await db().query<Thread>('SELECT * FROM threads WHERE id=$1', [chat])).rows[0];
      assert(!JSON.stringify(history(thread)).includes(key));
      const fields = { partySize: '5', name: 'casey', phone: '+16045550100' };
      const url = 'https://gosnappy.io/lineup/?force=true&storeId=5065';
      // Independent invitations to test different ways to redeem the same fixture.
      const invite = (phone = fields.phone) =>
        transaction(async (c) => {
          const marks = (
            await c.query(
              "SELECT message_id,digest FROM message_marks WHERE chat_id=$1 AND message_id IN ('live-start','live-info')",
              [chat],
            )
          ).rows;
          const item = await offerWaitlist(
            c,
            thread,
            url,
            { ...fields, phone },
            'live-info',
            marks,
            fingerprint,
          );
          assert(item?.live);
          return item.url.split('#')[1];
        });
      const req = (body: unknown, origin = 'https://bot.example') =>
        livePost(
          new Request('https://bot.example/api/waitlist/live', {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
        );
      for (const response of [
        await req({ key }, 'https://untrusted.example'),
        await req({ key, remember: true }),
        await req({ key, url }),
        await req({ key, digits: '1', remember: false }),
      ])
        assert.equal(response.status, 410);
      const initial = await req({ key });
      assert.equal(initial.status, 200);
      assert.deepEqual(await initial.json(), { state: 'verify' });
      assert.match(initial.headers.get('cache-control')!, /no-store/);
      assert(!initial.headers.has('set-cookie'));
      const wrong = await invite();
      assert.equal((await req({ key: wrong, digits: '9999', remember: false })).status, 410);
      assert(!(await takeWaitlist(wrong, '0100')));
      const bad = () => assert.fail('Unauthorized session launched');
      const after = () => assert.fail('No real session should start');
      let started = 0;
      let stillCurrent!: () => Promise<boolean>;
      let confirm!: () => Promise<void>;
      const launch: NonNullable<Parameters<typeof startWaitlist>[3]> = async (data, current, receipt) => {
        assert(await current());
        assert.deepEqual(data, {
          url,
          name: 'casey',
          street: '2929 Barnet Hwy',
          phone: '6045550100',
          party: '5',
          fingerprint,
        });
        stillCurrent = current;
        confirm = receipt;
        started++;
        return {
          frame: 'https://www.browserbase.com/devtools-fullscreen/inspector.html?fixture',
          handle: 'b'.repeat(43),
          remainingMs: 97000,
        };
      };
      const start = () => startWaitlist({ key, digits: '0100', remember: true }, '', after, launch);
      const jobs = await Promise.all([start(), start()]);
      assert.equal(started, 1);
      const live = jobs.find(Boolean);
      assert.equal(live?.body.state, 'ready');
      assert.doesNotMatch(JSON.stringify(live?.body), /casey|604555|0100|gosnappy|fingerprint/);
      assert.match(
        live?.cookie ?? '',
        /__Host-hugo-waitlist=.*Secure; HttpOnly; SameSite=Strict; Max-Age=2592000/,
      );
      const device = live!.cookie!.split(';')[0];
      assert(!(await takeWaitlist(key, '0100')));
      const newKey = await invite();
      assert.equal((await startWaitlist({ key: newKey }, device + 'x', after, bad))?.body.state, 'verify');
      const second = await startWaitlist({ key: newKey }, device, after, launch);
      assert.equal(second?.body.state, 'ready');
      const changed = await invite('+16045550101');
      assert.equal((await startWaitlist({ key: changed }, device, after, bad))?.body.state, 'verify');
      assert.equal((await takeWaitlist(changed, '0101'))?.party, 5);
      const paired = randomBytes(32).toString('base64url');
      const pairedCookie = '__Host-hugo-setup=' + paired;
      const pairedKey = await invite();
      await db().query(
        `INSERT INTO bot_setup_sessions(actor_key,chat_id,browser_key,expires_at)
       VALUES($1,$2,$3,now()+interval '5 minutes')`,
        [mac('reservation-actor', peer), chat, mac('setup-session', paired)],
      );
      assert.equal((await startWaitlist({ key: pairedKey }, pairedCookie, after, bad))?.body.state, 'verify');
      await db().query('UPDATE bot_setup_sessions SET verified=true WHERE chat_id=$1', [chat]);
      assert.equal(
        (await startWaitlist({ key: pairedKey }, pairedCookie, after, launch))?.body.state,
        'ready',
      );
      const unavailable = await invite();
      const fallback = await startWaitlist({ key: unavailable }, device, after, async () => undefined);
      assert(fallback?.body.state === 'fallback');
      assert(!(await startWaitlist({ key: unavailable }, device, after, bad)));
      const native = fallback.body.nativeKey;
      assert(!(await startWaitlist({ key: native }, device, after, bad)));
      assert.equal((await takeWaitlist(native, '0100'))?.name, 'casey');
      assert(!(await takeWaitlist(native, '0100')));
      const forget = await setupPost(
        new Request('https://bot.example/api/hugo-connect', {
          method: 'POST',
          headers: {
            origin: 'https://bot.example',
            'content-type': 'application/json',
            cookie: pairedCookie,
          },
          body: JSON.stringify({ action: 'forget', tag: mac('setup-tab', mac('setup-session', paired)) }),
        }),
      );
      assert.equal((await forget.json()).state, 'forgotten');
      const forgotten = await invite();
      assert.equal((await startWaitlist({ key: forgotten }, device, after, bad))?.body.state, 'verify');
      // Revocation also closes the direct prefill route for this same invitation.
      await db().query('INSERT INTO bot_meta_invalid(credential) SELECT meta_credential FROM organizer');
      try {
        assert(!(await stillCurrent()));
        assert(!(await takeWaitlist(forgotten, '0100')));
      } finally {
        await db().query(
          'DELETE FROM bot_meta_invalid WHERE credential=(SELECT meta_credential FROM organizer)',
        );
      }
      await db().query('UPDATE threads SET support_paused=true WHERE id=$1', [chat]);
      assert(!(await stillCurrent()));
      await db().query('UPDATE threads SET support_paused=false WHERE id=$1', [chat]);
      assert(await stillCurrent());
      const photoCount = photos.length;
      const receipts = async () =>
        (await db().query('SELECT id FROM bot_booking_receipts WHERE chat_id=$1', [chat])).rowCount;
      assert.equal(await receipts(), 0);
      await confirm();
      await confirm();
      assert.equal(await receipts(), 1);
      assert.equal(photos.length, photoCount + 1);
      assert.equal(attempts, 1);
      await db().query('UPDATE threads SET stopped=true WHERE id=$1', [chat]);
      assert(!(await stillCurrent()));
    },
  );

  // Another peer. Unified Login may ignore user_id and return several chats.
  await db().query('DELETE FROM bot_provider_calls');
  peer = '9007199254740994';
  haveHistory = true;
  replies.length = transcript.length = reads.length = 0;
  await receive('new-request', 'book Big Way Coquitlam for two');
  await deliver();
  assert.match(replies[0], /Coquitlam.*name.*mobile number\?/);
  assert.equal(reads.length, 0);
  await t.test('signed waitlist submission sends its private photo and opted-in email once', async (tc) => {
    const env = { ...process.env };
    tc.after(() => {
      process.env = env;
      failPhoto = false;
    });
    const email = 'customer@example.org';
    const actor = mac('reservation-actor', peer);
    const chat = metaChatId(account, peer);
    const graph = globalThis.fetch;
    const mails: Request[] = [];
    let failMail = false;
    tc.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
      if (String(input) !== 'https://api.resend.com/emails') return graph(input, init);
      mails.push(new Request(input, init));
      if (failMail) throw Error('Lost email acknowledgement');
      return Response.json({ id: randomUUID() });
    });
    Object.assign(process.env, {
      APP_ORIGIN: 'https://bot.example',
      HUGO_PERSONAL_SETUP: '1',
      HUGO_RECEIPT_EMAIL: 'resend',
      HUGO_RECEIPT_FROM: 'receipts@hugo.example.org',
      HUGO_RESEND_API_KEY: 're_' + 'a'.repeat(32),
    });
    const optIn = () =>
      transaction((c) =>
        savePreferences(c, actor, {
          email,
          emailReceiptOptIn: { address: email, verifiedAt: new Date().toISOString() },
        }),
      );
    await optIn();
    await receive('new-details', 'Casey Vale, +16045550123');
    await deliver();
    assert.equal(reads.length, 2);
    assert.equal(reads[0].searchParams.get('user_id'), peer);
    assert.equal(reads[0].searchParams.get('platform'), 'instagram');
    assert.equal(reads[0].searchParams.get('fields'), 'id,participants');
    assert.equal(reads[1].pathname, '/v27.0/correct');
    assert.deepEqual(submissions, [{ name: 'Casey Vale', phone: '+16045550123', partySize: '2' }]);
    assert.match(replies[1], /on the waitlist.*Coquitlam.*for 2/i);
    assert.doesNotMatch(replies.join(' '), /Casey Vale|16045550123|customer@/);
    const jobs = await db().query(
      'SELECT id, photo, mail, image_key, image FROM bot_booking_receipts WHERE chat_id=$1',
      [chat],
    );
    assert.equal(jobs.rowCount, 1);
    const first = jobs.rows[0];
    assert.equal(first.photo, 'sent');
    assert.equal(first.mail, 'sent');
    assert.equal(photos.length, 1);
    assert.equal(mails.length, 1);
    const file = await fetchPhoto(photos[0]);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'image/png');
    assert.match(file.headers.get('cache-control')!, /no-store/);
    const bytes = Buffer.from(await file.arrayBuffer());
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert(!first.image.equals(bytes));
    assert(!photos[0].includes(first.image_key));
    assert.equal(mails[0].headers.get('idempotency-key'), 'hugo-confirmation/' + first.id);
    const mail = await mails[0].json();
    assert.deepEqual(mail.to, [email]);
    assert.match(mail.subject, /Big Way.*waitlist confirmation/i);
    assert.match(mail.text, /Coquitlam[\s\S]+Party of 2/i);
    assert.doesNotMatch(mail.subject + mail.text, /Casey|16045550123|customer@|practice/i);
    assert.deepEqual(mail.attachments, [
      { filename: 'hugo-confirmation.png', content: bytes.toString('base64') },
    ]);
    assert.equal(
      (await fetchPhoto(photos[0].replace(/[\w-]{43}\.png$/, 'x'.repeat(43) + '.png'))).status,
      404,
    );
    await db().query("UPDATE bot_booking_receipts SET image_until=now()-interval '1 second' WHERE id=$1", [
      first.id,
    ]);
    assert.equal((await fetchPhoto(photos[0])).status, 404);
    await deliverConfirmation(first.id);
    assert.equal(photos.length, 1);
    assert.equal(mails.length, 1);

    const enqueue = (source: string) =>
      transaction((c) =>
        queueConfirmation(c, chat, peer, source, {
          kind: 'snappy',
          storeId: 5065,
          partySize: 2,
          practice: false,
        }),
      );
    const states = async (id: string) =>
      (await db().query('SELECT photo,mail FROM bot_booking_receipts WHERE id=$1', [id])).rows[0];
    const recovery = await enqueue('recovered');
    assert(recovery);
    assert.equal(await enqueue('recovered'), undefined);
    // Age the *fixture* and its thread together so recovery can pick it up.
    await db().query("UPDATE threads SET started_at=now()-interval '1 minute' WHERE id=$1", [chat]);
    await db().query("UPDATE bot_booking_receipts SET created_at=now()-interval '15 seconds' WHERE id=$1", [
      recovery,
    ]);
    await Promise.all([recoverConfirmations(), recoverConfirmations(), deliverConfirmation(recovery)]);
    assert.deepEqual(await states(recovery), { photo: 'sent', mail: 'sent' });
    assert.equal(photos.length, 2);
    assert.equal(mails.length, 2);
    assert.notEqual(photos[1], photos[0]);

    // An ambiguous network failure does not retry the merchant or either transport.
    const failed = await enqueue('failed');
    assert(failed);
    const warnings: string[] = [];
    const warn = tc.mock.method(console, 'warn', (...args: unknown[]) => warnings.push(args.join(' ')));
    failPhoto = failMail = true;
    await deliverConfirmation(failed);
    warn.mock.restore();
    failPhoto = failMail = false;
    await deliverConfirmation(failed);
    assert.doesNotMatch(warnings.join(' '), /Casey|16045550123|customer@|https:|acknowledgement/);
    assert.deepEqual(await states(failed), { photo: 'unavailable', mail: 'unavailable' });
    assert.equal(photos.length, 3);
    assert.equal(mails.length, 3);
    assert.equal((await fetchPhoto(photos[2])).status, 404);

    const revoked = await enqueue('revoked');
    assert(revoked);
    await transaction((c) => savePreferences(c, actor, { email }));
    await deliverConfirmation(revoked);
    assert.deepEqual(await states(revoked), { photo: 'sent', mail: 'skipped' });
    assert.equal(photos.length, 4);
    assert.equal(mails.length, 3);
    await optIn();
    const stopped = await enqueue('stopped');
    assert(stopped);
    assert.deepEqual(await states(stopped), { photo: 'pending', mail: 'pending' });
    await receive('receipt-stop', 'stop');
    await deliverConfirmation(stopped);
    assert.deepEqual(await states(stopped), { photo: 'skipped', mail: 'skipped' });
    assert.equal((await fetchPhoto(photos[3])).status, 404);
    assert.equal(photos.length, 4);
    assert.equal(mails.length, 3);
    assert.equal(submissions.length, 1);
  });

  const shop = {
    id: 'one',
    name: 'North Cuts',
    area: 'Coquitlam',
    url: 'https://salon.example.com/book',
    durationMinutes: 30,
    currency: 'CAD' as const,
    timeZone: 'America/Vancouver',
  };
  const second = { ...shop, id: 'two', name: 'West Cuts', url: 'https://west.example.com/book' };
  const start = 'hugo book me a haircut tomorrow afternoon';
  const contact = 'Casey Vale, 6045550123';
  let sequence = 0;
  async function reset() {
    delete process.env.HUGO_PERSONAL_SETUP;
    delete process.env.APP_ORIGIN;
    peer = String(BigInt(peer) + 1n);
    replies.length = transcript.length = reads.length = 0;
    haveHistory = true;
    await db().query('DELETE FROM bot_provider_calls;DELETE FROM bot_web_budget');
    process.env.HUGO_SALON_VENUES = JSON.stringify([shop]);
    const writes: string[] = [];
    const starts: string[] = [];
    const actors: string[] = [];
    const calendars: string[] = [];
    const queries: string[] = [];
    let lockProbe: Promise<unknown> | undefined;
    const tools: SalonTools = {
      ready: () => true,
      find: async (v, w) => {
        // Concurrent venues must not contend with the test's own NOWAIT probe.
        // One independent writer checks the thread stays available to cancel.
        await (lockProbe ??= db()
          .query('SELECT id FROM threads WHERE id=$1 FOR UPDATE NOWAIT', [metaChatId(account, peer)])
          .finally(() => {
            lockProbe = undefined;
          }));
        queries.push(v.id);
        return [
          { id: 'cut', start: new Date(Date.parse(w.from) + 3 * 3600000).toISOString(), priceCents: 3500 },
        ];
      },
      book: async (v, s, customer, claim) => {
        assert.deepEqual(customer, { name: 'Casey Vale', phone: '+16045550123' });
        if (!(await claim())) return { status: 'failed' };
        writes.push(v.name);
        starts.push(s.start);
        assert.equal(await claim(), false);
        return { status: 'confirmed', reference: 'CUT-42' };
      },
      busy: async (actor) => {
        actors.push(actor);
        return [];
      },
      add: async (actor, venue) => {
        actors.push(actor);
        calendars.push(venue.name);
        return true;
      },
    };
    browser.salon = tools;
    return { tools, writes, actors, calendars, queries, starts };
  }
  async function turn(value: string) {
    const before = replies.length;
    await receive('cut-' + ++sequence, value);
    await deliver();
    assert.equal(replies.length, before + 1);
    assert.doesNotMatch(replies.at(-1)!, /Casey|5550123/);
    return replies.at(-1)!;
  }
  async function noDraft() {
    const id = metaChatId(account, peer);
    assert.equal((await db().query('SELECT 1 FROM bot_actions WHERE chat_id=$1', [id])).rowCount, 0);
    const thread = (await db().query<Thread>('SELECT * FROM threads WHERE id=$1', [id])).rows[0];
    assert.doesNotMatch(JSON.stringify(history(thread)), /Casey|5550123/);
  }
  await t.test(
    'customer can resume a verified merchant cart once, without giving Hugo a payment or login',
    async (tc) => {
      const env = { ...process.env };
      tc.after(() => {
        process.env = env;
      });
      await reset();
      Object.assign(process.env, {
        HUGO_WEB_AGENT: '1',
        HUGO_CONCIERGE: '1',
        APP_ORIGIN: 'https://hugo.bot',
      });
      const { POST: openCart } = await import('../src/app/cart/route');
      const item = {
        id: 7860,
        handle: 'raspberry-dandy',
        url: '/products/raspberry-dandy',
        price: 1250,
        title: 'Raspberry Dandy',
        available: true,
        variants: [
          { id: 12345, title: 'Default Title', available: true, price: 1250, requires_shipping: true },
        ],
      };
      const version = '2026-08-25',
        profile = {
          ucp: {
            version,
            services: {
              'dev.ucp.shopping': [
                { version, transport: 'mcp', endpoint: 'https://example-jam.myshopify.com/api/ucp/mcp' },
              ],
            },
            capabilities: {
              'dev.ucp.shopping.cart': [
                { version, spec: 'https://ucp.dev/' + version + '/specification/shopping/cart/' },
              ],
            },
          },
        };
      tc.mock.method(Resolver.prototype, 'resolve4', async () => ['93.184.216.34']);
      tc.mock.method(
        https,
        'request',
        (url: URL, options: RequestOptions, respond: (r: Readable) => void) => {
          assert.equal(url.origin, 'https://eastvanjam.com');
          assert.equal(options.method, 'GET');
          return new Writable({
            final(done) {
              const data = url.pathname === '/.well-known/ucp' ? profile : item;
              respond(
                Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]), {
                  statusCode: 200,
                  headers: { 'content-type': 'application/json' },
                }),
              );
              done();
            },
          });
        },
      );
      const meta = globalThis.fetch;
      const checkoutUrl = 'https://eastvanjam.com/cart/c/fixture01?key=onlyfortest';
      let carts = 0,
        host = 'eastvanjam.com',
        current = item.title;
      tc.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
        if (new URL(input).hostname === 'graph.facebook.com') return meta(input, init);
        assert.equal(String(input), 'https://example-jam.myshopify.com/api/2026-10/graphql.json');
        assert.equal(init.redirect, 'error');
        assert.equal(init.credentials, 'omit');
        const { query, variables } = JSON.parse(String(init.body));
        if (query.includes('HugoFind')) {
          assert.deepEqual(variables, { term: 'raspberry dandy' });
          return Response.json({
            data: {
              products: { nodes: [{ handle: item.handle, title: current, availableForSale: true }] },
            },
          });
        }
        if (query.includes('HugoItem')) {
          assert.deepEqual(variables, { handle: item.handle });
          return Response.json({
            data: {
              shop: { primaryDomain: { host } },
              product: {
                title: current,
                availableForSale: true,
                variants: { nodes: [{ id: 'gid://shopify/ProductVariant/12345', availableForSale: true }] },
              },
            },
          });
        }
        assert.match(query, /cartCreate/);
        assert.deepEqual(variables, {
          lines: [{ merchandiseId: 'gid://shopify/ProductVariant/12345', quantity: 2 }],
        });
        carts++;
        return Response.json({
          data: {
            cartCreate: {
              warnings: [],
              userErrors: [],
              cart: {
                checkoutUrl,
                totalQuantity: 2,
                lines: {
                  nodes: [
                    {
                      quantity: 2,
                      merchandise: {
                        id: variables.lines[0].merchandiseId,
                        availableForSale: true,
                        product: { handle: item.handle },
                      },
                    },
                  ],
                },
                cost: { subtotalAmount: { amount: '25', currencyCode: 'CAD' } },
              },
            },
          },
        });
      });
      const result = await turn('hugo order me two raspberry dandy from east van jam');
      assert.match(result, /2 × Raspberry Dandy.*\$25\.00 CAD/);
      assert.doesNotMatch(result, /onlyfortest|ordered|paid|confirmed/i);
      const value = result.split('/cart#')[1];
      assert.match(value, /^[\w-]{43}$/);
      const chat = metaChatId(account, peer),
        getHistory = async () =>
          history((await db().query('SELECT * FROM threads WHERE id=$1', [chat])).rows[0]);
      assert(!JSON.stringify(await getHistory()).includes(value));
      function redeem(v: string, origin = 'https://hugo.bot') {
        return openCart(
          new Request('https://hugo.bot/cart', {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify(v),
          }),
        );
      }
      assert.equal((await redeem(value, 'https://other.example')).status, 410);
      const responses = await Promise.all([redeem(value), redeem(value)]);
      assert.deepEqual(responses.map((r) => r.status).sort(), [200, 410]);
      assert.deepEqual(await responses.find((r) => r.ok)!.json(), { url: checkoutUrl });
      current = 'Different jam in an old listing';
      assert.match(await turn('buy two raspberry dandy from east van jam'), /buy 2 of/);
      current = item.title;
      host = 'other.example';
      assert.match(await turn('buy 1 of https://eastvanjam.com/products/raspberry-dandy'), /couldn’t verify/);
      assert.equal(carts, 1);
      host = 'eastvanjam.com';
      const revoked = await turn('buy 2 of https://eastvanjam.com/products/raspberry-dandy');
      assert.match(revoked, /cart#/);
      await db().query('UPDATE threads SET stopped=true WHERE id=$1', [chat]);
      assert.equal((await redeem(revoked.split('/cart#')[1])).status, 410);
      assert.equal(carts, 2);
      await noDraft();
    },
  );
  await t.test('fixed merchant checkout, verified payment and separate pickup acceptance', async (tc) => {
    const env = { ...process.env };
    tc.after(() => {
      process.env = env;
    });
    await reset();
    const shop = {
      id: 'test-kitchen',
      name: 'Test Kitchen',
      timeZone: 'America/Vancouver',
      stripeSecret: 'whsec_' + randomBytes(24).toString('hex'),
      receiptSecret: randomBytes(32).toString('hex'),
      offers: [
        {
          item: 'cheeseburgers',
          quantity: 2,
          totalCents: 2450,
          currency: 'CAD',
          estimateMinutes: 20,
          url: 'https://buy.stripe.com/FictionalMerchant',
          paymentLinkId: 'plink_FictionalMerchant',
        },
      ],
    };
    Object.assign(process.env, {
      HUGO_WEB_AGENT: '1',
      HUGO_CONCIERGE: '1',
      HUGO_HOSTED_PICKUP: JSON.stringify([shop]),
    });
    const { POST: callback } = await import('../src/app/api/hugo-orders/[merchant]/route');
    async function send(event: object, isMerchant = false, age = 0, wrong = false) {
      const body = JSON.stringify(event);
      const time = Math.floor(Date.now() / 1000) - age;
      const header = isMerchant ? 'hugo-receipt-signature' : 'stripe-signature';
      const signature = createHmac(
        'sha256',
        wrong ? 'fake' : isMerchant ? shop.receiptSecret : shop.stripeSecret,
      )
        .update(time + '.' + body)
        .digest('hex');
      const res = await callback(
        new Request('https://bot.example/api/hugo-orders/test-kitchen', {
          method: 'POST',
          headers: { [header]: `t=${time},v1=${signature}` },
          body,
        }),
        { params: Promise.resolve({ merchant: shop.id }) },
      );
      return res.status;
    }
    const offer = await turn('hugo order me 2 cheeseburgers from test kitchen');
    assert.match(offer, /2 cheeseburgers from Test Kitchen.*\$24\.50 CAD total.*20 mins.*Apple Pay/);
    assert.equal(checkouts.length, 1);
    const url = new URL(checkouts[0]);
    assert.equal(url.origin + url.pathname, shop.offers[0].url);
    assert.deepEqual(Array.from(url.searchParams.keys()), ['client_reference_id']);
    const ref = url.searchParams.get('client_reference_id');
    assert.match(ref!, /^[\w-]{43}$/);
    const id = metaChatId(account, peer);
    assert(
      !JSON.stringify(
        history((await db().query('SELECT * FROM threads WHERE id=$1', [id])).rows[0]),
      ).includes(ref!),
    );
    const session = {
      id: 'cs_live_Example1234',
      object: 'checkout.session',
      livemode: true,
      payment_status: 'paid',
      status: 'complete',
      mode: 'payment',
      payment_link: shop.offers[0].paymentLinkId,
      client_reference_id: ref,
      amount_total: 2450,
      currency: 'cad',
    };
    const event = (change = {}) => ({
      type: 'checkout.session.completed',
      livemode: true,
      data: { object: { ...session, ...change } },
    });
    const order = {
      type: 'order.accepted',
      client_reference_id: ref,
      session_id: session.id,
      payment_link: session.payment_link,
      ready_at: new Date(Date.now() + 1200000).toISOString(),
    };
    assert.equal(await send(event(), false, 0, true), 400);
    assert.equal(await send(event(), false, 330), 400);
    assert.equal(await send(order, true, 0, true), 400);
    for (const change of [
      { currency: 'usd' },
      { livemode: false },
      { amount_total: 24 },
      { client_reference_id: 'a'.repeat(43) },
      { payment_status: 'unpaid' },
      { payment_link: 'plink_wrong' },
    ])
      assert.equal(await send(event(change)), 204);
    assert.equal(await deliverNext(api), false);
    assert.deepEqual(await Promise.all([send(event()), send(event())]), [204, 204]);
    await deliver();
    assert.match(replies.at(-1)!, /Payment received by Test Kitchen.*24\.50/);
    assert.doesNotMatch(replies.at(-1)!, /order confirmed/i);
    assert.equal(await send({ ...order, session_id: 'cs_live_different123' }, true), 204);
    assert.equal(await deliverNext(api), false);
    assert.deepEqual(await Promise.all([send(order, true), send(order, true)]), [204, 204]);
    await deliver();
    assert.match(replies.at(-1)!, /Order confirmed at Test Kitchen! Pickup at \d+:\d\d[ap]m local time/);
    assert.equal(await send(event()), 204);
    assert.equal(await deliverNext(api), false);
    await reset();
    await turn('order me two cheeseburgers from test kitchen');
    const ref2 = new URL(checkouts.at(-1)!).searchParams.get('client_reference_id');
    assert.notEqual(ref2, ref);
    assert.equal(
      await send({ ...order, client_reference_id: ref2, session_id: 'cs_live_second123' }, true),
      204,
    );
    assert.equal(await deliverNext(api), false);
    assert.equal(await send(event({ client_reference_id: ref2, id: 'cs_live_second123' })), 204);
    await deliver();
    assert.match(replies.at(-1)!, /Order confirmed/);
    await reset();
    await turn('order me 2 cheeseburgers from test kitchen');
    const ref3 = new URL(checkouts.at(-1)!).searchParams.get('client_reference_id');
    await db().query('UPDATE threads SET stopped=true WHERE id=$1', [metaChatId(account, peer)]);
    assert.equal(await send(event({ client_reference_id: ref3, id: 'cs_live_third1234' })), 204);
    assert.equal(await deliverNext(api), false);
  });
  await t.test(
    'operator preview inspects Coquitlam only and emails the practice image exclusively to the connected operator',
    async (tc) => {
      const env = { ...process.env };
      const previous = browser;
      tc.after(() => {
        process.env = env;
        browser = previous;
      });
      await reset();
      const before = photos.length;
      const graph = globalThis.fetch;
      const raw: string[] = [];
      let checked = 0;
      let attempted = 0;
      browser = {
        async inspectSnappy(url, street) {
          assert.match(url, /storeId=5065$/);
          assert.equal(street, '2929 Barnet Hwy');
          checked++;
          return { fingerprint: 'only-read' };
        },
        async submitSnappy() {
          attempted++;
          throw Error('no practice submission');
        },
      };
      tc.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
        if (String(input) === 'https://api.resend.com/emails') {
          raw.push(String(init.body));
          return Response.json({ id: randomUUID() });
        }
        const endpoint = new URL(input);
        if (endpoint.origin !== 'https://backend.composio.dev') return graph(input, init);
        if (endpoint.pathname.endsWith('/connected_accounts/ca_operator'))
          return Response.json({
            id: 'ca_operator',
            user_id: 'operator',
            toolkit: { slug: 'gmail' },
            status: 'ACTIVE',
            is_disabled: false,
          });
        const call = JSON.parse(String(init.body));
        if (call.endpoint.endsWith('/profile'))
          return Response.json({ status: 200, data: { emailAddress: 'owner@example.org' } });
        return assert.fail('Practice must never write to Gmail');
      });
      Object.assign(process.env, {
        HUGO_RECEIPT_EMAIL: 'resend',
        HUGO_RECEIPT_FROM: 'receipts@hugo.example.org',
        HUGO_RESEND_API_KEY: 're_' + 'a'.repeat(32),
        HUGO_WEB_AGENT: '1',
        HUGO_CONCIERGE: '1',
        HUGO_CHECKOUT_TEST_CHAT: metaChatId(account, peer),
        APP_ORIGIN: 'https://bot.example',
        COMPOSIO_API_KEY: 'test-private',
        IGBOT_COMPOSIO_USER_ID: 'operator',
        IGBOT_GMAIL_ACCOUNT_ID: 'ca_operator',
      });
      assert.match(await turn('hugo test big way receipt for 4'), /party of 4.*test only.*no one joined/i);
      assert.equal(photos.length, before + 1);
      assert.equal(checked, 1);
      assert.equal(attempted, 0);
      assert.equal(raw.length, 1);
      assert.deepEqual(JSON.parse(raw[0]).to, ['owner@example.org']);
      assert.equal(JSON.parse(raw[0]).from, 'receipts@hugo.example.org');
      assert.match(JSON.parse(raw[0]).subject, /Hugo practice/);
      assert.match(raw[0], /hugo-confirmation.png/);
      await noDraft();
      const chat = metaChatId(account, peer);
      const details = { kind: 'snappy' as const, practice: true, storeId: 5065, partySize: 4 };
      await transaction(async (c) => {
        assert.equal(
          await queueConfirmation(c, chat, peer, 'preview-wrong-party', { ...details, partySize: 10 }),
          undefined,
        );
        assert.equal(
          await queueConfirmation(c, metaChatId(account, '2345'), '2345', 'preview-wrong-peer', details),
          undefined,
        );
      });
    },
  );
  const profile = {
    name: 'Casey Vale',
    phone: '+16045550123',
    area: 'Coquitlam',
    calendar: true,
    connection: { id: 'ca_1', ownerKey: 'k'.repeat(43) },
  };
  function setup(value: Parameters<typeof savePreferences>[2] = profile) {
    process.env.HUGO_PERSONAL_SETUP = '1';
    process.env.APP_ORIGIN = 'https://bot.example';
    return transaction((c) => savePreferences(c, mac('reservation-actor', peer), value));
  }
  await t.test('public takeout asks once, then returns a verified menu without ordering', async () => {
    await reset();
    const env = { ...process.env };
    try {
      Object.assign(process.env, {
        HUGO_WEB_AGENT: '1',
        HUGO_CONCIERGE: '1',
        HUGO_MEALME_ORDERS: '0',
        HUGO_CHECKOUT_LINKS: JSON.stringify([
          { kind: 'food', name: 'River Pizza', url: 'https://order.toasttab.com/online/river-pizza' },
        ]),
      });
      assert.match(await turn('hugo order takeout'), /Which restaurant.*pay directly/i);
      assert.match(
        await turn('River Pizza'),
        /nothing ordered.*\nhttps:\/\/order.toasttab.com\/online\/river-pizza/i,
      );
      assert.equal((await db().query('SELECT 1 FROM bot_web_budget')).rowCount, 0);
      await noDraft();
    } finally {
      process.env = env;
    }
  });
  await t.test('MealMe pickup through signed DMs and durable delivery', async (tc) => {
    // All non-MealMe requests go through the existing local Graph fixture.
    const graph = globalThis.fetch;
    const env = { ...process.env };
    tc.after(() => {
      process.env = env;
    });
    for (const outcome of ['cancel', 'cancel after approval', 'edit', 'confirmed', 'unverified'] as const) {
      await tc.test(outcome, async (step) => {
        await reset();
        Object.assign(process.env, {
          HUGO_WEB_AGENT: '1',
          HUGO_CONCIERGE: '1',
          HUGO_MEALME_SEARCH: '1',
          HUGO_MEALME_ORDERS: '1',
          HUGO_MEALME_OPERATOR_ACTOR: mac('reservation-actor', peer),
          HUGO_MEALME_ORDER_LIMIT_CENTS: '2500',
          MEALME_API_KEY: 'synthetic',
        });
        const service = { id: 'grubhub' };
        const restaurant = {
          id: 'r1',
          name: 'River Pizza',
          address: '42 Main Street, Seattle, WA 98101',
          isOpen: true,
          cuisines: ['Pizza'],
          orderable: true,
          merchantType: 'restaurant',
          service,
        };
        const dish = { id: 'p1', name: 'Cheese Pizzas', priceCents: 1000, groups: [] };
        const quote = {
          service,
          quoteId: randomUUID(),
          restaurantName: restaurant.name,
          externalCustomerId: '',
          fulfillmentType: 'pickup',
          realOrder: true,
          checkoutMode: 'submit',
          checkoutUsageCredits: 20,
          quote: {
            subtotalCents: 2000,
            taxCents: 200,
            serviceFeeCents: 100,
            deliveryFeeCents: 0,
            tipCents: 0,
            totalCents: 2300,
            currency: 'usd',
            expiresAt: new Date(Date.now() + 600000).toISOString(),
          },
        };
        const orderId = randomUUID();
        const calls: string[] = [];
        const writes: RequestInit[] = [];
        step.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
          const url = new URL(input);
          if (url.origin !== 'https://api.mealme.ai') return graph(input, init);
          assert.equal(new Headers(init.headers).get('authorization'), 'Bearer synthetic');
          const path = url.pathname.replace(/^\/api\/v2/, '');
          calls.push(path);
          const ok = (data: unknown) => Response.json({ data });
          if (path === '/account')
            return ok({
              environment: 'live',
              currency: 'usd',
              apiCallCents: 0,
              balanceCents: 5000,
              dailyOrders: { remainingCents: 5000 },
              billing: { apiCallsFree: true, usageCreditCents: 5 },
            });
          if (path === '/restaurants/search') {
            assert.equal(url.searchParams.get('address'), '98101');
            return ok({ restaurants: [restaurant], location: { latitude: 47, longitude: -122 } });
          }
          if (path === '/restaurants/r1/menu') return ok({ service, restaurantId: 'r1', items: [dish] });
          if (path === '/orders/quote') {
            const body = JSON.parse(String(init.body));
            assert.deepEqual(body.recipient, { name: 'Casey Vale', phone: '+12025550123' });
            assert.deepEqual(body.items, [{ id: 'p1', quantity: 2, optionIds: [] }]);
            assert.equal(body.confirmRealOrder, undefined);
            quote.externalCustomerId = body.externalCustomerId;
            return ok(quote);
          }
          if (path === '/quotes/' + quote.quoteId) return ok(quote);
          if (path === '/orders') {
            writes.push(init);
            return ok({ id: orderId, status: 'placing' });
          }
          if (path === '/orders/' + orderId)
            return ok({
              id: orderId,
              service,
              quoteId: quote.quoteId,
              restaurantName: restaurant.name,
              externalCustomerId: quote.externalCustomerId,
              fulfillmentType: 'pickup',
              totalCents: outcome === 'confirmed' ? 2300 : 2500,
              providerOrderId: 'TEST-1234',
              status: 'confirmed',
              items: [{ name: dish.name, quantity: 2 }],
            });
          assert.fail('Unexpected MealMe request');
        });
        assert.match(await turn('Hugo, order takeout'), /item, quantity, restaurant and US ZIP/i);
        assert.equal(calls.length, 0);
        assert.match(
          await turn('2 cheese pizzas from River Pizza in 98101'),
          /first and last name and US phone/i,
        );
        const review = await turn('Casey Vale, (202) 555-0123');
        assert.match(review, /2 × Cheese Pizzas for pickup ASAP at River Pizza/);
        assert.match(review, /\$24\.00 USD from the workspace wallet\? Reply “order \$24\.00”/);
        assert.equal(await turn('yes'), review);
        assert.equal(writes.length, 0);
        if (outcome === 'cancel') {
          assert.match(await turn('cancel'), /cancelled the draft/i);
        } else {
          if (outcome === 'edit') transcript[2].message = '3 cheese pizzas from River Pizza in 98101';
          await receive('order-' + ++sequence, 'order $24.00');
          assert.equal(writes.length, 0);
          if (outcome === 'cancel after approval') {
            await receive('cancel-' + ++sequence, 'cancel');
            assert(await deliverNext(api, undefined, browser));
            await deliver();
            assert.match(replies.at(-1)!, /cancelled the draft before sending/i);
          } else {
            // Competing workers must never place two orders or send two receipts.
            const results = await Promise.all([
              deliverNext(api, undefined, browser),
              deliverNext(api, undefined, browser),
            ]);
            assert.equal(results.filter(Boolean).length, 1);
            assert.equal(await deliverNext(api, undefined, browser), false);
          }
          if (outcome === 'edit') {
            // Graph reconciliation queues the edited item for the next worker.
            assert(await processNext(api, undefined, browser));
            await deliverNext(api, undefined, browser);
          }
        }
        await noDraft();
        assert.equal(calls.filter((path) => path === '/orders/quote').length, 1);
        if (outcome === 'edit' || outcome === 'cancel' || outcome === 'cancel after approval') {
          assert.equal(writes.length, 0);
          assert.doesNotMatch(replies.join(' '), /Confirmed for pickup/);
          return;
        }
        assert.equal(writes.length, 1);
        assert.equal(replies.length, 5);
        const key = new Headers(writes[0].headers).get('Idempotency-Key');
        assert.ok(key);
        assert.equal(
          (await db().query('SELECT 1 FROM bot_booking_attempts WHERE action_id=$1', [key])).rowCount,
          1,
        );
        assert.deepEqual(JSON.parse(String(writes[0].body)), {
          quoteId: quote.quoteId,
          confirmRealOrder: true,
          maxTotalCents: 2300,
        });
        assert.deepEqual(calls.slice(-3), ['/quotes/' + quote.quoteId, '/orders', '/orders/' + orderId]);
        if (outcome === 'confirmed')
          assert.equal(replies.at(-1), 'Confirmed for pickup at River Pizza! Order #TEST-1234.');
        else {
          assert.match(replies.at(-1)!, /may have gone through.*Check MealMe.*reported this to the team/i);
          assert.doesNotMatch(replies.at(-1)!, /Confirmed|TEST-1234/);
        }
      });
    }
  });
  await t.test(
    'linked checkout through signed private DMs, source checks and durable delivery',
    async (tc) => {
      const before = browser;
      const env = { ...process.env };
      const base = 'https://hugo-instagram.vercel.app/guest/cedar/services';
      const cal = 'https://cal.com/harbour/intro';
      const guest = 'https://booking.ourcycles.ca/guest/cedar/services';
      const template = await (
        await (
          await import('../src/app/guest/[shop]/[step]/route')
        ).GET(new Request(base), { params: Promise.resolve({ shop: 'cedar', step: 'services' }) })
      ).text();
      const sent: string[] = [];
      const events: string[] = [];
      let practice = false,
        lost = false;
      try {
        Object.assign(process.env, { HUGO_WEB_AGENT: '1', HUGO_CONCIERGE: '1' });
        browser = async (url, post) => {
          assert(!post);
          assert([base, guest].includes(url.href));
          return template.replaceAll('hugo-instagram.vercel.app', url.hostname);
        };
        browser.linked = {
          async find(venue, w, _party, published) {
            assert.equal(published, true);
            assert.equal(venue.name, 'Cedar Studio');
            await db().query('SELECT id FROM threads WHERE id=$1 FOR UPDATE NOWAIT', [
              metaChatId(account, peer),
            ]);
            return [{ id: 'a'.repeat(64), start: w.from, priceCents: 2500 }];
          },
          async submit(venue, slot, contact, claim, _party, published) {
            assert(published);
            assert.deepEqual(
              contact,
              practice
                ? { name: 'Hugo Tester', phone: '+12025550148' }
                : { name: 'Casey Vale', phone: '+16045550123' },
            );
            if (!(await claim())) return { status: 'failed' };
            sent.push(venue.url);
            assert(!(await claim()));
            if (lost) return { status: 'uncertain' };
            return { status: 'confirmed', reference: practice ? 'HX12AB34' : 'C1234' };
          },
          async cal(url, w, timeZone) {
            assert.equal(url, cal);
            return {
              url,
              host: 'City Studio',
              title: 'Intro',
              start: w.from,
              end: new Date(Date.parse(w.from) + 1800000).toISOString(),
              eventTypeId: 1234,
              termsHash: 'x',
              location: 'cal-video',
              practice: false,
              timeZone,
            };
          },
          async submitCal(offer, contact, claim) {
            assert.deepEqual(contact, { name: 'Casey Vale', email: 'casey@example.org' });
            if (!(await claim())) return { status: 'stopped' };
            sent.push(offer.url);
            return { status: 'confirmed', reference: 'CAL-1' };
          },
          async add(_actor, v) {
            events.push(v.url);
            return true;
          },
        };
        await tc.test(
          'named agent site verifies the latest saved profile before releasing approved contact fields',
          async (named) => {
            const original = browser;
            const helpers = browser.linked!;
            const url = 'https://studio.samplefixtures.ca/visits/appointments';
            const venue = {
              name: 'Oak Studio',
              url,
              prefix: '/visits/',
              service: 'haircut',
              area: 'Coquitlam',
              timeZone: 'America/Vancouver',
              currency: 'CAD',
              durationMinutes: 30,
            };
            let quotes = 0;
            const releases: unknown[] = [];
            process.env.HUGO_AGENT_SITES = JSON.stringify([venue]);
            try {
              browser = async (page, post) => {
                assert.equal(page.href, url);
                assert(!post);
                return '<a href="/visits/times">Book a ' + venue.service + '</a>';
              };
              browser.linked = {
                ...helpers,
                agent: {
                  async quote(site, window, party, html) {
                    assert.equal(site.source, 'approved');
                    assert.equal(site.venue.name, venue.name);
                    assert.equal(site.venue.service, venue.service);
                    assert.equal(site.venue.url, url);
                    assert.equal(party, undefined);
                    assert.doesNotMatch(
                      JSON.stringify([site, window, party, html]),
                      /Casey|5550123|@example/,
                    );
                    quotes++;
                    const selection = { start: window.from, priceCents: 2500, staff: 'Alex' };
                    return {
                      selection,
                      slot: { id: 'c'.repeat(64), ...selection },
                      finalPage: 'https://studio.samplefixtures.ca/visits/details',
                      form: {
                        fields: ['name', 'email'],
                        action: 'https://studio.samplefixtures.ca/visits/reserve',
                        fingerprint: 'd'.repeat(64),
                      },
                    };
                  },
                  async book(site, _window, _party, commit) {
                    releases.push(commit.contact);
                    assert.equal(site.venue.url, url);
                    assert.equal(
                      commit.approved.form.action,
                      'https://studio.samplefixtures.ca/visits/reserve',
                    );
                    assert(await commit.before());
                    assert(!(await commit.before()));
                    return { status: 'confirmed', reference: 'OAK-262' };
                  },
                },
              };
              for (const revoke of [true, false]) {
                await reset();
                await setup({ ...profile, email: 'casey@example.org' });
                const review = await turn(
                  revoke
                    ? 'hugo book me a haircut at Oak Studio in Coquitlam tomorrow afternoon ' + url
                    : 'hugo can u please book me a haircut at Oak Studio in Coquitlam tomorrow afternoon?',
                );
                assert.match(
                  review,
                  /Oak Studio.*Alex.*name and email.*studio\.samplefixtures\.ca.*saved details/i,
                );
                assert.doesNotMatch(review, /casey@example|5550123/i);
                assert.deepEqual(releases, []);
                if (revoke) await setup({ name: 'New Customer', email: 'replacement@example.org' });
                const receipt = await turn('yea');
                if (revoke) {
                  assert.match(receipt, /setup changed.*stopped before booking/i);
                  assert.deepEqual(releases, []);
                } else {
                  assert.match(receipt, /^Booked!.*Oak Studio.*Confirmation #OAK-262/i);
                  assert.deepEqual(releases, [
                    { name: profile.name, email: 'casey@example.org', phone: undefined },
                  ]);
                }
                await noDraft();
              }
              assert.equal(quotes, 2);
              await named.test(
                'a service request followed by a public link needs a separate final approval',
                async () => {
                  await reset();
                  venue.service = 'massage';
                  process.env.HUGO_AGENT_SITES = JSON.stringify([venue]);
                  assert.match(
                    await turn('can you book me a massage tomorrow afternoon?'),
                    /public booking link.*ask before booking/i,
                  );
                  assert.equal(quotes, 2);
                  assert.equal((await db().query('SELECT * FROM bot_web_budget')).rowCount, 0);
                  assert.match(await turn(url), /Oak Studio.*Alex.*name and email/i);
                  assert.equal(quotes, 3);
                  assert.equal((await db().query('SELECT * FROM bot_web_budget')).rowCount, 1);
                  assert.match(await turn('Casey Vale, casey@example.org'), /send your name and email/i);
                  assert.equal(releases.length, 1);
                  assert.match(await turn('yes'), /^Booked!.*Oak Studio.*Confirmation #OAK-262/i);
                  assert.equal(releases.length, 2);
                  await noDraft();
                },
              );
            } finally {
              delete process.env.HUGO_AGENT_SITES;
              browser = original;
            }
          },
        );
        await tc.test('no static venues, practice site ignores saved profile and real calendar', async () => {
          await reset();
          await setup();
          process.env.HUGO_CHECKOUT_TEST_CHAT = metaChatId(account, peer);
          practice = true;
          assert.match(
            await turn('hugo book me a haircut tomorrow afternoon ' + base),
            /practice only.*cedar studio.*fictional/i,
          );
          assert.match(await turn('yea'), /practice checkout verified.*HX12AB34/i);
          assert.match(
            await turn('hugo book me a haircut tomorrow afternoon ' + base),
            /already tested that time.*what other time/i,
          );
          assert.match(await turn('4pm'), /practice only.*4pm.*fictional/i);
          await turn('stop this booking');
          assert.deepEqual(sent, [base]);
          assert.deepEqual(events, []);
          await noDraft();
          practice = false;
        });
        await tc.test('sandbox orders are scoped, use separate claims and cannot charge', async () => {
          await reset();
          process.env.HUGO_CHECKOUT_TEST_CHAT = metaChatId(account, peer);
          process.env.HUGO_ZINC_SANDBOX_KEY = 'zn_test_' + 'a'.repeat(30);
          let writes = 0;
          browser.testOrder = async (product, id, claim) => {
            assert.equal(product, 'test-success');
            assert(id && (await claim()));
            assert(!(await claim()));
            writes++;
            return { status: 'verified', reference: 'ZN-12345678' };
          };
          const request = 'hugo test checkout https://zinc.com/shop/products/test-success';
          assert.match(await turn(request), /Zinc sandbox/);
          assert.match(await turn('yes?'), /Stopped/);
          assert.equal(writes, 0);
          assert.match(await turn(request), /No charge/);
          assert.match(await turn('yea'), /Zinc verified.*No real purchase/);
          assert.equal(writes, 1);
          await noDraft();
          let reads = 0;
          browser.testOrderStatus = async (id, product) => {
            assert(id);
            assert.equal(product, 'test-success');
            return ++reads === 1 ? { status: 'pending' } : { status: 'verified', reference: 'ZN-12345678' };
          };
          assert.match(await turn('hugo check test order'), /still processing/);
          // Simulate a pending order issued before sandbox claims were namespaced.
          const legacy = await db().query(
            "UPDATE bot_booking_attempts SET source_key=substring(source_key from 9) WHERE source_key LIKE 'sandbox:%'",
          );
          assert.equal(legacy.rowCount, 1);
          assert.match(await turn('hugo check test order'), /Zinc verified.*ZN-12345678/);
          assert.equal(writes, 1);
          assert.equal(reads, 2);
          await noDraft();
        });
        await tc.test('Cal attendee details require explicit approval and live history', async () => {
          await reset();
          assert.match(await turn('hugo book me a meeting tomorrow afternoon ' + cal), /name and email/i);
          assert.match(await turn('Casey Vale, casey@example.org'), /send your name and email to cal.com/i);
          assert.equal(sent.length, 1);
          assert.match(await turn('yep'), /^Booked!.*Cal.com/i);
          assert.deepEqual(sent, [base, cal]);
          await noDraft();
        });
        await tc.test(
          'a follow-up Cal link must match the requested service before asking for details',
          async () => {
            const original = browser.linked!;
            let attempts = 0;
            try {
              for (const matches of [false, true]) {
                await reset();
                browser.linked = {
                  ...original,
                  async cal(...args) {
                    const offer = await original.cal(...args);
                    assert(offer);
                    return { ...offer, title: matches ? 'Yoga Class' : 'Guitar Lesson' };
                  },
                  async submitCal(offer, contact, claim) {
                    assert.equal(offer.title, 'Yoga Class');
                    assert.deepEqual(contact, { name: 'Casey Vale', email: 'casey@example.org' });
                    assert(await claim());
                    attempts++;
                    return { status: 'confirmed', reference: 'YOGA-1' };
                  },
                };
                assert.match(await turn('schedule a yoga class tomorrow at 4pm'), /ask before booking/i);
                const result = await turn(cal);
                assert.equal((await db().query('SELECT * FROM bot_web_budget')).rowCount, 0);
                if (matches) {
                  assert.match(result, /yoga class.*4pm.*name and email/i);
                  assert.match(
                    await turn('Casey Vale, casey@example.org'),
                    /send your name and email to cal.com/i,
                  );
                  assert.equal(attempts, 0);
                  assert.match(await turn('yes'), /^Booked!.*Cal.com/i);
                } else assert.match(result, /nothing submitted/i);
                await noDraft();
              }
              assert.equal(attempts, 1);
            } finally {
              browser.linked = original;
            }
          },
        );
        await tc.test(
          'a bare Cal link continues a generic appointment only for the original request',
          async () => {
            const original = browser.linked!;
            let reads = 0,
              writes = 0;
            try {
              browser.linked = {
                ...original,
                async cal(...args) {
                  reads++;
                  return original.cal(...args);
                },
                async submitCal(offer, contact, claim) {
                  assert.equal(offer.url, cal);
                  assert.deepEqual(contact, { name: 'Casey Vale', email: 'casey@example.org' });
                  assert(await claim());
                  writes++;
                  return { status: 'confirmed', reference: 'INTRO-1' };
                },
              };
              for (const scenario of ['extra instruction', 'edited request', 'confirmed']) {
                await reset();
                const request =
                  scenario === 'confirmed'
                    ? 'can you book an appointment tomorrow at 4pm?'
                    : 'book an appointment tomorrow at 4pm';
                assert.match(await turn(request), /appointment link/i);
                if (scenario === 'extra instruction') {
                  assert.match(await turn('yes ' + cal), /nothing booked/i);
                  assert.equal(reads, 0);
                } else {
                  assert.match(await turn(cal), /intro.*4pm.*name and email/i);
                  const { rows } = await db().query(
                    "SELECT sources FROM bot_actions WHERE chat_id=$1 AND state='draft'",
                    [metaChatId(account, peer)],
                  );
                  assert.deepEqual(rows[0].sources, [transcript[0].id, transcript[2].id]);
                  assert.match(
                    await turn('Casey Vale, casey@example.org'),
                    /send your name and email to cal.com/i,
                  );
                  assert.equal(writes, 0);
                  if (scenario === 'edited request') {
                    transcript[0].message = 'book an appointment tomorrow at 5pm';
                    await receive('approve-' + ++sequence, 'yes');
                    await deliver();
                    assert(await processNext(api, undefined, browser));
                    await deliverNext(api, undefined, browser);
                    assert.equal(writes, 0);
                  } else assert.match(await turn('yes'), /^Booked!.*Cal.com/i);
                }
                assert.equal((await db().query('SELECT * FROM bot_web_budget')).rowCount, 0);
                await noDraft();
              }
              assert.equal(reads, 2);
              assert.equal(writes, 1);
            } finally {
              browser.linked = original;
            }
          },
        );
        await tc.test('new browser origin requires fresh contact, price review and approval', async () => {
          await reset();
          await setup();
          assert.match(
            await turn('book me a haircut tomorrow afternoon ' + guest),
            /phone number.*ourcycles/i,
          );
          assert.match(await turn(contact), /send your name and number.*ourcycles/i);
          assert.match(await turn('yes and add it to my calendar'), /Booked!.*C1234.*Added/i);
          assert.deepEqual(sent, [base, cal, guest]);
          assert.deepEqual(events, [guest]);
          await noDraft();
        });
        await tc.test('edited contact and missing Graph history cannot write', async () => {
          for (const edit of [true, false]) {
            await reset();
            await turn('book me a haircut tomorrow afternoon ' + guest);
            assert.match(await turn(contact), /send your name/i);
            if (edit) transcript[2].message = 'Different Name, 6045550182';
            else haveHistory = false;
            await receive('approve-' + ++sequence, 'yes');
            await deliver();
            if (edit) {
              // The delivery pass queues the changed inbound as a recovery
              // event. The next worker consumes it before the old approval.
              assert(await processNext(api, undefined, browser));
              await deliverNext(api, undefined, browser);
            }
            assert.equal(sent.length, 3);
            assert.deepEqual(events, [guest]);
            await noDraft();
          }
        });
        await tc.test('lost receipt cannot add calendar event or retry at the same time', async () => {
          await reset();
          lost = true;
          assert.match(await turn('book me a haircut tomorrow at 4pm ' + guest), /phone number/i);
          await turn(contact);
          assert.match(await turn('yes and add it to my calendar'), /couldn’t verify a receipt/i);
          await noDraft();
          const again = await turn('book me a haircut tomorrow at 4pm ' + guest);
          assert.match(again, /already tried.*check with the business/i);
          assert.doesNotMatch(again, /phone number|^Booked!/);
          assert.equal(sent.length, 4);
          assert.deepEqual(events, [guest]);
          await noDraft();
        });
        await tc.test(
          'restaurant intake checks one matching public page, then waits for verified approval',
          async () => {
            await reset();
            lost = false;
            const url = 'https://booking.ourcycles.ca/guest/birch/services';
            const route = await import('../src/app/guest/[shop]/[step]/route');
            const html = await (
              await route.GET(new Request(url), {
                params: Promise.resolve({ shop: 'birch', step: 'services' }),
              })
            ).text();
            let visits = 0;
            let finds = 0;
            const helpers = browser.linked!;
            browser = async (page, post) => {
              assert.equal(page.href, url);
              assert.equal(post, undefined);
              await db().query('SELECT id FROM threads WHERE id=$1 FOR UPDATE NOWAIT', [
                metaChatId(account, peer),
              ]);
              visits++;
              return html.replaceAll('hugo-instagram.vercel.app', page.hostname);
            };
            browser.linked = {
              ...helpers,
              async find(venue, window, party) {
                assert.equal(venue.name, 'Birch Bistro');
                assert.equal(party, 4);
                finds++;
                return [{ id: 'a'.repeat(64), start: window.from, priceCents: 0 }];
              },
            };
            assert.match(await turn('hugo book me a table'), /restaurant.*day.*time.*people/i);
            assert.match(await turn('Birch Bistro in Vancouver, for four'), /link.*time/i);
            assert.match(await turn('tomorrow at 7:30pm'), /booking link/i);
            assert.equal(visits, 0);
            assert.equal((await db().query('SELECT * FROM bot_web_budget')).rowCount, 0);
            assert.match(await turn(url), /table for 4.*Birch Bistro.*7:30pm.*phone number/i);
            assert.equal(visits, 1);
            assert.equal(finds, 1);
            assert.equal((await db().query('SELECT * FROM bot_web_budget')).rowCount, 1);
            assert.match(await turn(contact), /send your name/i);
            assert(!sent.includes(url));
            assert.match(await turn('yes'), /Booked!.*C1234/i);
            assert.equal(sent.filter((v) => v === url).length, 1);
            await noDraft();
            await reset();
            assert.match(
              await turn('get me a table for 4 at Birch Bistro in Toronto tomorrow at 7pm'),
              /booking link/i,
            );
            assert.match(await turn(url), /nothing booked/i);
            assert.equal(visits, 2);
            assert.equal(finds, 1);
            await noDraft();
          },
        );
      } finally {
        browser = before;
        process.env = env;
      }
    },
  );
  await t.test(
    'unfamiliar site discovery and single-use takeover go through signed DM delivery',
    async () => {
      await reset();
      const before = browser;
      const env = { ...process.env };
      try {
        Object.assign(process.env, {
          HUGO_WEB_AGENT: '1',
          HUGO_CONCIERGE: '1',
          APP_ORIGIN: 'https://hugo.bot',
          BROWSERBASE_API_KEY: 'x'.repeat(32),
          BROWSERBASE_PROJECT_ID: 'f14d8c88-ffff-4000-a919-08df8e40559c',
          HUGO_LIVE_VIEW_HOSTS: 'www.selenium.dev',
        });
        const visits: string[] = [];
        browser = async (url, post) => {
          await db().query('SELECT id FROM threads WHERE id=$1 FOR UPDATE NOWAIT', [
            metaChatId(account, peer),
          ]);
          visits.push(url.href);
          assert.equal(post, undefined);
          return url.pathname === '/'
            ? '<a href="/book">Reserve a table</a>'
            : '<form id="booking"><input type="email" required><button>Reserve</button></form>';
        };
        const reply = await turn('hugo book an appointment at https://lakeviewstudio.ca/');
        assert.match(reply, /email.*Nothing submitted.*\nhttps:\/\/lakeviewstudio.ca\/book/i);
        assert.deepEqual(visits, ['https://lakeviewstudio.ca/', 'https://lakeviewstudio.ca/book']);
        const live = await turn('hugo open https://www.selenium.dev/selenium/web/web-form.html in live view');
        assert.match(live, /https:\/\/hugo.bot\/assist#[\w-]{43}$/);
        assert.equal((await db().query('SELECT 1 FROM bot_live_handoffs')).rowCount, 1);
        const thread = (
          await db().query<Thread>('SELECT * FROM threads WHERE id=$1', [metaChatId(account, peer)])
        ).rows[0];
        assert.doesNotMatch(JSON.stringify(history(thread)), /assist#/);
        assert.equal(visits.length, 2);
        const again = await turn('open it in live view');
        assert.match(again, /assist#[\w-]{43}$/);
        assert.notEqual(live, again);
        assert.equal(visits.length, 2);
        await noDraft();
        await reset();
        visits.length = 0;
        assert.match(await turn('please book a manicure'), /ask before booking/i);
        assert.match(await turn('https://lakeviewstudio.ca/'), /Nothing submitted/i);
        assert.equal(visits.filter((url) => url === 'https://lakeviewstudio.ca/').length, 1);
        await noDraft();
        visits.length = 0;
        assert.match(await turn('please book a yoga class'), /ask before booking/i);
        assert.match(await turn('yes https://lakeviewstudio.ca/'), /nothing booked/i);
        assert.equal(visits.length, 0);
        await noDraft();
      } finally {
        browser = before;
        process.env = env;
      }
    },
  );
  await t.test(
    'ordered channel selection through signed DMs never repeats a submitted booking',
    async (tc) => {
      const api = {
        ...shop,
        square: { locationId: 'L', teamMemberId: 'A', serviceVariationId: 'V', noDeposit: true },
      };
      const web = {
        ...shop,
        id: 'browser',
        service: 'haircut',
        url: 'https://north.samplefixtures.ca/schedule',
      };
      process.env.HUGO_CONCIERGE = '1';
      process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([web]);
      process.env.HUGO_VAPI_VENUES = JSON.stringify([
        { place: 'North Cuts, Coquitlam', service: 'haircut', number: '+16045550141' },
      ]);
      browser.concierge = {
        enabled: () => true,
        start: async () => assert.fail('Unexpected phone call'),
        check: async () => assert.fail('Unexpected phone poll'),
      };
      tc.after(() => {
        delete browser.concierge;
        delete process.env.HUGO_VAPI_VENUES;
        delete process.env.HUGO_CONCIERGE_VENUES;
        delete process.env.HUGO_CONCIERGE;
      });
      const question = 'hugo book me a haircut at North Cuts tomorrow at 3pm';
      for (const mode of ['direct', 'browser', 'phone', 'link', 'uncertain', 'unavailable']) {
        const { tools, queries, writes, calendars } = await reset();
        await setup();
        process.env.HUGO_SALON_VENUES = JSON.stringify([api]);
        browser.concierge.enabled = () => mode !== 'link';
        tools.find = async (venue, window) => {
          queries.push(venue.id);
          if (mode === 'phone' || mode === 'link' || (mode === 'browser' && venue.square))
            throw Error('Offline discovery failure');
          if (mode === 'unavailable') return [];
          return [{ id: venue.id, start: window.from, priceCents: 3500 }];
        };
        tools.book = async (venue, slot, _contact, claim) => {
          assert.equal(venue.id, slot.id);
          assert(await claim());
          writes.push(venue.id);
          return mode === 'uncertain'
            ? { status: 'uncertain' }
            : { status: 'confirmed', reference: 'CHECK-71' };
        };
        const offer = await turn(question);
        assert.deepEqual(
          queries,
          mode === 'direct' || mode === 'uncertain' ? ['one'] : ['one', 'browser'],
          mode,
        );
        assert.deepEqual(writes, []);
        if (mode === 'phone') {
          assert.match(offer, /couldn’t verify this online.*3pm.*want me to call/i);
          assert.match(await turn('cancel'), /cancel/i);
        } else if (mode === 'link') {
          assert.match(offer, /Nothing booked.*\nhttps:\/\/north\.samplefixtures\.ca\/schedule/);
        } else if (mode === 'unavailable') {
          assert.match(offer, /other day or time/i);
          await turn('cancel');
        } else {
          assert.match(offer, /3pm.*works for u/i);
          const result = await turn('yea');
          if (mode === 'uncertain') {
            assert.match(result, /before trying again/i);
            assert.doesNotMatch(result, /call|https:|booked!|added/i);
            assert.deepEqual(calendars, []);
            // A fresh call request cannot rebook the time after the lost API receipt.
            await db().query('DELETE FROM bot_provider_calls');
            assert.match(await turn('call North Cuts for a haircut tomorrow at 3pm'), /want me to call/i);
            assert.match(await turn('yea'), /already tried that time/i);
          } else {
            assert.match(result, /Booked!.*CHECK-71.*Added to your calendar/i);
            assert.deepEqual(calendars, [shop.name]);
          }
          assert.deepEqual(writes, [mode === 'browser' ? 'browser' : 'one']);
        }
        assert.equal(
          (
            await db().query('SELECT 1 FROM bot_concierge_calls WHERE chat_id=$1', [
              metaChatId(account, peer),
            ])
          ).rowCount,
          0,
        );
        await noDraft();
      }
    },
  );
  await t.test('a signed restaurant link needs a unique approved guest page and direct yes', async (tc) => {
    const url = 'https://bistro.samplefixtures.ca/reservations';
    const venue = { ...shop, id: 'guest', name: 'Cedar Bistro', service: 'restaurant', url };
    const request = 'hugo book a table for 4 tomorrow at 7pm ';
    process.env.HUGO_CONCIERGE = '1';
    tc.after(() => {
      delete process.env.HUGO_CONCIERGE_VENUES;
      delete process.env.HUGO_CONCIERGE;
    });
    for (const link of [url + '/another', url + '?token=test', url]) {
      const { writes, queries } = await reset();
      await setup();
      const branches = link === url ? [venue, { ...venue, id: 'second', area: 'Vancouver' }] : [venue];
      process.env.HUGO_CONCIERGE_VENUES = JSON.stringify(branches);
      await receive('link-' + ++sequence, request + link);
      await deliverNext(api, undefined, browser);
      assert.deepEqual([queries, writes], [[], []]);
      assert.doesNotMatch(replies.join(' '), /works for u|booked!|saved name/i);
      await noDraft();
    }
    const { writes, queries, tools, calendars } = await reset();
    await setup();
    process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([venue]);
    tools.find = async (v, w) => {
      queries.push(v.url);
      return [{ id: 'table', start: w.from, priceCents: 0 }];
    };
    assert.match(await turn(request + url), /table for 4 at Cedar Bistro.*7pm.*Works for u/i);
    assert.deepEqual(queries, [url]);
    assert.deepEqual(writes, []);
    assert.match(await turn('yea'), /Booked! Table for 4 at Cedar Bistro.*7pm.*CUT-42/);
    assert.deepEqual([writes, calendars], [[venue.name], []]);
    await noDraft();
  });
  await t.test(
    'approved browser merchant uses the signed quote and saved contact across services',
    async () => {
      process.env.HUGO_CONCIERGE = '1';
      for (const service of ['yoga', 'restaurant', 'haircut']) {
        const { writes, calendars, starts } = await reset();
        await setup();
        delete process.env.HUGO_SALON_VENUES;
        const testVenue = { ...shop, service, staff: 'Alex' };
        process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([testVenue]);
        const question =
          service === 'restaurant' ? 'a table for 4' : service === 'yoga' ? 'a yoga class' : 'a haircut';
        const reply = await turn('hugo book me ' + question + ' at North Cuts tomorrow afternoon');
        assert.match(reply, /North Cuts.*3pm.*Alex.*Works for u/i);
        if (service === 'restaurant') assert.match(reply, /for 4/);
        assert.deepEqual(writes, []);
        assert.match(await turn('yea'), /Booked!.*Alex.*CUT-42/);
        assert.deepEqual(writes, [shop.name]);
        assert.equal(calendars.length, service === 'haircut' ? 1 : 0);
        if (service === 'restaurant') {
          const response = await turn('remind me an hour before');
          assert.match(
            response,
            /I’ll remind you about your table at North Cuts|outside Instagram’s 24h window/i,
          );
          const { rows } = await db().query(
            "SELECT due_at FROM deliveries WHERE chat_id=$1 AND kind='chat_reminder'",
            [metaChatId(account, peer)],
          );
          assert.equal(rows.length, 1);
          assert.equal(+rows[0].due_at, Date.parse(starts[0]) - 3600000);
        }
        await noDraft();
      }
      delete process.env.HUGO_CONCIERGE_VENUES;
      delete process.env.HUGO_CONCIERGE;
    },
  );
  await t.test(
    'calling off shows a verified fallback, answers in context and does not collect contact info',
    async () => {
      await reset();
      process.env.HUGO_CONCIERGE = '1';
      const reply = await turn('hugo get me a table for 4 at that korean place on robson tonight');
      assert.match(reply, /Kosoo.*calling is off.*6044288414/i);
      assert.doesNotMatch(reply, /booked!|your name|want me to call/i);
      assert.match(await turn('what’s the address?'), /1128 Robson Street, Vancouver/i);
      await noDraft();
      delete process.env.HUGO_CONCIERGE;
    },
  );
  await t.test('a venue number change revokes the outstanding voice quote', async () => {
    await reset();
    await setup();
    process.env.HUGO_CONCIERGE = '1';
    const place = 'Elm Cafe, Vancouver';
    const config = (number: string) => JSON.stringify([{ place, number, service: 'restaurant' }]);
    process.env.HUGO_VAPI_VENUES = config('+16045550151');
    browser.concierge = {
      enabled: () => true,
      start: async () => assert.fail(),
      check: async () => assert.fail(),
    };
    try {
      assert.match(await turn('book a table for 3 at Elm Cafe tomorrow at 7pm'), /call/i);
      process.env.HUGO_VAPI_VENUES = config('+16045550152');
      assert.match(await turn('yes'), /changed.*didn’t call/i);
      await noDraft();
      assert.equal(
        (await db().query('SELECT 1 FROM bot_concierge_calls WHERE chat_id=$1', [metaChatId(account, peer)]))
          .rowCount,
        0,
      );
    } finally {
      delete browser.concierge;
      delete process.env.HUGO_VAPI_VENUES;
      delete process.env.HUGO_CONCIERGE;
    }
  });
  await t.test('signed DMs through the Vapi HTTP client wait for the host readback', async (tc) => {
    await reset();
    const { processCall } = await import('../src/server/concierge-jobs');
    const graph = globalThis.fetch;
    const source = '00000000-0000-4000-8000-000000000001';
    const id = '00000000-0000-4000-8000-000000000002';
    const number = '+16045550122';
    const env = {
      HUGO_CONCIERGE: '1',
      HUGO_VAPI_LIVE: '1',
      VAPI_PHONE_NUMBER_ID: source,
      VAPI_PRIVATE_KEY: 'fixture-voice-client-only',
      HUGO_VAPI_VENUES: JSON.stringify([{ place: 'Cedar Bistro, Vancouver', number, service: 'restaurant' }]),
    };
    Object.assign(process.env, env);
    tc.after(() => {
      for (const k of Object.keys(env)) delete process.env[k];
    });
    const posts: {
      name: string;
      assistant: { firstMessage: string; model: { messages: { content: string }[] } };
    }[] = [];
    let polls = 0;
    tc.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
      const url = new URL(input);
      if (url.origin !== 'https://api.vapi.ai') return graph(input, init);
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + env.VAPI_PRIVATE_KEY);
      if (url.pathname === '/phone-number/' + source && init.method === 'GET')
        return Response.json({ id: source, provider: 'twilio', status: 'active', number: '+16045550112' });
      if (url.pathname === '/call' && init.method === 'POST') {
        const call = JSON.parse(String(init.body));
        assert.equal(call.phoneNumberId, source);
        assert.deepEqual(call.customer, { number });
        posts.push(call);
        return Response.json({ id });
      }
      assert.equal(url.pathname, '/call/' + id);
      assert.equal(init.method, 'GET');
      const result = {
        name: posts[0].name,
        id,
        phoneNumberId: source,
        type: 'outboundPhoneCall',
        customer: { number },
      };
      if (++polls === 1) return Response.json({ ...result, status: 'in-progress' });
      const confirmation = posts[0].assistant.model.messages[0].content.match(
        /Confirmed: table for 4 on [^"]+\./,
      )?.[0];
      assert.match(confirmation!, /7:30 PM under Taylor Reed/i);
      return Response.json({
        ...result,
        status: 'ended',
        endedReason: 'customer-ended-call',
        artifact: {
          messages: [
            { role: 'bot', message: posts[0].assistant.firstMessage },
            { role: 'user', message: 'Yes, go ahead.' },
            { role: 'user', message: confirmation },
          ],
        },
      });
    });
    assert.match(await turn('book a table for 4 at Cedar Bistro tomorrow night'), /what name/i);
    assert.match(await turn('Taylor Reed'), /Cedar Bistro.*7:30pm.*call/i);
    assert.equal(posts.length, 0);
    assert.match(await turn('yea'), /call.*Cedar Bistro/i);
    assert.equal(posts.length, 0);
    assert.ok(await processCall());
    assert.equal(posts.length, 1);
    assert.match(posts[0].assistant.firstMessage, /AI assistant.*transcribed.*Cedar Bistro/i);
    for (let i = 0; i < 2; i++) {
      await db().query("UPDATE bot_concierge_calls SET due_at=now() WHERE state='polling'");
      assert.ok(await processCall());
      if (!i) assert.equal(await deliverNext(api, undefined, browser), false);
    }
    await deliver();
    assert.match(replies.at(-1)!, /Got you a table for 4 at Cedar Bistro.*7:30pm.*Taylor/);
    assert.equal(posts.length, 1);
    assert.equal(polls, 2);
    await noDraft();
  });
  await t.test('verified private phone quote, yes, one call, one confirmed receipt', async () => {
    await reset();
    await setup();
    process.env.HUGO_CONCIERGE = '1';
    const dialed: string[] = [];
    browser.concierge = {
      enabled: () => true,
      start: async (request, ok, check) => {
        assert.ok(ok && (await check!()));
        assert.equal(request.name, profile.name);
        assert.equal(request.party, 4);
        assert.equal(request.time, '19:30');
        dialed.push(request.place);
        return { status: 'pending', callId: 'call-123' };
      },
      check: async (request, id) => {
        assert.equal(id, 'call-123');
        return { status: 'confirmed', callId: id };
      },
    };
    assert.match(
      await turn('can u get the phone number to reserve a table at that korean place on robson?'),
      /6044288414\.\nhttps:\/\/kosoo\.ca\/$/,
    );
    await noDraft();
    assert.match(await turn('what’s the address?'), /1128 Robson Street, Vancouver/i);
    const request = 'hugo get me a table for 4 at that korean place on robson tomorrow night';
    assert.match(await turn(request), /Kosoo.*4.*7:30pm.*call/i);
    assert.equal(dialed.length, 0);
    assert.match(await turn('yea'), /call/i);
    const { processCall } = await import('../src/server/concierge-jobs');
    await Promise.all([processCall(browser.concierge), processCall(browser.concierge)]);
    assert.deepEqual(dialed, ['Kosoo Robson, Vancouver']);
    await db().query('UPDATE bot_concierge_calls SET due_at=now()');
    assert.ok(await processCall(browser.concierge));
    await deliver();
    assert.match(replies.at(-1)!, /table for 4.*Kosoo.*7:30pm.*Casey/i);
    assert.equal(await processCall(browser.concierge), false);
    assert.match(await turn('reschedule my reservation'), /didn’t send a change.*reschedule.*Kosoo/i);
    await reset();
    await setup();
    assert.match(await turn(request), /call/i);
    assert.match(await turn('nah'), /cancel|stopped/i);
    assert.equal(await processCall(browser.concierge), false);
    delete browser.concierge;
    delete process.env.HUGO_CONCIERGE;
  });
  await t.test('private call dispatch safety', async (calls) => {
    const { processCall } = await import('../src/server/concierge-jobs');
    type Tools = NonNullable<FormTransport['concierge']>;
    const outgoing: Parameters<Tools['start']>[0][] = [];
    const voice: Tools = {
      enabled: () => true,
      start: async (request) => {
        outgoing.push(request);
        throw Error('Simulated missing provider receipt');
      },
      check: async () => assert.fail('A missing provider ID cannot be polled'),
    };
    async function begin(place: string) {
      await reset();
      await setup();
      process.env.HUGO_CONCIERGE = '1';
      process.env.HUGO_VAPI_VENUES = JSON.stringify([
        { place: place + ', Vancouver', number: '+16045550198', service: 'restaurant' },
      ]);
      outgoing.length = 0;
      browser.concierge = voice;
      return 'hugo book a table for 4 at ' + place + ' tomorrow at 7pm';
    }
    calls.after(() => {
      delete browser.concierge;
      delete process.env.HUGO_VAPI_VENUES;
      delete process.env.HUGO_CONCIERGE;
    });
    await calls.test(
      'only an exact poll receipt can authorize a requested private calendar marker',
      async () => {
        for (const [name, mode] of [
          ['Market Bistro', 'ok'],
          ['Pine Bistro', 'wrong-id'],
          ['Cedar House', 'early'],
          ['River Bistro', 'calendar-failed'],
          ['Lime Bistro', 'revoked'],
        ]) {
          const request = await begin(name);
          let dials = 0,
            polls = 0,
            events = 0;
          const tools: Tools = {
            ...voice,
            start: async () => {
              dials++;
              return { status: mode === 'early' ? 'confirmed' : 'pending', callId: 'voice-123' };
            },
            check: async (_, callId) => {
              polls++;
              return { status: 'confirmed', callId: mode === 'wrong-id' ? 'different' : callId };
            },
            add: async (actor, details, id, current) => {
              events++;
              assert.equal(actor, mac('reservation-actor', peer));
              assert.equal(id, 'voice-123');
              assert.equal(polls, 1);
              assert.ok(await current());
              assert.ok(!('name' in details) && !('phone' in details));
              return mode === 'ok';
            },
          };
          browser.concierge = tools;
          assert.match(await turn(request + ' and add it to my calendar'), /start time.*calendar/i);
          assert.match(await turn('yes'), /call/i);
          assert.ok(await processCall(tools));
          assert.equal(events, 0);
          if (mode !== 'early') {
            if (mode === 'revoked') await setup({ ...profile, calendar: false });
            await db().query("UPDATE bot_concierge_calls SET due_at=now() WHERE state='polling'");
            assert.ok(await processCall(tools));
          }
          await deliver();
          const reply = replies.at(-1)!;
          if (mode === 'ok') assert.match(reply, /Got you a table.*Added the start time to your calendar/i);
          else if (mode === 'calendar-failed' || mode === 'revoked')
            assert.match(reply, /Got you a table.*couldn’t verify the calendar entry/i);
          else assert.match(reply, /couldn’t verify a booking/i);
          assert.deepEqual(
            [dials, polls, events],
            [1, Number(mode !== 'early'), Number(['ok', 'calendar-failed'].includes(mode))],
          );
          assert.equal(await processCall(tools), false);
        }
      },
    );
    await calls.test('a disabled provider or STOP before dispatch prevents dialing', async () => {
      const request = await begin('Harbour Bistro');
      browser.concierge = { ...voice, enabled: () => false };
      assert.match(await turn(request), /calling is off|calls are off/i);
      await noDraft();
      assert.equal(await processCall(voice), false);
      browser.concierge = voice;
      assert.match(await turn(request), /4.*7pm.*call/i);
      assert.match(await turn('yea'), /call/i);
      await receive('stop-' + ++sequence, 'STOP');
      assert.equal(await processCall(voice), false);
      assert.deepEqual(outgoing, []);
      const job = await db().query('SELECT state,payload FROM bot_concierge_calls WHERE chat_id=$1', [
        metaChatId(account, peer),
      ]);
      assert.deepEqual(job.rows, [{ state: 'cancelled', payload: null }]);
    });
    await calls.test('changes require a new review and a lost dial receipt never retries', async () => {
      assert.match(await turn(await begin('Garden Cafe')), /4.*7pm.*saved name/i);
      assert.match(await turn('use a different name'), /what name/i);
      assert.match(await turn('Taylor Reed'), /4.*7pm.*call/i);
      const revised = await turn('actually for 2 in two days at 8pm instead');
      assert.match(revised, /2.*8pm.*call/i);
      assert.doesNotMatch(revised, /saved name/i);
      const { localZone } = await import('../src/zone');
      const { Temporal } = await import('@js-temporal/polyfill');
      const editedAt = transcript.at(-2)!.created_time;
      const revisedDate = Temporal.Instant.from(editedAt)
        .toZonedDateTimeISO(localZone('America/Vancouver', editedAt))
        .toPlainDate()
        .add({ days: 2 });
      assert.equal(await processCall(voice), false);
      assert.match(await turn('yea'), /call/i);
      const claims = await Promise.all([processCall(voice), processCall(voice)]);
      assert.equal(claims.filter(Boolean).length, 1);
      await deliver();
      assert.equal(outgoing.length, 1);
      assert.equal(outgoing[0].date, revisedDate.toString());
      assert.equal(outgoing[0].name, 'Taylor Reed');
      assert.equal(outgoing[0].party, 2);
      assert.equal(outgoing[0].time, '20:00');
      assert.match(replies.at(-1)!, /couldn’t verify.*before trying again/i);
      assert.equal(await processCall(voice), false);
    });
    await calls.test('a replacement worker revokes a stalled pre-dial authorization', async () => {
      assert.match(await turn(await begin('Sky Bistro')), /4.*7pm.*call/i);
      assert.match(await turn('yes'), /call/i);
      let mayResume: boolean | undefined;
      const stalled: Tools = {
        ...voice,
        start: async (request, approved, current) => {
          // Simulate an interrupted provider preflight and expiry without a sleep.
          await db().query(
            "UPDATE bot_concierge_calls SET due_at=now() WHERE chat_id=$1 AND state='dialing'",
            [metaChatId(account, peer)],
          );
          await processCall(voice);
          mayResume = approved && (await current!());
          if (mayResume) outgoing.push(request);
          return { status: 'uncertain' };
        },
      };
      assert(await processCall(stalled));
      await deliver();
      assert.match(replies.at(-1)!, /couldn’t verify/i);
      assert.equal(mayResume, false);
      assert.deepEqual(outgoing, []);
      assert.equal(await processCall(voice), false);
    });
  });
  await t.test(
    'saved details require a fresh quote and a direct yes, with one verified calendar write',
    async () => {
      const { writes, calendars, actors, queries } = await reset();
      await setup();
      const quote = await turn(start);
      assert.match(
        quote,
        /North Cuts in Coquitlam.*3pm for \$35 CAD.*saved name and number.*calendar.*Works for u\?/,
      );
      assert.deepEqual(queries, ['one']);
      assert.deepEqual([writes, calendars], [[], []]);
      const id = metaChatId(account, peer);
      const draft = (
        await db().query("SELECT id,payload FROM bot_actions WHERE chat_id=$1 AND state='draft'", [id])
      ).rows[0];
      assert.doesNotMatch(
        JSON.stringify(open('form:' + id + ':' + draft.id, draft.payload)),
        /Casey|5550123/,
      );
      assert.match(await turn('yea'), /Booked!.*3pm.*Confirmation #CUT-42.*Added to your calendar/);
      assert.deepEqual(writes, [shop.name]);
      assert.deepEqual(calendars, [shop.name]);
      assert.deepEqual(actors, [mac('reservation-actor', peer)]);
      await noDraft();
    },
  );
  await t.test('a partial profile asks only for the missing field, then waits for consent', async () => {
    const { writes, calendars } = await reset();
    await setup({ name: profile.name, area: profile.area, calendar: false });
    assert.match(await turn(start), /saved name.*your phone number/);
    assert.match(await turn('6045550123'), /Works for u\?/);
    assert.deepEqual(writes, []);
    assert.match(await turn('yes'), /^Booked!/);
    assert.deepEqual(writes, [shop.name]);
    assert.deepEqual(calendars, []);
    await noDraft();
  });
  await t.test(
    'calendar event uses only the saved private connection after a verified haircut',
    async (testCase) => {
      const graph = globalThis.fetch;
      const owner = salonCalendarOwner(profile.connection.ownerKey);
      const config = 'ac_gcal';
      const reads: string[] = [];
      const events: string[] = [];
      let id = profile.connection.id;
      process.env.HUGO_SALON_COMPOSIO_API_KEY = 'calendar-fixture';
      process.env.HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID = config;
      testCase.after(() => {
        delete process.env.HUGO_SALON_COMPOSIO_API_KEY;
        delete process.env.HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID;
      });
      testCase.mock.method(globalThis, 'fetch', async (url: string | URL, init: RequestInit) => {
        const target = new URL(url);
        if (target.origin !== 'https://backend.composio.dev') return graph(url, init);
        if (init.method === 'GET') {
          reads.push(target.searchParams.get('user_ids') ?? '');
          return Response.json({
            items: [
              {
                id,
                user_id: owner,
                status: 'ACTIVE',
                is_disabled: false,
                auth_config: { id: config, auth_scheme: 'OAUTH2', is_disabled: false },
                toolkit: { slug: 'googlecalendar' },
                experimental: { account_type: 'PRIVATE' },
              },
            ],
          });
        }
        const call = JSON.parse(String(init.body));
        events.push(call.connected_account_id);
        assert.equal(call.user_id, owner);
        assert.equal(call.method, 'POST');
        assert.equal(call.endpoint, 'https://www.googleapis.com/calendar/v3/calendars/primary/events');
        assert.equal(call.body.summary, 'Haircut at North Cuts');
        assert.equal(call.body.visibility, 'private');
        return Response.json({
          status: 201,
          data: { ...call.body, kind: 'calendar#event', status: 'confirmed' },
        });
      });
      for (const matches of [true, false]) {
        const { tools, writes } = await reset();
        await setup();
        tools.add = addSalonEvent;
        if (!matches) id = 'ca_different';
        assert.match(await turn(start), /Works for u\?/);
        assert.equal(reads.length, matches ? 0 : 1);
        const result = await turn('yea');
        assert.deepEqual(writes, [shop.name]);
        assert.match(
          result,
          matches ? /Booked!.*Added to your calendar/ : /Booked!.*couldn’t verify the calendar entry/,
        );
        assert.deepEqual(events, [profile.connection.id]);
        await noDraft();
      }
      assert.deepEqual(reads, [owner, owner]);
    },
  );
  await t.test(
    'explicit area and calendar preferences override saved values, only for this request',
    async () => {
      const { writes, calendars } = await reset();
      await setup({ ...profile, area: 'Vancouver' });
      assert.match(await turn(start + ' in Coquitlam'), /North Cuts.*calendar.*Works for u\?/);
      assert.match(await turn("yea, don't add it to my calendar"), /Booked!/);
      assert.deepEqual(writes, [shop.name]);
      assert.deepEqual(calendars, []);
      await noDraft();
    },
  );
  await t.test('no, pauses, ambiguous answers and a changed time never accept a previous offer', async () => {
    const { tools, writes, calendars } = await reset();
    await setup();
    assert.match(await turn(start), /Works for u\?/);
    assert.match(await turn('yes?'), /Works for u\?/);
    assert.match(await turn('wait'), /nothing booked/i);
    assert.match(await turn('go ahead'), /Works for u\?/);
    tools.find = async (_, w) => [{ id: 'late', start: w.from, priceCents: 4200 }];
    assert.match(await turn('yea, 4pm instead'), /4pm for \$42.*Works for u\?/);
    assert.match(await turn('no thanks'), /stopped|cancelled/);
    assert.deepEqual([writes, calendars], [[], []]);
    await noDraft();
  });
  await t.test('changed profile stops a queued yes before contact disclosure', async () => {
    for (const afterYes of [false, true]) {
      const { tools, writes, calendars } = await reset();
      await setup();
      let calls = 0;
      tools.book = async () => {
        calls++;
        return { status: 'failed' };
      };
      assert.match(await turn(start), /Works for u\?/);
      const update = () => setup({ ...profile, name: 'Taylor Shore', calendar: false });
      if (!afterYes) await update();
      await receive('cut-' + ++sequence, 'yea');
      if (afterYes) await update();
      await deliver();
      assert.match(replies.at(-1)!, /setup changed|closed|stopped/i);
      assert.equal(calls, 0);
      assert.deepEqual([writes, calendars], [[], []]);
      await noDraft();
    }
  });
  await t.test('the live quote, signed context and expiry all gate saved-profile booking', async () => {
    for (const testCase of ['edited', 'stale', 'missing'] as const) {
      const { writes, calendars } = await reset();
      await setup();
      assert.match(await turn(start), /Works for u\?/);
      if (testCase === 'edited') transcript.at(-1)!.message = 'Another question?';
      if (testCase === 'missing') haveHistory = false;
      if (testCase === 'stale')
        await db().query("UPDATE bot_actions SET created_at=now()-interval '11 minutes' WHERE chat_id=$1", [
          metaChatId(account, peer),
        ]);
      assert.doesNotMatch(await turn('yes'), /Booked!|Added to your calendar/);
      assert.deepEqual([writes, calendars], [[], []]);
      await noDraft();
    }
  });
  await t.test(
    'haircut DM carries the date through nearby, quotes a real price, and submits once',
    async () => {
      const { queries, writes, actors } = await reset();
      assert.equal(await turn(start), 'Gotcha, any specific barber or somewhere nearby?');
      assert.equal(await turn('somewhere nearby'), 'What city or neighbourhood should I look in?');
      assert.equal(queries.length, 0);
      assert.match(
        await turn('Coquitlam'),
        /North Cuts in Coquitlam.*3pm for \$35 CAD.*name and number.*book it\?/,
      );
      assert.deepEqual(queries, ['one']);
      assert.equal(reads.length, 0);
      assert.equal(writes.length, 0);
      assert.match(await turn('Casey Vale'), /phone number/);
      assert.equal(writes.length, 0);
      assert.match(await turn('604-555-0123'), /^Booked! Haircut at North Cuts.*3pm.*Confirmation #CUT-42/);
      assert.deepEqual(writes, [shop.name]);
      assert.equal(actors.length, 0);
      await noDraft();
      assert.match(await turn(start + ' in Coquitlam'), /North Cuts/);
      // A second history read inside one second hits the local Meta read
      // budget. The user must get an answer even when a write is blocked.
      assert.match(await turn(contact), /couldn’t verify this chat.*didn’t submit/i);
      await noDraft();
      await db().query('DELETE FROM bot_provider_calls');
      assert.match(await turn(start + ' in Coquitlam'), /North Cuts/);
      assert.match(await turn(contact), /couldn’t verify the booking/);
      assert.deepEqual(writes, [shop.name]);
    },
  );
  await t.test(
    'nearby uses a recent area from this peer, no cross-user inference, cancel erases all details',
    async () => {
      const { writes } = await reset();
      await turn(start);
      const id = metaChatId(account, peer);
      const thread = (await db().query<Thread>('SELECT * FROM threads WHERE id=$1', [id])).rows[0];
      await db().query('UPDATE threads SET history=$2 WHERE id=$1', [
        id,
        seal(id, [
          {
            senderId: thread.direct_peer,
            id: 'context',
            at: new Date(Date.now() - 1000).toISOString(),
            text: 'I’m in Coquitlam',
          },
          ...history(thread),
        ]),
      ]);
      assert.match(await turn('somewhere nearby'), /North Cuts.*3pm/);
      assert.match(await turn('6045550123'), /your name/);
      assert.match(await turn('cancel'), /cancelled/);
      assert.deepEqual(writes, []);
      await noDraft();
    },
  );
  await t.test(
    'two shops and the requested private calendar run concurrently, busy slots excluded and receipt verified first',
    async () => {
      const { tools, writes, actors, calendars, queries } = await reset();
      process.env.HUGO_SALON_VENUES = JSON.stringify([shop, second]);
      const check = tools.find;
      let started = 0;
      tools.find = async (v, w) => {
        started++;
        const [s] = await check(v, w);
        assert.equal(started, 2);
        assert.equal(actors.length, 1);
        return [
          { ...s, start: new Date(Date.parse(w.from) + (v.id === 'two' ? 3 : 2) * 3600000).toISOString() },
        ];
      };
      tools.busy = async (a, w) => {
        actors.push(a);
        if (actors.length > 1) return [];
        return [
          {
            from: new Date(Date.parse(w.from) + 135 * 60000).toISOString(),
            until: new Date(Date.parse(w.from) + 180 * 60000).toISOString(),
          },
        ];
      };
      const add = tools.add;
      tools.add = async (...args) => {
        assert.deepEqual(writes, [second.name]);
        return add(...args);
      };
      assert.match(
        await turn(start + ' in Coquitlam and check my calendar and add it to my calendar'),
        /West Cuts.*3pm/,
      );
      assert.equal(queries.length, 2);
      assert.equal(calendars.length, 0);
      assert.match(await turn(contact), /Booked!.*Added to your calendar/);
      assert.deepEqual(calendars, [second.name]);
      assert.deepEqual(actors, Array(3).fill(mac('reservation-actor', peer)));
      await noDraft();
    },
  );
  await t.test(
    'missing reference or uncertainty after the claim blocks calendar writes and another checkout',
    async () => {
      for (const mode of ['placeholder', 'missing', 'stale', 'failed', 'no-claim']) {
        const { tools, calendars } = await reset();
        await setup();
        tools.book = async (_, __, ___, claim) => {
          if (mode !== 'no-claim') assert.ok(await claim());
          if (mode === 'stale') return { status: 'unavailable' };
          if (mode === 'failed') return { status: 'failed' };
          return {
            status: 'confirmed',
            reference: mode === 'placeholder' ? 'TBD' : mode === 'missing' ? '' : 'CUT-42',
          };
        };
        assert.match(await turn(start), /Works for u/i);
        const reply = await turn('yes');
        assert.match(reply, /couldn’t verify.*before trying again/i);
        assert.match(reply, /I’ve reported this to the team\.$/);
        assert.doesNotMatch(reply, /https:|Booked!|calendar|confirmation #/i);
        assert.deepEqual(calendars, []);
        await noDraft();
      }
    },
  );
  await t.test('calendar unavailable needs an explicit choice, never infers a free slot', async () => {
    const { tools, writes } = await reset();
    tools.busy = async () => undefined;
    assert.match(await turn(start + ' in Coquitlam and check my calendar'), /without it/);
    assert.match(await turn('yes'), /North Cuts.*name and number/);
    assert.match(await turn('cancel'), /cancelled/);
    assert.equal(writes.length, 0);
  });
  await t.test('a change discards previous answers and requires the new quote', async () => {
    const { tools, writes } = await reset();
    assert.match(await turn(start + ' in Coquitlam'), /North Cuts.*3pm/);
    assert.match(await turn('Casey Vale'), /phone number/);
    tools.find = async (_, w) => [{ id: 'late', start: w.from, priceCents: 4200 }];
    assert.match(await turn('4pm instead'), /4pm for \$42.*name and number/);
    assert.match(await turn('6045550123'), /your name/);
    await turn('cancel');
    assert.deepEqual(writes, []);
    await noDraft();
  });
  await t.test(
    'unsupported areas, no opening, changed price, denied browser access, and lost receipt never claim success',
    async () => {
      const { tools } = await reset();
      assert.match(await turn(start + ' in Vancouver'), /maps\/search/);
      await noDraft();
      tools.find = async () => [];
      assert.match(await turn(start + ' in Coquitlam'), /other day or time/);
      await turn('cancel');
      for (const status of ['uncertain', 'unavailable', 'failed'] as const) {
        const { tools, calendars } = await reset();
        tools.book = async () => ({ status });
        assert.match(await turn(start + ' in Coquitlam and add it to my calendar'), /name and number/);
        const text = await turn(contact);
        assert.doesNotMatch(text, /Booked!|Confirmation #/);
        assert.match(text, /before trying again|changed|stopped/);
        assert.equal(calendars.length, 0);
        await noDraft();
      }
      const limited = await reset();
      limited.tools.find = async () => {
        throw Error('HTTP 429');
      };
      assert.match(await turn(start + ' in Coquitlam'), /couldn’t verify.*Nothing booked/);
      await noDraft();
    },
  );
  await t.test(
    'browser capacity is distinct from a sold-out calendar before a quote or a submission',
    async () => {
      const blocked = async (): Promise<never> => {
        throw new BrowserCapacityError();
      };
      const query = await reset();
      query.tools.find = blocked;
      assert.match(await turn(start + ' in Coquitlam'), /browser’s busy.*Nothing booked/);
      assert.deepEqual(query.writes, []);
      await noDraft();
      const submit = await reset();
      submit.tools.book = blocked;
      assert.match(await turn(start + ' in Coquitlam and add it to my calendar'), /name and number/);
      assert.match(await turn(contact), /browser’s busy.*Nothing booked/);
      assert.deepEqual(submit.calendars, []);
      assert.deepEqual(submit.writes, []);
      await noDraft();
    },
  );
  await t.test('a public calendar can report availability, never take contact details or book', async () => {
    const { tools, writes } = await reset();
    process.env.HUGO_SALON_SETMORE = '1';
    tools.publicSlots = async (w) => [{ id: String(Date.parse(w.from)), start: w.from, priceCents: 2500 }];
    await setup();
    assert.match(
      await turn(start + ' at 100 Stars'),
      /100 stars .*Coquitlam.*\$25 CAD.*reserved yet.*\nhttps:\/\/.*setmore\.com/,
    );
    await noDraft();
    delete process.env.HUGO_SALON_VENUES;
    const result = await turn(start + ' in Coquitlam');
    assert.match(result, /Coquitlam.*\$25 CAD.*reserved yet.*\nhttps:\/\/.*setmore\.com/);
    assert.doesNotMatch(result, /name and number|Booked!/);
    assert.match(result, /with Alex.*reserved yet/i);
    const target = new URL(result.split('\n').at(-1)!);
    assert.equal(target.searchParams.get('step'), 'user-details');
    assert.match(target.searchParams.get('slot') ?? '', /^\d{13}$/);
    assert.equal(target.searchParams.get('customer'), '');
    assert.doesNotMatch(target.href, /Casey|5550123/);
    await noDraft();
    tools.publicSlots = async () => {
      throw Error('HTTP 429');
    };
    assert.match(await turn(start + ' in Coquitlam'), /Nothing booked.*\nhttps:\/\/.*setmore\.com/);
    assert.equal(writes.length, 0);
    await noDraft();
    delete process.env.HUGO_SALON_SETMORE;
  });
  await t.test('100 Stars guest checkout only submits a reviewed slot after a direct yes', async (tc) => {
    const request = start + ' at 100 Stars';
    async function guest(saved = true) {
      const fixture = await reset();
      delete process.env.HUGO_SALON_VENUES;
      process.env.HUGO_CONCIERGE = '1';
      process.env.HUGO_SALON_SETMORE = '1';
      process.env.HUGO_SETMORE_GUEST = '1';
      process.env.HUGO_SETMORE_GUEST_CHAT = metaChatId(account, peer);
      if (saved) await setup();
      fixture.tools.publicSlots = async (w) => {
        const at = Date.parse(w.from) + 3 * 3600000;
        return [{ id: String(at), start: new Date(at).toISOString(), priceCents: 2500 }];
      };
      const book = tc.mock.method(fixture.tools, 'book');
      return { ...fixture, book };
    }
    tc.after(() => {
      delete process.env.HUGO_SETMORE_GUEST;
      delete process.env.HUGO_SETMORE_GUEST_CHAT;
      delete process.env.HUGO_SALON_SETMORE;
      delete process.env.HUGO_CONCIERGE;
    });
    await tc.test('a reviewed address does not require a model, a calendar or a booking', async () => {
      const { writes, calendars, book } = await guest(false);
      assert.match(
        await turn('hugo what’s the address of 100 stars barber shop in coquitlam?'),
        /403-100 Schoolhouse St, Coquitlam/i,
      );
      assert.equal(book.mock.callCount(), 0);
      assert.deepEqual([writes, calendars], [[], []]);
      await noDraft();
    });
    await tc.test('unscoped or other chats can only use the public booking link', async () => {
      for (const chat of ['', metaChatId(account, peer + '2')]) {
        const { writes, calendars, book } = await guest();
        process.env.HUGO_SETMORE_GUEST_CHAT = chat;
        assert.match(await turn(request), /finish booking here/i);
        assert.equal(book.mock.callCount(), 0);
        assert.deepEqual([writes, calendars], [[], []]);
        await noDraft();
      }
    });
    function review(text: string) {
      for (const field of [
        /100 stars/i,
        /Alex/i,
        /\$25 CAD/,
        /3pm/i,
        /cancel/i,
        /(?:one|1)[ -]h(?:ou)?r/i,
        /works for u\?/i,
      ])
        assert.match(text, field);
      assert.doesNotMatch(text, /booked!|confirmation #/i);
    }
    await tc.test(
      'saved details release once, then the verified receipt triggers one calendar write',
      async () => {
        const { tools, writes, calendars, starts, book } = await guest();
        const add = tools.add;
        tools.add = async (...args) => {
          assert.equal(writes.length, 1);
          return add(...args);
        };
        const offer = await turn(request);
        review(offer);
        assert.match(offer, /saved name and number/i);
        assert.match(offer, /calendar/i);
        assert.equal(book.mock.callCount(), 0);
        assert.deepEqual([writes, calendars], [[], []]);
        const receipt = await turn('yea');
        for (const field of [
          /Booked!/,
          /100 stars/i,
          /Alex/i,
          /3pm/,
          /Confirmation #CUT-42/,
          /added.*calendar/i,
        ])
          assert.match(receipt, field);
        assert.equal(book.mock.callCount(), 1);
        assert.equal(starts.length, 1);
        assert.deepEqual(book.mock.calls[0].arguments[1], {
          id: String(Date.parse(starts[0])),
          start: starts[0],
          priceCents: 2500,
        });
        assert.equal(writes.length, 1);
        assert.match(writes[0], /100 stars/i);
        assert.deepEqual(calendars, writes);
        await noDraft();
      },
    );
    await tc.test('contact details alone cannot approve the guest booking', async () => {
      const { writes, calendars, book } = await guest(false);
      assert.match(await turn(start), /barber|nearby/i);
      assert.match(await turn('100 Stars in Coquitlam'), /name and number/i);
      review(await turn(contact));
      assert.equal(book.mock.callCount(), 0);
      assert.deepEqual([writes, calendars], [[], []]);
      assert.match(await turn('yes'), /Booked!.*Confirmation #CUT-42/);
      assert.equal(writes.length, 1);
      assert.deepEqual(calendars, []);
      await noDraft();
    });
    await tc.test('a stale slot yields no booking or calendar event', async () => {
      const { tools, writes, calendars } = await guest();
      review(await turn(request));
      tools.book = async () => ({ status: 'unavailable' });
      const reply = await turn('yea');
      assert.match(reply, /changed|unavailable|no longer/i);
      assert.doesNotMatch(reply, /Booked!|Confirmation #|added.*calendar/i);
      assert.deepEqual([writes, calendars], [[], []]);
      await noDraft();
    });
    await tc.test('declining the quote or disabling checkout immediately revokes it', async () => {
      for (const disable of [false, true]) {
        const { writes, calendars, book } = await guest();
        review(await turn(request));
        if (disable) process.env.HUGO_SETMORE_GUEST = '0';
        const reply = await turn(disable ? 'yea' : 'cancel');
        assert.match(reply, /closed|stopped|cancelled|nothing booked/i);
        assert.equal(book.mock.callCount(), 0);
        assert.deepEqual([writes, calendars], [[], []]);
        await noDraft();
      }
    });
  });
  await t.test('missing Graph history and changed merchant config block contact disclosure', async () => {
    const { writes } = await reset();
    await turn(start + ' in Coquitlam');
    haveHistory = false;
    assert.match(await turn(contact), /couldn’t verify.*didn’t submit/i);
    assert.deepEqual(writes, []);
    await noDraft();
    haveHistory = true;
    await turn(start + ' in Coquitlam');
    process.env.HUGO_SALON_VENUES = JSON.stringify([{ ...shop, url: second.url }]);
    assert.match(await turn(contact), /closed/);
    assert.deepEqual(writes, []);
    await noDraft();
  });

  async function ordinaryBooking(table = false) {
    await reset();
    await setup();
    const spec = {
      label: table ? 'Sample Cafe' : 'Sample Studio',
      url: 'https://www.samplecafe.ca/booking',
      button: table ? 'Reserve' : 'Book appointment',
      savedDetailsFor: table ? 'restaurant' : 'fitness',
    };
    process.env.HUGO_REQUEST_FORMS = JSON.stringify([spec]);
    const page = {
      html:
        '<form method="post" action="/booking">' +
        (table ? '<input type="number" name="party_size" min="2" max="6" required>' : '') +
        '<input name="date" type="date" required><input name="time" type="time" required>' +
        '<input name="name" required><input name="phone" type="tel" required>' +
        '<button>' +
        spec.button +
        '</button></form>',
      posts: [] as URLSearchParams[],
      reads: 0,
      verified: true,
    };
    browser = async (url, post) => {
      assert.equal(url.href, spec.url);
      if (!post) {
        page.reads++;
        return page.html;
      }
      post.approval.dispatched = true;
      page.posts.push(new URLSearchParams(post.body));
      return '<output>Confirmed ' + (page.verified ? post.id : 'different') + '</output>';
    };
    return { spec, page };
  }
  await t.test('opted-in reservations and appointments wait for a direct yes after the review', async () => {
    for (const table of [true, false]) {
      const { page } = await ordinaryBooking(table);
      const first = await turn(
        table ? 'reserve a table at Sample Cafe for two' : 'book an appointment at Sample Studio',
      );
      assert.match(first, /date and time.*check with you/i);
      assert.doesNotMatch(first, /name|phone|number|as soon as/i);
      const review = await turn('tomorrow at 5pm');
      assert.match(
        review,
        /I can request.*Sample .*5pm.*saved name and number.*www\.samplecafe\.ca.*Works for u\?/,
      );
      if (table) assert.match(review, /Sample Cafe for 2/);
      assert.match(await turn('yes?'), /Works for u\?/);
      assert.match(await turn('change time'), /time/i);
      assert.match(await turn('6pm'), /6pm.*Works for u\?/);
      assert.equal(page.posts.length, 0);
      assert.match(await turn('yea'), /is confirmed at Sample .*6pm/);
      assert.equal(page.posts.length, 1);
      assert.equal(page.posts[0].get('name'), profile.name);
      assert.equal(page.posts[0].get('phone'), profile.phone);
      assert.equal(page.posts[0].get('time'), '18:00');
      await noDraft();
    }
  });
  await t.test(
    'new requests for the same slot after a confirmed or uncertain form cannot book twice',
    async () => {
      for (const table of [true, false]) {
        const { page } = await ordinaryBooking(table);
        const request = table
          ? 'reserve a table at Sample Cafe for two tomorrow at '
          : 'book an appointment at Sample Studio tomorrow at ';
        page.verified = table;
        assert.match(await turn(request + '3pm'), /3pm.*Works for u\?/);
        assert.match(await turn('yes'), table ? /is confirmed/i : /receipt.*before trying again/i);
        page.verified = true;
        // Isolate the one-second Graph read throttle from the durable booking guard.
        await db().query('DELETE FROM bot_provider_calls');
        assert.match(await turn(request + '3pm'), /3pm.*Works for u\?/);
        const retry = await turn('yes');
        assert.match(retry, /earlier request.*check with the venue/i);
        assert.doesNotMatch(retry, /confirmed|cancelled|https:/i);
        assert.equal(page.posts.length, 1);
        await db().query('DELETE FROM bot_provider_calls');
        assert.match(await turn(request + '4pm'), /4pm.*Works for u\?/);
        assert.match(await turn('yes'), /is confirmed.*4pm/i);
        assert.deepEqual(
          page.posts.map((body) => body.get('time')),
          ['15:00', '16:00'],
        );
        await noDraft();
      }
    },
  );
  await t.test('cancelling a draft never claims to cancel a merchant booking', async () => {
    const request = 'book an appointment at Sample Studio tomorrow at 3pm';
    for (const stage of ['draft', 'pending', 'interrupted']) {
      const { page } = await ordinaryBooking();
      assert.match(await turn(request), /Works for u\?/);
      if (stage !== 'draft') {
        const source = 'approval-' + ++sequence;
        await receive(source, 'yes');
        if (stage === 'interrupted') {
          const result = await db().query(
            "UPDATE deliveries SET status='unavailable',attempted_at=now() WHERE plan_id=$1 AND kind='reply'",
            [source],
          );
          assert.equal(result.rowCount, 1);
        }
      }
      const before = replies.length;
      await receive('stop-' + ++sequence, 'cancel my booking');
      if (stage === 'pending') assert(await deliverNext(api, undefined, browser));
      await deliver();
      assert.equal(replies.length, before + 1);
      const answer = replies.at(-1)!;
      if (stage === 'interrupted') {
        assert.match(answer, /can’t verify.*check with the venue/i);
        assert.doesNotMatch(answer, /cancelled|nothing booked|nothing sent/i);
      } else assert.match(answer, /cancelled the draft/i);
      assert.equal(page.posts.length, 0);
      await noDraft();
    }
  });
  await t.test(
    'ordinary form declines, changes, setup revocation and missing receipts never report success',
    async () => {
      for (const reason of ['declined', 'profile', 'config', 'changed', 'unconfirmed'] as const) {
        const { page, spec } = await ordinaryBooking();
        assert.match(
          await turn('book an appointment at Sample Studio tomorrow at 3pm'),
          /3pm.*Works for u\?/,
        );
        if (reason === 'profile') await setup({ ...profile, phone: undefined });
        if (reason === 'config')
          process.env.HUGO_REQUEST_FORMS = JSON.stringify([{ ...spec, savedDetailsFor: undefined }]);
        if (reason === 'changed') page.html += '<p>Deposit required</p>';
        if (reason === 'unconfirmed') page.verified = false;
        const result = await turn(reason === 'declined' ? 'nah thanks' : 'yes');
        assert.doesNotMatch(result, /is confirmed|Booked!/);
        if (reason === 'unconfirmed') assert.match(result, /receipt.*before trying again/);
        assert.equal(page.posts.length, reason === 'unconfirmed' ? 1 : 0);
        await noDraft();
      }
    },
  );
  await t.test(
    'sensitive and unsupported services can inspect a public form without creating a checkout',
    async () => {
      for (const request of ['Book me a dentist in town tomorrow', 'book me a massage tonight']) {
        const { spec, page } = await ordinaryBooking();
        const answer = await turn(request);
        assert.match(answer, /public booking link/i);
        assert.doesNotMatch(answer, /dentist|number|phone|email/i);
        await noDraft();
        const thread = (
          await db().query<Thread>('SELECT * FROM threads WHERE id=$1', [metaChatId(account, peer)])
        ).rows[0];
        assert.doesNotMatch(JSON.stringify(history(thread)), /dentist|massage/i);
        assert.match(await turn(spec.url), /finish on the original page.*haven’t submitted/i);
        await noDraft();
        assert.equal(page.reads, 1);
        assert.equal(page.posts.length, 0);
      }
      const { page } = await ordinaryBooking();
      assert.match(await turn('book me a haircut and a massage tomorrow'), /one service/);
      assert.equal(page.reads, 0);
      await noDraft();
    },
  );
});
