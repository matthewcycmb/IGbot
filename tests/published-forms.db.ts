// Signed Instagram DMs through the queue and delivery worker. Both Graph and the venue are fixtures.
import { Temporal } from '@js-temporal/polyfill';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { POST } from '../src/app/api/meta/route';
import { mac } from '../src/server/config';
import { controlDb, db, owner } from '../src/server/db';
import { deliverNext } from '../src/server/deliver';
import { metaBinding } from '../src/server/meta-config';
import { processNext, type Client } from '../src/server/process';
import type { FormTransport } from '../src/server/waitlist';

const signUp = {
  path: 'signup',
  request: 'sign me up',
  tool: 'sign_up',
  description: 'Sign up',
  button: 'Sign up',
  success: /signed up with Cove Studio/i,
};
type Flow = typeof signUp & { party?: string; time?: string };
const flows: Flow[] = [
  signUp,
  {
    path: 'waitlist',
    request: 'join the waitlist for 5',
    tool: 'join_waitlist',
    description: 'Join the waitlist',
    button: 'Join waitlist',
    party: '5',
    success: /on the waitlist at Cove Studio for 5/i,
  },
  {
    path: 'reserve',
    request: 'reserve a table for 3 tomorrow at 6pm',
    tool: 'reserve_table',
    description: 'Reserve a table',
    button: 'Reserve',
    party: '3',
    time: '18:00',
    success: /reservation is confirmed at Cove Studio for 3.*6pm/i,
  },
  {
    path: 'appointment',
    request: 'book an appointment tomorrow at 4pm',
    tool: 'book_appointment',
    description: 'Book an appointment',
    button: 'Book appointment',
    time: '16:00',
    success: /appointment is confirmed at Cove Studio.*4pm/i,
  },
];
const blocked = {
  changed: 'a link accompanied by new instructions cannot continue the signup',
  decline: 'a question and a refusal do not authorize a request',
  missing: 'a manual form stays on the merchant site',
  withdrawn: 'the merchant can revoke permission after the review',
  disabled: 'disabling published forms invalidates a pending review',
  mismatch: 'a different receipt ID cannot confirm this request',
};

test('merchant-published forms in private DMs without a configured endpoint', async (t) => {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    !/^\/[\w-]+_test$/.test(url.pathname)
  )
    throw Error('Use a local test database ending in _test');
  const schema = 'published_forms_' + randomBytes(10).toString('hex');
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
    HUGO_CONCIERGE: '1',
    HUGO_WEB_AGENT: '1',
    HUGO_LINK_CHECKOUT: '1',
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

  const message = (id: string, text: string, self: boolean) => ({
    id,
    message: text,
    created_time: new Date().toISOString(),
    from: { id: self ? account : peer },
    to: { data: [{ id: self ? peer : account }] },
  });
  const transcript: ReturnType<typeof message>[] = [];

  const replies: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
    const dest = new URL(input);
    assert.equal(dest.origin, 'https://graph.facebook.com');
    if (init.method === 'GET') {
      if (dest.pathname.endsWith('/conversations'))
        return Response.json({
          data: [{ id: 'chat', participants: { data: [{ id: account }, { id: peer }] } }],
        });
      assert.equal(dest.pathname, '/v27.0/chat');
      return Response.json({ id: 'chat', messages: { data: [...transcript].reverse() } });
    }
    assert.equal(init.method, 'POST');
    assert.equal(dest.pathname, '/v27.0/' + account + '/messages');
    const body = JSON.parse(String(init.body));
    assert.equal(body.recipient.id, peer);
    if (body.sender_action) return Response.json({ recipient_id: peer });
    const id = randomUUID();
    replies.push(body.message.text);
    transcript.push(message(id, body.message.text, true));
    return Response.json({ recipient_id: peer, message_id: id });
  });
  const forbidden = async () => assert.fail('Unexpected Unipile request');
  const api: Client = {
    account: forbidden,
    chat: forbidden,
    chats: forbidden,
    messages: forbidden,
    reactions: forbidden,
    send: forbidden,
  };

  async function scenario(flow: Flow, mode: 'accept' | 'followup' | keyof typeof blocked) {
    peer = String(BigInt(peer) + 1n);
    transcript.length = 0;
    await db().query('DELETE FROM bot_provider_calls; DELETE FROM bot_web_budget');
    const venue = 'https://www.samplecafe.ca/' + flow.path;
    const email = flow.path === 'signup';
    let optedIn = mode !== 'missing';
    const posts: URLSearchParams[] = [];
    let reads = 0;
    const browser: FormTransport = async (url, post) => {
      if (post) {
        posts.push(new URLSearchParams(post.body));
        assert.equal(url.href, venue);
        post.approval.dispatched = true;
        return '<output>Confirmed ' + (mode === 'mismatch' ? 'another-id' : post.id) + '</output>';
      }
      assert.equal(url.href, venue);
      reads++;
      return `<h1>Cove Studio</h1>
        <form method="post" toolname="${flow.tool}" tooldescription="${flow.description}" ${optedIn ? 'toolautosubmit' : ''}>
          ${flow.party ? '<input name="party_size" type="number" min="1" max="10" required>' : ''}
          ${flow.time ? '<input name="date" type="date" required><input name="time" type="time" required>' : ''}
          <input name="name" required>
          ${email ? '<input name="email" type="email" required>' : '<input name="phone" type="tel" required>'}
          <button>${flow.button}</button>
        </form>`;
    };
    async function turn(text: string) {
      const before = replies.length;
      const mid = randomUUID();
      transcript.push(message(mid, text, false));
      const messaging = [
        { sender: { id: peer }, recipient: { id: account }, timestamp: Date.now(), message: { mid, text } },
      ];
      const body = JSON.stringify({ object: 'instagram', entry: [{ id: account, messaging }] });
      const signature = createHmac('sha256', secret).update(body).digest('hex');
      const signed = () =>
        POST(
          new Request('https://bot.example/api/meta', {
            method: 'POST',
            body,
            headers: { 'x-hub-signature-256': 'sha256=' + signature },
          }),
        );
      assert.equal((await signed()).status, 200);
      assert(await processNext(api, undefined, browser));
      assert(await deliverNext(api, undefined, browser));
      if (text === 'yes') {
        // A retried Instagram webhook must never dispatch a second POST.
        assert.equal((await signed()).status, 200);
        assert.equal(await processNext(api, undefined, browser), false);
      }
      assert.equal(await deliverNext(api, undefined, browser), false);
      assert.equal(replies.length, before + 1);
      const reply = replies.at(-1)!;
      assert.doesNotMatch(reply, /Casey|5550123|example\.org/i);
      return reply;
    }
    const tomorrow = Temporal.Now.plainDateISO('America/Vancouver').add({ days: 1 }).toString();
    if (mode === 'followup' || mode === 'changed') {
      assert.match(await turn(flow.request), /link.*\?/i);
      assert.equal(reads, 0);
      assert.equal(posts.length, 0);
      if (mode === 'changed') {
        const reply = await turn('don’t submit, just look ' + venue);
        assert.doesNotMatch(reply, /your name|your email|works for u|signed up with/i);
        assert.equal(posts.length, 0);
        return;
      }
    }
    const prompt = await turn(mode === 'followup' ? venue : flow.request + ' ' + venue);
    assert(reads > 0, prompt);
    assert.equal(posts.length, 0);
    if (mode === 'missing') {
      assert.match(prompt, /finish.*page|original page|haven’t submitted/i);
      assert.doesNotMatch(prompt, /your name|phone number|your email|works for u/i);
      return;
    }
    const fields = email ? /name and email/i : /name and phone number/i;
    assert.match(prompt, fields);
    assert.match(prompt, /ask before sending anything to www\.samplecafe\.ca/i);
    const review = await turn(email ? 'Casey Vale, guest@example.org' : 'Casey Vale, 6045550123');
    assert.match(review, /Cove Studio.*www\.samplecafe\.ca.*Works for u\?/is);
    assert.match(review, fields);
    if (flow.party) assert(review.includes('for ' + flow.party), review);
    if (flow.time) assert.match(review, flow.time === '18:00' ? /6pm/ : /4pm/);
    if (mode === 'decline') assert.match(await turn('yes?'), /Works for u\?/i);
    assert.equal(posts.length, 0);
    const priorReads = reads;
    if (mode === 'withdrawn') optedIn = false;
    if (mode === 'disabled') process.env.HUGO_PUBLISHED_FORMS = '0';
    const result = await turn(mode === 'decline' ? 'no' : 'yes').finally(() => {
      delete process.env.HUGO_PUBLISHED_FORMS;
    });
    if (mode === 'decline' || mode === 'withdrawn' || mode === 'disabled') {
      if (mode === 'withdrawn') assert(reads > priorReads);
      else assert.match(result, /cancel|stop|closed/i);
      assert.doesNotMatch(result, flow.success);
      assert.equal(posts.length, 0);
      return;
    }
    assert.equal(posts.length, 1, result);
    assert.deepEqual(
      [...posts[0].entries()].sort(),
      Object.entries({
        name: 'Casey Vale',
        ...(email ? { email: 'guest@example.org' } : { phone: '+16045550123' }),
        ...(flow.party && { party_size: flow.party }),
        ...(flow.time && { date: tomorrow, time: flow.time }),
      }).sort(),
    );
    if (mode === 'mismatch') {
      assert.doesNotMatch(result, flow.success);
      assert.match(result, /receipt.*before trying again/i);
    } else assert.match(result, flow.success);
  }
  for (const flow of flows) {
    await t.test(flow.button, () => scenario(flow, 'accept'));
    await t.test(flow.button + ' with the link in a second DM', () => scenario(flow, 'followup'));
  }
  for (const mode of Object.keys(blocked) as (keyof typeof blocked)[])
    await t.test(blocked[mode], () => scenario(signUp, mode));
});
