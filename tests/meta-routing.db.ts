// Real queue and database, isolated schema. All Graph and Unipile calls are in memory.
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, describe, mock, test } from 'node:test';
import OpenAI from 'openai';
import { POST } from '../src/app/api/meta/route';
import type { RemoteMessage } from '../src/provider';
import { hugoReady, monitorSnapshot } from '../src/server/hugo-monitor';
import { resetAfterGap, status as dashboard } from '../src/server/account';
import { createBotAI, type BotAI, type BotInput } from '../src/server/bot-ai';
import { CloudWake, drainCloud, recoverWorkers, wakeCloud } from '../src/server/cloud';
import { mac, open } from '../src/server/config';
import { clearData, configureDirectMessages, controlDb, db, owner, transaction } from '../src/server/db';
import { deliverNext } from '../src/server/deliver';
import { ingest } from '../src/server/inbox';
import { metaChatId, metaReady } from '../src/server/meta-config';
import { MetaError } from '../src/server/meta-client';
import { checkMetaRoute, metaStatus } from '../src/server/meta-routing';
import { processNext, type Client } from '../src/server/process';
import { taskReports } from '../src/server/task-reports';
import { pendingSupport } from '../src/server/support';

const schema = 'meta_routing_' + randomBytes(10).toString('hex');
const account = 'uni-account',
  self = 'uni-bot',
  group = 'group-1',
  dm = 'direct-1';
const metaId = '17841400000000001',
  peer = '9007199254740993',
  app = '120001',
  handle = 'hugothedog.co';
const secret = randomBytes(16).toString('hex'),
  token = randomBytes(32).toString('hex');
const messages: RemoteMessage[] = [];
const seen: BotInput[] = [];
const uniCalls: string[] = [],
  uniSends: string[] = [],
  graphCalls: string[] = [];
const graphSends: { recipient: { id: string }; message: { text: string }; reply_to?: { mid: string } }[] = [];
const actions: unknown[] = [];
let actionResult: (() => Promise<Response>) | undefined;
let sendGate: (() => Promise<void>) | undefined;
let created = false,
  username = handle,
  subscription = app;
const api: Client = {
  account: async (id) => ({ id, userId: self, active: true, name: handle }),
  chat: async (_, id) => {
    uniCalls.push(id);
    return { id, group: id === group, name: 'demo' };
  },
  chats: async () => ({ items: [] }),
  messages: async (_, id) => {
    uniCalls.push(id);
    return messages.filter((m) => m.chatId === id);
  },
  reactions: async (_, id) => {
    uniCalls.push(id);
    return [];
  },
  send: async (_, id, text) => {
    uniCalls.push(id);
    uniSends.push(text);
    return { id: 'uni-' + uniSends.length };
  },
};
const ai: BotAI = {
  async decide(input) {
    seen.push(input);
    return { kind: 'answer', text: 'try charades' };
  },
  async restaurants() {
    return 'test';
  },
};
async function graphFetch(input: string | URL, init: RequestInit = {}) {
  const url = new URL(input);
  const request = init.method + ' ' + url.pathname;
  graphCalls.push(request);
  assert.equal(
    url.origin,
    process.env.META_LOGIN === 'unified' ? 'https://graph.facebook.com' : 'https://graph.instagram.com',
  );
  assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + token);
  assert(!url.href.includes(token));
  if (request === 'GET /v27.0/me') return Response.json({ user_id: metaId, username });
  if (request === 'GET /v27.0/me/assigned_instagram_accounts')
    return Response.json({
      data: [
        { id: '12000', username: 'other' },
        { id: metaId, username },
      ],
    });
  if (request === 'GET /v27.0/' + metaId + '/subscribed_apps')
    return Response.json({
      data: [{ id: subscription, subscribed_fields: ['messages', 'message_reactions'] }],
    });
  if (request === 'POST /v27.0/' + metaId + '/messages') {
    const sent = JSON.parse(String(init.body));
    if ('sender_action' in sent) {
      actions.push(sent);
      return actionResult?.() ?? Response.json({ recipient_id: sent.recipient.id });
    }
    graphSends.push(sent);
    await sendGate?.();
    return Response.json({ recipient_id: sent.recipient.id, message_id: 'graph-' + graphSends.length });
  }
  assert.fail('Unexpected request');
}
function entry(mid: string, text = 'hugo', senderId = peer) {
  return {
    sender: { id: senderId },
    recipient: { id: metaId },
    timestamp: Date.now(),
    message: { mid, text },
  };
}
async function webhook(messaging: unknown[], key = secret) {
  const body = JSON.stringify({ object: 'instagram', entry: [{ id: metaId, time: Date.now(), messaging }] });
  const signature = 'sha256=' + createHmac('sha256', key).update(body).digest('hex');
  const res = await POST(
    new Request('https://bot.example/api/meta', {
      method: 'POST',
      body,
      headers: { 'x-hub-signature-256': signature, 'content-type': 'application/json' },
    }),
  );
  assert.equal(res.status, key === secret ? 200 : 401);
}
async function activate() {
  await webhook([entry('probe')]);
  process.env.META_DM_MODE = 'active';
  await checkMetaRoute();
  const o = await owner();
  assert(metaReady(o), o.meta_issue ?? 'cutover not ready');
}
async function uni(chatId: string, id: string, text = 'hugo') {
  const message = { chatId, id, self: false, senderId: 'friend', text, at: new Date().toISOString() };
  messages.push(message);
  await ingest({ kind: 'new', accountId: account, eventId: 'uni-' + id, message });
}
async function seed(chat: string) {
  await db().query(
    `INSERT INTO threads(id,name,is_group,selected,bot_approved,started_at,synced,direct_peer)
 VALUES ($1,'test',$2,true,true,now()-interval '3 seconds',true,$3)`,
    [chat, chat === group, chat === group ? null : mac('participant', JSON.stringify([chat, 'friend']))],
  );
}
async function drain(model = ai) {
  for (let i = 0; i < 10; i++) if (!(await processNext(api, model))) return;
  assert.fail('queue did not drain');
}
async function deliver() {
  const res = await db().query(
    "SELECT 1 FROM deliveries WHERE status='pending' AND kind='reply' AND due_at<=now()",
  );
  assert.equal(res.rowCount, 1);
  assert(await deliverNext(api));
  assert.equal(await deliverNext(api), false);
}
describe('official private inbox and Unipile groups', () => {
  before(async () => {
    const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
    if (
      !url ||
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !/^\/[\w-]+_test$/.test(url.pathname)
    )
      throw Error('Use a local database ending in _test');
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env = {
      NODE_ENV: 'test',
      DATABASE_URL: url.href,
      APP_SECRET: randomBytes(32).toString('hex'),
      APP_ORIGIN: 'https://bot.example',
      PILOT_INVITE: randomBytes(32).toString('hex'),
      APPROVED_SCOPE: 'bot',
      IGBOT_DIRECT_MESSAGES: '1',
      BOT_HANDLE: handle,
      UNIPILE_API_KEY: 'fake',
      UNIPILE_WEBHOOK_SECRET: 'fake',
      META_IG_ACCOUNT_ID: metaId,
      META_IG_APP_ID: app,
      META_IG_ACCESS_TOKEN: token,
      META_APP_SECRET: secret,
      META_VERIFY_TOKEN: randomBytes(32).toString('hex'),
      META_GRAPH_VERSION: 'v27.0',
    };
    mock.method(globalThis, 'fetch', graphFetch);
    const result = (
      await db().query("SELECT current_database() AS name,current_setting('search_path') AS path")
    ).rows[0];
    assert.deepEqual(result, { name: url.pathname.slice(1), path: schema });
    await db().query('CREATE SCHEMA ' + schema);
    created = true;
    assert.equal((await db().query('SELECT current_schema() AS name')).rows[0].name, schema);
    await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  });
  after(async () => {
    mock.restoreAll();
    if (!created) return;
    try {
      await db().query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await Promise.all([db().end(), controlDb().end()]);
    }
  });
  beforeEach(async () => {
    sendGate = undefined;
    actionResult = undefined;
    actions.length = 0;
    process.env.META_LOGIN = 'instagram';
    process.env.META_DM_MODE = 'verify';
    username = handle;
    subscription = app;
    seen.length =
      messages.length =
      uniCalls.length =
      uniSends.length =
      graphCalls.length =
      graphSends.length =
        0;
    await transaction(async (c) => {
      await clearData(c);
      await c.query(
        'DELETE FROM bot_meta_invalid; DELETE FROM bot_request_budget; DELETE FROM bot_provider_calls',
      );
      await c.query(
        "UPDATE organizer SET active=true,account_id=$1,self_id=$2,bot_handle=$3,timezone='UTC',bot_direct_since=now()-interval '5 seconds',enabled_at=now()-interval '5 seconds'",
        [account, self, handle],
      );
      await configureDirectMessages(c);
    });
  });

  test('a signed human handoff replaces queued replies and the operator gets the same reference', async () => {
    await activate();
    await webhook([entry('old', 'How do we play charades?')]);
    await drain();
    const handoff = entry('human', 'talk to a human');
    await webhook([handoff]);
    await drain();
    await webhook([handoff, entry('details', 'personal information stays in the inbox')]);
    await drain();
    assert(await deliverNext(api));
    await deliver();
    const [ticket] = (await pendingSupport())!;
    assert.equal(graphSends.length, 1);
    assert(graphSends[0].message.text.includes(ticket.reference));
    assert.match(graphSends[0].message.text, /paused/);
    assert.equal(seen.length, 1);
    assert.equal(uniSends.length, 0);
    await webhook([entry('unsubscribe', 'UNSUBSCRIBE')]);
    await drain();
    await webhook([entry('late', 'delete my data')]);
    await drain();
    assert.equal((await pendingSupport())?.length, 2);
    assert.equal(await deliverNext(api), false);
    assert.equal(graphSends.length, 1);
  });
  test('a failed model call is reported at delivery and STOP cancels a pending failure reply', async () => {
    await db().query('DELETE FROM bot_monitor_alerts');
    await activate();
    const model: BotAI = {
      ...ai,
      async decide() {
        throw Object.assign(Error('private provider error'), {
          status: 429,
          code: 'api_key_spend_limit_exceeded',
        });
      },
    };
    await webhook([entry('first', 'how do we play charades?')]);
    await drain(model);
    assert.deepEqual(await taskReports(), []);
    await deliver();
    assert.equal(graphSends.length, 1);
    assert.match(graphSends[0].message.text, /I can still set reminders\. I’ve reported this to the team\.$/);
    const reports = await taskReports();
    assert.equal(reports?.length, 1);
    assert.equal(reports?.[0].title, 'Model budget exhausted');
    assert.doesNotMatch(JSON.stringify(reports), /provider error|charades|spend_limit/);
    await webhook([entry('again', 'how do we play poker?')]);
    await drain(model);
    await webhook([entry('stop', 'stop')]);
    await drain(model);
    assert.equal(await deliverNext(api), false);
    assert.equal(graphSends.length, 1);
    assert.deepEqual(await taskReports(), reports);
  });

  test('one-time checkout links are delivered, then excluded from follow-up context', async () => {
    await activate();
    const link = 'https://bot.example/checkout#' + 'x'.repeat(43);
    await webhook([entry('one', 'how do we play charades?')]);
    await drain({
      ...ai,
      async decide() {
        return { kind: 'answer', text: 'Finish here.\n' + link };
      },
    });
    await deliver();
    assert.ok(graphSends[0].message.text.includes(link));
    await webhook([entry('two', 'what else should we play?')]);
    await drain();
    assert.equal(seen.length, 1);
    assert.ok(seen[0].history.some((message) => message.text === 'Finish here.'));
    assert.ok(!JSON.stringify(seen).includes(link));
  });

  test('private waitlist links reach the customer but never chat memory, tools or follow-up context', async () => {
    await activate();
    const key = randomBytes(32).toString('base64url');
    const link = 'https://bot.example/waitlist#' + key;
    const wrapped = 'https://l.instagram.com/?u=' + encodeURIComponent(encodeURIComponent(link));
    await webhook([entry('one', 'how do we play charades?')]);
    await drain({
      ...ai,
      async decide() {
        return { kind: 'answer', text: 'Finish here.\n' + link };
      },
    });
    await deliver();
    assert.ok(graphSends[0].message.text.includes(link));
    await webhook([entry('two', 'can you check ' + link), entry('three', 'hugo check ' + wrapped)]);
    await drain();
    assert.equal(await deliverNext(api), false);
    assert.equal(seen.length, 0);
    const { rows } = await db().query('SELECT id, history FROM threads WHERE history IS NOT NULL');
    assert.equal(rows.length, 1);
    assert(!JSON.stringify(open(rows[0].id, rows[0].history)).includes(key));
    await webhook([entry('four', 'what else should we play?')]);
    await drain();
    assert.equal(seen.length, 1);
    assert.ok(seen[0].history.some((message) => message.text === 'Finish here.'));
    assert(!JSON.stringify(seen).includes(key));
  });

  test('personal setup is optional, one-time and restricted to a signed private sender', async (t) => {
    process.env.HUGO_PERSONAL_SETUP = '1';
    t.after(() => {
      delete process.env.HUGO_PERSONAL_SETUP;
    });
    await activate();
    const chat = async (id: string, text: string, who = peer) => {
      await webhook([entry(id, text, who)]);
      await drain();
      await deliver();
      return graphSends.at(-1)!.message;
    };
    const welcome = (await chat('hi', 'hey hugo')) as unknown as {
      attachment: { payload: { text: string; buttons: { url?: string; title: string }[] } };
    };
    assert.deepEqual(
      welcome.attachment.payload.buttons.map((b) => b.title),
      ['Set up Hugo', 'Maybe later'],
    );
    assert.match(
      welcome.attachment.payload.text,
      /^hey, i'm hugo 🐶 your ai personal assistant\.[\s\S]*what can i help with\?$/,
    );
    const link = welcome.attachment.payload.buttons[0].url!;
    assert.match(link, /^https:\/\/bot\.example\/connect#[\w-]{43}$/);
    assert.equal(seen.length, 0);
    assert.equal('attachment' in (await chat('hi2', 'hello')), false);
    const before = graphSends.length;
    const modelCalls = seen.length;
    await webhook([entry('hidden', 'hey link 123456')]);
    await drain();
    assert.equal(await deliverNext(api), false);
    assert.equal(graphSends.length, before);
    assert.equal(seen.length, modelCalls);
    const intro = await chat('intro', 'hugo how do i get started?');
    assert.match(intro.text, /verify your email for automatic receipts/i);
    assert.match(intro.text, /https:\/\/bot\.example\/connect#[\w-]{43}/);
    assert.equal(seen.length, modelCalls);
    const plain = await chat('another', 'setup link');
    assert.match(plain.text, /https:\/\/bot\.example\/connect#[\w-]{43}/);
    assert.ok(!plain.text.includes(link));
    const { POST: setup, GET: callback } = await import('../src/app/api/hugo-connect/route');
    let cookie = '';
    const post = async (body: object, origin = 'https://bot.example') => {
      const r = await setup(
        new Request('https://bot.example/api/hugo-connect', {
          method: 'POST',
          headers: { cookie, origin, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      assert.match(r.headers.get('cache-control') ?? '', /no-store/);
      if (r.ok && r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie')!.split(';')[0];
      return { status: r.status, ...(await r.json()) };
    };
    assert.equal((await post({ action: 'begin', token: link.split('#')[1] })).state, 'expired');
    const begin = { action: 'begin', token: plain.text.split('#').at(-1) };
    assert.equal((await post(begin, 'https://foreign.example')).status, 403);
    const { code, tag, state } = await post(begin);
    assert.equal(state, 'pending');
    assert.match(code, /^\d{6}$/);
    assert.ok(cookie);
    const session = cookie;
    assert.equal((await post(begin)).state, 'expired');
    cookie = session;
    const save = {
      action: 'save',
      name: 'Rae',
      area: 'Coquitlam',
      phone: '604-555-0123',
      calendar: false,
      tag,
    };
    assert.equal((await post(save)).status, 403);
    await chat('cross', 'link ' + code, '10000000000001234');
    assert.equal((await post({ action: 'status', tag })).state, 'pending');
    await chat('code', 'link ' + code);
    assert.equal((await post({ action: 'status', tag })).state, 'ready');
    assert.equal((await post({ ...save, tag: 'a'.repeat(43) })).state, 'expired');
    assert.equal((await post({ ...save, phone: '123' })).status, 400);
    assert.equal((await post({ ...save, phone: '+44 604 555 0123' })).status, 400);
    assert.equal((await post({ ...save, phone: '+1\u202f(604)\u00a0555\u20110123' })).phone, '+16045550123');
    assert.equal((await post({ ...save, calendar: true })).status, 400);
    for (const email of [
      'rae',
      'rae@example.org\nBCC:bob@example.org',
      'a'.repeat(246) + '@example.org',
      false,
    ])
      assert.equal((await post({ ...save, email })).status, 400);
    assert.equal((await post({ ...save, password: 'never save this' })).status, 400);
    const address = 'rae+bookings@example.org';
    assert.equal((await post({ ...save, email: '  ' + address + '  ' })).email, address);
    assert.equal((await post({ ...save, email: '' })).email, '');
    assert.equal((await post({ ...save, email: address })).email, address);
    // An older tab omitting email must preserve it.
    assert.equal((await post(save)).phone, '+16045550123');
    assert.equal((await post({ action: 'status', tag })).name, 'Rae');
    assert.equal((await post({ action: 'status', tag })).email, address);
    const stored = (await db().query('SELECT preferences FROM bot_customer_profiles')).rows;
    assert.ok(stored.length);
    assert(stored.every((row) => !row.preferences.includes(Buffer.from(address))));
    const secrets = process.env;
    process.env = {
      ...secrets,
      HUGO_CALENDAR_LINK_KEY: 'link-test',
      HUGO_SALON_COMPOSIO_API_KEY: 'calendar-test',
      HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID: 'ac_gcal',
    };
    t.after(() => {
      process.env = secrets;
      delete process.env.HUGO_PERSONAL_SETUP;
    });
    let cb = '',
      user = '',
      revoked = 0,
      gets = 0;
    t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
      assert.equal(new URL(input).origin, 'https://backend.composio.dev');
      if (init.method === 'POST') {
        const data = JSON.parse(String(init.body));
        user = data.user_id;
        cb = data.callback_url + '&status=success&connected_account_id=ca_1';
        assert.ok(!cb.includes(peer));
        return Response.json({
          redirect_url: 'https://connect.composio.dev/link/abc',
          connected_account_id: 'ca_1',
          expires_at: new Date(Date.now() + 60000).toISOString(),
        });
      }
      if (init.method === 'DELETE') {
        revoked++;
        return Response.json({ success: true });
      }
      gets++;
      return Response.json({
        id: 'ca_1',
        user_id: user,
        toolkit: { slug: 'googlecalendar' },
        auth_config: { id: 'ac_gcal', auth_scheme: 'OAUTH2', is_disabled: false },
        status: 'ACTIVE',
        is_disabled: false,
        experimental: { account_type: 'PRIVATE' },
      });
    });
    const linkCalendar = () => post({ action: 'connectCalendar', tag });
    assert.equal((await linkCalendar()).url, 'https://connect.composio.dev/link/abc');
    assert.equal((await linkCalendar()).status, 429);
    const back = async (url: string, cookie: string) =>
      (await callback(new Request(url, { headers: { cookie } }))).headers.get('Location');
    assert.equal(await back(cb, ''), '/connect?calendar=failed');
    assert.equal(await back(cb + '&state=bad', cookie), '/connect?calendar=failed');
    assert.equal(gets, 0);
    assert.equal(await back(cb, cookie), '/connect?calendar=connected');
    assert.equal(await back(cb, cookie), '/connect?calendar=failed');
    assert.equal(gets, 1);
    const linked = await post({ action: 'status', tag });
    assert.equal(linked.email, address);
    assert.ok(linked.calendarConnected && !linked.calendar && linked.name === 'Rae');
    assert.ok(!JSON.stringify(linked).includes('ca_1'));
    assert.ok((await post({ ...save, calendar: true })).calendar);
    const disconnected = await post({ action: 'disconnectCalendar', tag });
    assert.equal(disconnected.email, address);
    assert.ok(!disconnected.calendarConnected && !disconnected.calendar);
    assert.equal(revoked, 1);
    await linkCalendar();
    assert.equal(await back(cb, cookie), '/connect?calendar=connected');
    assert.equal((await post({ action: 'forget', tag })).state, 'forgotten');
    assert.equal(revoked, 2);
    cookie = session;
    assert.equal((await post({ action: 'status' })).state, 'expired');
    assert.ok(!JSON.stringify(seen).includes(code));
    assert(!JSON.stringify(seen).includes(address));
    assert(!JSON.stringify(graphSends).includes(address));
    t.mock.restoreAll();
    const again = await chat('settings', 'update my booking details');
    assert.ok('attachment' in again);
    const later = await chat('skip', 'maybe later');
    assert.match(later.text, /set up Hugo/);
  });
  for (const kind of ['disconnected', 'interrupted'] as const)
    test(
      kind + ' Unipile preserves only bound signed Meta DMs, including queued replies and credential renewal',
      async (t) => {
        process.env.META_LOGIN = 'unified';
        process.env.OPENAI_API_KEY = 'fake';
        t.after(() => {
          delete process.env.OPENAI_API_KEY;
        });
        await activate();
        await db().query('UPDATE organizer SET worker_at=now()');
        await seed(group);
        await uni(group, 'group', 'hugo tell a joke');
        await webhook([entry('before', 'what is a puffin?')]);
        await ingest({ kind, accountId: account, eventId: 'outage' });
        assert.equal((await owner()).active, false);
        assert.equal(await hugoReady(), false);
        assert.equal(await hugoReady(true), true);
        assert((await monitorSnapshot()).alerts.includes('unipile_disconnected'));
        await drain();
        await deliver();
        assert.equal(graphSends.length, 1);
        await db().query("UPDATE organizer SET meta_checked_at=now()-interval '3 hours'");
        assert.equal(await hugoReady(true), false);
        await checkMetaRoute();
        assert.equal(await hugoReady(true), true);
        await webhook([entry('after', 'what does it eat?')]);
        await drain();
        assert.equal(seen.length, 2);
        assert(seen[1].history.some((m) => m.text === 'what is a puffin?'));
        await transaction(async (c) => {
          await c.query('UPDATE organizer SET active=true,interrupted=false');
          await resetAfterGap(c, true);
        });
        await deliver();
        assert.equal(graphSends.length, 2);
        assert.equal(uniCalls.length, 0);
        assert.equal((await owner()).unipile_offline, false);
        await ingest({ kind, accountId: account, eventId: 'down2' });
        await db().query('UPDATE organizer SET paused=true');
        assert.equal(await hugoReady(true), false);
        await webhook([entry('blocked', 'hello?')]);
        await drain();
        assert.equal(await deliverNext(api), false);
        await ingest({ kind: 'removed', accountId: account, eventId: 'bye' });
        assert.equal(await hugoReady(true), false);
        assert.equal((await owner()).account_id, null);
      },
    );
  for (const testCase of ['success', 'denied', 'slow'] as const) {
    test(
      'native DM typing during generation, one real reply when action is ' + testCase,
      { timeout: 6500 },
      async () => {
        process.env.META_LOGIN = 'unified';
        await activate();
        const pulse = Promise.withResolvers<Response>();
        const waitForCount = async (n: number) => {
          for (let i = 0; i < 150 && actions.length < n; i++) await new Promise((r) => setTimeout(r, 10));
          assert.equal(actions.length, n);
        };
        actionResult = async () => {
          if (testCase === 'denied') return Response.json({ error: { code: 10 } }, { status: 403 });
          if (testCase === 'slow' && actions.length === 1) return pulse.promise;
          return Response.json({ recipient_id: peer });
        };
        await webhook([entry('typing-test', 'how do we play charades?')]);
        await drain({
          ...ai,
          async decide(input) {
            await waitForCount(1);
            assert.equal(graphSends.length, 0);
            return ai.decide(input);
          },
        });
        // In the slow case typing_on remains in flight through actual delivery.
        await deliver();
        pulse.resolve(Response.json({ recipient_id: peer }));
        const values = testCase === 'denied' ? ['typing_on'] : ['typing_on', 'typing_off'];
        await waitForCount(values.length);
        assert.deepEqual(
          actions,
          values.map((sender_action) => ({ recipient: { id: peer }, sender_action })),
        );
        assert.equal(graphSends.length, 1);
        assert.equal(graphSends[0].message.text, 'Try charades');
        assert.deepEqual(uniCalls, []);
        assert.equal((await db().query('SELECT 1 FROM bot_meta_invalid')).rowCount, 0);
      },
    );
  }
  test(
    'a worker sends immediately but settles typing before the invocation freezes',
    { timeout: 6000 },
    async () => {
      process.env.META_LOGIN = 'unified';
      await activate();
      await webhook([entry('idle-in-transaction', 'how do we play charades?')]);
      const started = Promise.withResolvers<void>(),
        finish = Promise.withResolvers<Response>();
      actionResult = async () => {
        if (actions.length === 1) {
          started.resolve();
          return Response.json({ recipient_id: peer });
        }
        return finish.promise;
      };
      let ended = false;
      const work = drainCloud(api, Date.now() + 4000, undefined, undefined, undefined, false, {
        ...ai,
        async decide(input) {
          await started.promise;
          return ai.decide(input);
        },
      }).finally(() => {
        ended = true;
      });
      try {
        for (let i = 0; i < 200 && (!graphSends.length || actions.length < 2); i++)
          await new Promise((r) => setTimeout(r, 10));
        assert.equal(graphSends.length, 1);
        assert.equal(actions.length, 2);
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(ended, false);
      } finally {
        finish.resolve(Response.json({ recipient_id: peer }));
        await work;
      }
      assert(ended);
      assert.equal(
        (
          await db().query(
            'select count(*)::int as n from bot_provider_calls where completed_at is null and not held',
          )
        ).rows[0].n,
        0,
      );
    },
  );
  test('quick answers and verified stops do not emit delayed typing actions', async () => {
    await activate();
    await webhook([entry('quick')]);
    await drain();
    await deliver();
    await webhook([entry('stop', 'stop')]);
    await drain();
    await new Promise((r) => setTimeout(r, 240));
    assert.deepEqual(actions, []);
    assert.equal(graphSends.length, 1);
  });
  // Each iteration gets the same isolated beforeEach reset and a new pair
  // of promises. Opt in to repeated races without slowing down ordinary QA.
  const race = (name: string, run: () => Promise<void>) => {
    const count = process.env.IGBOT_REPEAT_RACES === '1' ? 100 : 1;
    for (let i = 0; i < count; i++) test(count === 1 ? name : name + ' #' + (i + 1), run);
  };
  race('an independent answer can start before another chat gets its receipt', async () => {
    await activate();
    await webhook([entry('earlier', 'what can we play?')]);
    await drain();
    const modelStarted = Promise.withResolvers<void>();
    const receipt = Promise.withResolvers<void>();
    const sendStarted = Promise.withResolvers<void>();
    sendGate = () => {
      sendStarted.resolve();
      return receipt.promise;
    };
    await webhook([entry('other', 'what do pandas eat?', '332')]);
    const model = {
      ...ai,
      async decide(input: BotInput) {
        modelStarted.resolve();
        await receipt.promise;
        return ai.decide(input);
      },
    };
    const work = drainCloud(api, Date.now() + 5000, undefined, undefined, undefined, false, model);
    try {
      const both = Promise.all([modelStarted.promise, sendStarted.promise]);
      const timeout = new Promise((resolve) => setTimeout(resolve, 2000).unref());
      assert(Array.isArray(await Promise.race([both, timeout])), 'both stages must start');
      assert.equal(graphSends.length, 1);
    } finally {
      receipt.resolve();
      await work;
    }
    assert.deepEqual(
      graphSends.map((s) => s.recipient.id),
      [peer, '332'],
    );
  });
  race('a lost Meta receipt never causes a repeat send or a synthetic confirmation', async () => {
    await activate();
    await webhook([entry('lost', 'what can we play?')]);
    await drain();
    sendGate = async () => {
      throw Error('lost response');
    };
    assert(await deliverNext(api));
    await webhook([entry('lost', 'what can we play?')]);
    await drain();
    assert.equal(await deliverNext(api), false);
    assert.equal(graphSends.length, 1);
    const row = (await db().query('SELECT status,provider_id,reply_body FROM deliveries')).rows[0];
    assert.deepEqual(row, { status: 'unavailable', provider_id: null, reply_body: null });
  });
  test('a dispatch followed by a failed database commit still records a restriction', async (t) => {
    await activate();
    await webhook([entry('late-restriction', 'what can we play?')]);
    await drain();
    const pool = db();
    let failCommit = false;
    // Fail only the preflight transaction, after the HTTP request starts.
    const acquire = (client: import('pg').PoolClient) => {
      const query = client.query.bind(client);
      t.mock.method(client, 'query', (sql: string, ...args: unknown[]) => {
        if (sql === 'COMMIT' && failCommit) {
          failCommit = false;
          return Promise.reject(Error('commit interrupted'));
        }
        return Reflect.apply(query, client, [sql, ...args]);
      });
    };
    pool.once('acquire', acquire);
    sendGate = async () => {
      failCommit = true;
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw new MetaError('restriction');
    };
    await assert.rejects(deliverNext(api), /commit interrupted/);
    assert.equal((await owner()).enforced, true);
    assert.equal(graphSends.length, 1);
  });
  test('consecutive local holds drain without another webhook or cron', async () => {
    await activate();
    process.env.META_TEXT_SEND_RPS = '2';
    try {
      await webhook([entry('one', 'what can we play?')]);
      await drain();
      await deliver();
      await webhook([entry('two', 'what can we play?', '333')]);
      await drain();
      await db().query(`INSERT INTO bot_provider_calls(account_key,route,started_at,status,reminder)
        SELECT account_key,route,clock_timestamp(),200,true FROM bot_provider_calls WHERE status=200 AND route LIKE 'Meta POST%/messages' LIMIT 1`);
      await db().query(
        "UPDATE bot_provider_calls SET started_at=clock_timestamp()-interval '550 milliseconds' WHERE NOT reminder",
      );
      await drainCloud(api, Date.now() + 5000, undefined, undefined, undefined, false, ai);
      assert.equal(graphSends.length, 2);
      assert((await db().query('SELECT 1 FROM bot_provider_calls WHERE held')).rows.length >= 2);
    } finally {
      delete process.env.META_TEXT_SEND_RPS;
    }
  });
  test('local send contention leaves replies queued without history reads and respects STOP', async () => {
    await activate();
    process.env.META_TEXT_SEND_RPS = '2';
    try {
      for (const sender of ['331', '332', '333']) {
        await webhook([entry('held-' + sender, 'what can we play?', sender)]);
        await drain();
        if (sender === '331') assert(await deliverNext(api));
        else {
          await db().query('UPDATE bot_provider_calls SET started_at=clock_timestamp() WHERE NOT held');
          assert.equal(await deliverNext(api), false);
        }
      }
      assert.equal(graphSends.length, 1);
      assert.equal(
        (await db().query("SELECT 1 FROM deliveries WHERE status='pending' AND defer_until IS NULL"))
          .rowCount,
        2,
      );
      await webhook([entry('held-stop', 'stop', '332')]);
      await drain();
      await db().query("UPDATE bot_provider_calls SET started_at=now()-interval '2 seconds'");
      await deliver();
      assert.deepEqual(
        graphSends.map((s) => s.recipient.id),
        ['331', '333'],
      );
      assert(!graphCalls.some((c) => c.includes('/conversations')));
    } finally {
      delete process.env.META_TEXT_SEND_RPS;
    }
  });
  for (const stop of [false, true]) {
    race(
      'a slow Meta receipt frees the data connection and ' +
        (stop ? 'cannot undo STOP' : 'keeps follow-ups in order'),
      async () => {
        await activate();
        await webhook([entry('first', 'what can we play?')]);
        await drain();
        const dispatched = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        sendGate = () => {
          dispatched.resolve();
          return resume.promise;
        };
        const sending = deliverNext(api);
        try {
          await dispatched.promise;
          for (let i = 0; i < 50 && db().idleCount < db().totalCount; i++)
            await new Promise((r) => setTimeout(r, 5));
          assert.equal(db().idleCount, db().totalCount, 'Graph is waiting with a database connection');
          await webhook([entry('next', stop ? 'stop' : 'how do we play that?')]);
          if (!stop) {
            assert.equal(await processNext(api, ai), false);
            assert.equal(await deliverNext(api), false);
          } else await drain();
        } finally {
          resume.resolve();
          await sending;
        }
        const {
          rows: [row],
        } = await db().query('SELECT stopped,history FROM threads');
        assert.equal(graphSends.length, 1);
        assert.equal(row.stopped, stop);
        if (stop) assert.equal(row.history, null);
        else {
          await drain();
          assert(seen.at(-1)?.history.some((m) => m.senderId === 'owner' && /charades/i.test(m.text)));
        }
        assert.equal((await db().query("SELECT 1 FROM deliveries WHERE status='sending'")).rowCount, 0);
      },
    );
  }
  test('simultaneous serverless wakes scale a signed batch and release their slots', async () => {
    await activate();
    await webhook(Array.from({ length: 8 }, (_, i) => entry('wake-' + i, 'hugo', String(300 + i))));
    await db().query('UPDATE bot_cloud_control SET enabled=true');
    const previous = process.env;
    process.env = {
      ...previous,
      HUGO_CLOUD: '1',
      HUGO_ACCOUNT_ID: account,
      BOT_EXCLUDED_USER: 'other',
      OPENAI_API_KEY: 'fake',
      HUGO_MAX_WORKERS: '3',
    };
    try {
      const deadline = Date.now() + 10000;
      await Promise.all([wakeCloud(deadline), wakeCloud(deadline)]);
      assert.equal(graphSends.length, 8);
      assert.equal(new Set(graphSends.map((s) => s.recipient.id)).size, 8);
      const released = await db().query(
        "SELECT slot,expires_at<=now() AS free FROM bot_worker_leases WHERE claim<>'00000000-0000-0000-0000-000000000000'",
      );
      assert.equal(released.rowCount, 3);
      assert(released.rows.every((row) => row.free));
      assert.equal((await db().query('SELECT id FROM events WHERE body IS NOT NULL')).rowCount, 0);
    } finally {
      process.env = previous;
      await db().query('UPDATE bot_cloud_control SET enabled=false');
    }
  });
  for (const [orphanedAI, free] of [
    [false, 0],
    [true, 0],
    [true, 2],
  ] as const)
    test(
      'a cron overlapping a lost timer worker reclaims ' +
        (orphanedAI ? 'an abandoned AI claim' : 'a queued message') +
        ' with ' +
        free +
        ' spare slots',
      async () => {
        const { claimWorkers, refreshWorker, releaseWorker, workerDemand } =
          await import('../src/server/worker-leases');
        await activate();
        await webhook([entry('handoff')]);
        const previous = process.env;
        await db().query('UPDATE bot_cloud_control SET enabled=true');
        process.env = {
          ...previous,
          HUGO_CLOUD: '1',
          HUGO_ACCOUNT_ID: account,
          BOT_EXCLUDED_USER: 'other',
          OPENAI_API_KEY: 'fake',
          HUGO_MAX_WORKERS: String(free + 1),
        };
        const [held] = await claimWorkers(1);
        try {
          assert.deepEqual(await workerDemand(), { ready: 1, free });
          await db().query(
            "UPDATE bot_worker_leases SET expires_at=clock_timestamp()+interval '500 milliseconds' WHERE slot=$1",
            [held.slot],
          );
          if (orphanedAI) {
            await db().query(
              "UPDATE events SET ai_claim=gen_random_uuid(),run_at=clock_timestamp()+interval '750 milliseconds' WHERE body IS NOT NULL",
            );
            assert.deepEqual(await workerDemand(), { ready: 0, free });
          }
          await recoverWorkers(Date.now() + 8000, true);
          assert.equal(await refreshWorker(held), false);
          assert.deepEqual(await workerDemand(), { ready: 0, free: free + 1 });
          assert.deepEqual(
            graphSends.map((s) => s.recipient.id),
            [peer],
          );
        } finally {
          process.env = previous;
          await releaseWorker(held);
          await db().query('UPDATE bot_cloud_control SET enabled=false');
        }
      },
    );

  test('only the primary tick requests additional workers, at most two, and only for a backlog', async (t) => {
    await activate();
    await webhook(Array.from({ length: 6 }, (_, i) => entry('handoff-' + i, 'hugo', String(300 + i))));
    const previous = process.env;
    const wakes: Request[] = [];
    t.mock.method(globalThis, 'fetch', (input: string, init: RequestInit) => {
      if (input === 'https://hugo-instagram.vercel.app/api/hugo-run') {
        wakes.push(new Request(input, init));
        return Promise.resolve(new Response(null, { status: 202 }));
      }
      return graphFetch(input, init);
    });
    await db().query('UPDATE bot_cloud_control SET enabled=true');
    process.env = {
      ...previous,
      NODE_ENV: 'production',
      HUGO_CLOUD: '1',
      HUGO_ACCOUNT_ID: account,
      BOT_EXCLUDED_USER: 'other',
      OPENAI_API_KEY: 'fake',
      HUGO_MAX_WORKERS: '6',
      HUGO_INSTANCE_WORKERS: '1',
      CRON_SECRET: 'c'.repeat(40),
      APP_ORIGIN: 'https://hugo-instagram.vercel.app',
      VERCEL: '1',
      VERCEL_ENV: 'production',
      VERCEL_PROJECT_PRODUCTION_URL: 'hugo-instagram.vercel.app',
      VERCEL_DEPLOYMENT_ID: 'dpl_fixture',
    };
    try {
      await recoverWorkers(Date.now() + 6000, true);
      assert.equal(wakes.length, 2);
      for (const wake of wakes) {
        assert.equal(wake.method, 'POST');
        assert.equal(wake.headers.get('authorization'), 'Bearer ' + process.env.CRON_SECRET);
        assert.equal(wake.headers.get('x-hugo-deployment'), 'dpl_fixture');
        assert.equal(wake.redirect, 'error');
        assert.equal(await wake.text(), '');
      }
      assert.equal(graphSends.length, 6);
      await recoverWorkers(Date.now() + 6000, true);
      assert.equal(wakes.length, 2);
      process.env.HUGO_CLOUD = '0';
      await webhook(Array.from({ length: 4 }, (_, i) => entry('child-' + i, 'hugo', String(410 + i))));
      process.env.HUGO_CLOUD = '1';
      await recoverWorkers(Date.now() + 6000);
      assert.equal(wakes.length, 2);
      assert.equal(graphSends.length, 10);
    } finally {
      process.env = previous;
      await db().query('UPDATE bot_cloud_control SET enabled=false');
    }
  });

  test('an idle instance leaves the timer to slot one on another instance', async (t) => {
    const { claimWorkers, releaseWorker } = await import('../src/server/worker-leases');
    await activate();
    await webhook([entry('waiting')]);
    await db().query("UPDATE events SET run_at=now()+interval '4 seconds' WHERE body IS NOT NULL");
    await db().query('UPDATE bot_cloud_control SET enabled=true');
    const [held] = await claimWorkers(1);
    assert.equal(held.slot, 1);
    const previous = process.env;
    const sleep = t.mock.method(CloudWake.prototype, 'sleep', async () => {
      throw Error('unexpected sleep');
    });
    process.env = {
      ...previous,
      HUGO_CLOUD: '1',
      HUGO_ACCOUNT_ID: account,
      BOT_EXCLUDED_USER: 'other',
      OPENAI_API_KEY: 'fake',
      HUGO_MAX_WORKERS: '2',
    };
    try {
      await wakeCloud(Date.now() + 10000);
      assert.equal(sleep.mock.callCount(), 0);
      assert.equal(
        (await db().query('SELECT slot FROM bot_worker_leases WHERE expires_at>now()')).rowCount,
        1,
      );
    } finally {
      process.env = previous;
      await releaseWorker(held);
      await db().query('UPDATE bot_cloud_control SET enabled=false');
    }
  });
  test('a broken preparation backs off without blocking another chat or allowing overtaking', async () => {
    await activate();
    await webhook([entry('first'), entry('next'), entry('other', 'hugo', '457')]);
    const id = metaChatId(metaId, peer);
    await db().query(
      "UPDATE events SET body=decode('deadbeef','hex') WHERE id=(SELECT id FROM events WHERE chat_id=$1 ORDER BY occurred_at,queue_order LIMIT 1)",
      [id],
    );
    await drain();
    const queued = async () =>
      (
        await db().query(
          'SELECT retries, body IS NULL AS consumed FROM events WHERE chat_id=$1 ORDER BY queue_order',
          [id],
        )
      ).rows;
    assert.deepEqual(await queued(), [
      { retries: 1, consumed: false },
      { retries: 0, consumed: false },
    ]);
    await deliver();
    assert.equal(graphSends[0].recipient.id, '457');
    for (let n = 2; n <= 4; n++) {
      await db().query('UPDATE events SET run_at=now() WHERE chat_id=$1 AND retries>0', [id]);
      assert(await processNext(api, ai));
    }
    assert.deepEqual(await queued(), [
      { retries: 4, consumed: true },
      { retries: 0, consumed: false },
    ]);
    await drain();
    await deliver();
    assert.equal(graphSends[1].recipient.id, peer);
  });

  test('a verified opt-out can pass a stalled message, cancelling the backoff', async () => {
    await activate();
    await webhook([entry('blocked')]);
    await db().query("UPDATE events SET retries=1,run_at=now()+interval '1 minute' WHERE body IS NOT NULL");
    await webhook([entry('halt', 'stop')]);
    await drain();
    assert.equal(
      (await db().query('SELECT stopped FROM threads WHERE id=$1', [metaChatId(metaId, peer)])).rows[0]
        .stopped,
      true,
    );
    assert.equal((await db().query('SELECT 1 FROM events WHERE body IS NOT NULL')).rowCount, 0);
    assert.equal(graphSends.length, 0);
  });

  test('worker leases grow across separate chats, expire and fence stale claimants', async () => {
    const { claimWorkers, releaseWorker, refreshWorker } = await import('../src/server/worker-leases');
    await activate();
    await webhook([entry('first'), entry('second')]);
    const one = await claimWorkers(4);
    assert.equal(one.length, 1);
    await releaseWorker(one[0]);
    await webhook(Array.from({ length: 9 }, (_, i) => entry('more' + i, 'hugo', String(300 + i))));
    const leases = (await Promise.all([claimWorkers(4), claimWorkers(4), claimWorkers(4)])).flat();
    assert.equal(new Set(leases.map((l) => l.slot)).size, 6);
    assert.equal(leases.length, 6);
    assert.equal((await claimWorkers(1)).length, 0);
    const old = leases.pop()!;
    await db().query("UPDATE bot_worker_leases SET expires_at=now()-interval '1 second' WHERE slot=$1", [
      old.slot,
    ]);
    const [next] = await claimWorkers(2);
    assert.equal(old.slot, next.slot);
    assert.notEqual(next.claim, old.claim);
    assert.equal(await refreshWorker(old), false);
    await releaseWorker(old);
    assert.equal(await refreshWorker(next), true);
    await Promise.all([...leases, next].map(releaseWorker));
    assert.equal((await db().query('SELECT 1 FROM bot_worker_leases WHERE expires_at>now()')).rowCount, 0);
  });

  test('verification authenticates a fresh inbound DM and stores only proof while Unipile stays live', async () => {
    await webhook([entry('forged')], token);
    await webhook([entry('echo', 'hugo', metaId), { ...entry('stale'), timestamp: Date.now() - 600000 }]);
    assert(!(await owner()).meta_probe_at);
    await webhook([entry('probe', 'verification text')]);
    const status = await metaStatus(await owner());
    assert(status.verifiedAt);
    assert.equal(status.route, 'unipile');
    assert.equal((await dashboard('operator')).profile?.meta?.route, 'unipile');
    assert.equal((await dashboard(null)).profile, undefined);
    assert.equal((await db().query('SELECT 1 FROM threads UNION ALL SELECT 1 FROM events')).rowCount, 0);
    assert.deepEqual(graphCalls, []);
    await uni(dm, 'hello');
    await drain();
    await deliver();
    assert.deepEqual(uniSends, ['Yeah? What’s up?']);
    assert.deepEqual(graphSends, []);
  });
  test('activation requires fresh webhook proof, correct identity and a subscription for this app', async () => {
    process.env.META_DM_MODE = 'active';
    await checkMetaRoute();
    assert.equal((await owner()).meta_issue, 'webhook');
    assert.deepEqual(graphCalls, []);
    process.env.META_DM_MODE = 'verify';
    await webhook([entry('probe')]);
    process.env.META_DM_MODE = 'active';
    username = 'someoneelse';
    await checkMetaRoute();
    assert.equal((await owner()).meta_issue, 'identity');
    subscription = '1222';
    username = handle;
    await checkMetaRoute();
    assert.equal((await owner()).meta_issue, 'subscriptions');
    subscription = app;
    await seed(dm);
    await db().query('UPDATE threads SET stopped=true,muted=true');
    await checkMetaRoute();
    assert.equal((await owner()).meta_issue, 'existing_chats');
    assert.equal((await metaStatus(await owner())).route, 'unipile');
  });
  test('a pending Unipile reminder blocks cutover and stays available for cancellation in its own DM', async () => {
    await webhook([entry('probe')]);
    await uni(dm, 'task', 'remind me in 10 minutes to stretch');
    await drain();
    await deliver();
    process.env.META_DM_MODE = 'active';
    await checkMetaRoute();
    assert.equal((await owner()).meta_issue, 'existing_chats');
    assert.equal((await metaStatus(await owner())).route, 'unipile');
    await webhook([entry('cancel', 'cancel reminder')]);
    await uni(dm, 'cancel', 'cancel reminder');
    await drain();
    await deliver();
    assert.match(uniSends[1], /cancelled/i);
    assert.deepEqual(graphSends, []);
    await checkMetaRoute();
    assert(metaReady(await owner()));
  });
  test('Unified Login requires its own signed proof and uses only the assigned Instagram account', async () => {
    await webhook([entry('instagram-probe')]);
    process.env.META_LOGIN = 'unified';
    process.env.META_DM_MODE = 'active';
    await checkMetaRoute();
    assert.equal((await owner()).meta_issue, 'webhook');
    assert.deepEqual(graphCalls, []);
    process.env.META_DM_MODE = 'verify';
    await activate();
    await webhook([entry('test')]);
    await drain();
    await deliver();
    assert.deepEqual(graphCalls, [
      'GET /v27.0/me/assigned_instagram_accounts',
      'GET /v27.0/' + metaId + '/subscribed_apps',
      'POST /v27.0/' + metaId + '/messages',
    ]);
    assert.equal(graphSends[0].recipient.id, peer);
    assert(!Object.hasOwn(graphSends[0], 'reply_to'), 'Live Meta rejects quoted private replies');
    assert.deepEqual(uniCalls, []);
  });
  test('signed DM delivers once despite replay, concurrent retries and a mirrored Unipile DM', async () => {
    await seed(dm);
    await activate();
    const msg = entry('hello');
    await Promise.all([webhook([msg]), webhook([msg])]);
    await uni(dm, 'hello');
    await uni('unseen-private', 'other');
    await drain();
    await deliver();
    await webhook([msg]);
    await drain();
    assert.equal(await deliverNext(api), false);
    assert.equal(graphSends.length, 1);
    assert.equal(graphSends[0].recipient.id, peer);
    assert.equal(graphSends[0].message.text, 'Yeah? What’s up?');
    assert(!Object.hasOwn(graphSends[0], 'reply_to'));
    assert.deepEqual(uniCalls, []);
    assert.equal((await db().query('SELECT 1 FROM bot_direct_probes')).rowCount, 0);
    const chat = metaChatId(metaId, peer);
    const {
      rows: [row],
    } = await db().query('SELECT id,meta_recipient FROM threads WHERE meta_recipient IS NOT NULL');
    assert.equal(row.id, chat);
    assert(!row.id.includes(peer));
    assert(!row.meta_recipient.includes(peer));
    const profile = (await dashboard('operator')).profile!;
    assert.equal(profile.meta?.route, 'meta');
    const usage = profile.endpoints?.find((e) => e.route === 'Meta POST /{account_id}/messages');
    assert.equal(usage?.day, 1);
    assert.equal(usage?.failures, 0);
    assert(!JSON.stringify(profile).includes(peer));
    assert.equal((await dashboard(null)).profile, undefined);
    assert.equal(
      (
        await db().query(
          "SELECT 1 FROM bot_provider_calls WHERE route='Meta POST /{account_id}/messages' AND status=200",
        )
      ).rowCount,
      1,
    );
  });
  test('redeliveries of the same message ID cannot refresh the private reply window', async () => {
    await activate();
    const message = entry('same-id');
    const last = async () => (await db().query('SELECT inbound_at FROM bot_meta_windows')).rows[0].inbound_at;
    await webhook([message]);
    const firstAt = await last();
    await webhook([{ ...message, timestamp: Date.now() + 3000 }]);
    assert.deepEqual(await last(), firstAt);
    await drain();
    await deliver();
    // Even after normal expiry of the raw queue, the message mark remains.
    await db().query('DELETE FROM events WHERE body IS NULL');
    await webhook([{ ...message, timestamp: Date.now() + 3000 }]);
    assert.deepEqual(await last(), firstAt);
    assert.equal(await processNext(api, ai), false);
    assert.equal(await deliverNext(api), false);
    assert.equal(graphSends.length, 1);
  });
  test('Unipile cannot inject a stop into a private Meta chat and still serves approved groups', async () => {
    await seed(group);
    await activate();
    await webhook([entry('hello')]);
    const chat = metaChatId(metaId, peer);
    await uni(chat, 'spoof', 'stop');
    await drain();
    await deliver();
    assert.equal(graphSends.length, 1);
    await uni(group, 'group-1');
    await drain();
    await deliver();
    assert.deepEqual(uniSends, ['Yeah? What’s up?']);
    assert(uniCalls.every((id) => id === group));
    assert.equal(graphSends.length, 1);
  });
  test('a follow-up reuses only this private DM history even with another DM in between', async () => {
    await activate();
    const other = '9007199254740992';
    for (const item of [
      entry('question', 'what can we play?'),
      entry('private', 'who invented football?', other),
      entry('followup', 'how do we play it?'),
    ]) {
      await webhook([{ ...item, timestamp: Date.now() }]);
      await drain();
      await deliver();
    }
    assert.deepEqual(
      graphSends.map((m) => m.recipient.id),
      [peer, other, peer],
    );
    assert.equal(seen.length, 3);
    assert(seen.every((input) => input.direct && input.addressed));
    assert.deepEqual(
      seen[1].history.map((m) => m.id),
      ['private'],
    );
    assert.deepEqual(
      seen[2].history.map((m) => m.id),
      ['question', 'graph-1', 'followup'],
    );
    assert.deepEqual(uniCalls, []);
  });
  test('cross-account messages, group payloads, echoes and late pre-cutover messages cannot create a thread', async () => {
    const old = { ...entry('old'), timestamp: Date.now() - 2000 };
    await activate();
    await webhook([
      old,
      { ...entry('foreign'), recipient: { id: '112233' } },
      { ...entry('group'), is_group: true },
      { ...entry('echo'), message: { mid: 'echo', text: 'hugo', is_echo: true } },
      { ...entry('future'), timestamp: Date.now() + 45000 },
    ]);
    await webhook([entry('invalid-signature')], token);
    assert.equal(
      (
        await db().query(
          'SELECT 1 FROM threads UNION ALL SELECT 1 FROM events UNION ALL SELECT 1 FROM bot_meta_windows',
        )
      ).rowCount,
      0,
    );
    assert.equal(await processNext(api, ai), false);
    assert.equal(await deliverNext(api), false);
    assert.deepEqual(graphSends, []);
    assert.deepEqual(uniCalls, []);
  });
  test('speaker perspective in the bio test DM survives the queue and expired history', async () => {
    await activate();
    const source = entry('bio', 'Hugo can u remind me in 5 mins to do my bio test');
    await webhook([source]);
    await drain();
    await deliver();
    assert.match(graphSends[0].message.text, /^Got it, .* I’ll remind you to do your bio test\.$/);
    const { rows } = await db().query(
      "SELECT due_at FROM deliveries WHERE kind='chat_reminder' AND status='pending'",
    );
    assert.equal(rows.length, 1);
    assert.equal(+rows[0].due_at, source.timestamp + 300_000);
    await db().query(
      "UPDATE threads SET history=NULL; UPDATE deliveries SET due_at=now() WHERE kind='chat_reminder'",
    );
    assert(await deliverNext(api));
    assert.equal(graphSends[1].message.text, 'Quick reminder 👋\nDo your bio test');
    assert.equal(await deliverNext(api), false);
    assert.equal(seen.length, 0);
    assert.deepEqual(uniCalls, []);
  });

  test('edits and unsends revoke scheduled replies and reminders without extending the send window', async () => {
    await activate();
    const msg = entry('source', 'remind me in 10 minutes to stretch');
    await webhook([msg]);
    await drain();
    const pending = async () =>
      (await db().query("SELECT 1 FROM deliveries WHERE status='pending'")).rowCount;
    const last = async () => (await db().query('SELECT inbound_at FROM bot_meta_windows')).rows[0].inbound_at;
    assert.equal(await pending(), 2);
    const at = await last();
    const { sender, recipient } = msg;
    await webhook([
      {
        sender,
        recipient,
        timestamp: Date.now(),
        message_edit: { mid: 'source', text: 'instead remind me to cook', num_edit: 1 },
      },
    ]);
    await drain();
    assert.deepEqual(await last(), at);
    assert.equal(await pending(), 0);
    await webhook([entry('next')]);
    await drain();
    const nextAt = await last();
    assert.equal(await pending(), 1);
    await webhook([{ sender, recipient, timestamp: Date.now(), message: { mid: 'next', is_deleted: true } }]);
    await drain();
    assert.deepEqual(await last(), nextAt);
    assert.equal(await pending(), 0);
    assert.equal(await deliverNext(api), false);
    assert.deepEqual(graphSends, []);
    assert.deepEqual(uniCalls, []);
  });
  test('a signed opt-out is still applied while the organizer is paused', async () => {
    await activate();
    await webhook([entry('first')]);
    await drain();
    await db().query('UPDATE organizer SET paused=true');
    await webhook([entry('stop', 'stop')]);
    assert.equal((await db().query('SELECT 1 FROM threads WHERE stopped AND muted')).rowCount, 1);
    assert.equal((await db().query("SELECT 1 FROM deliveries WHERE status='pending'")).rowCount, 0);
    assert.deepEqual(graphSends, []);
    assert.deepEqual(uniCalls, []);
  });
  test('private model suggestions cannot offer an unsupported reaction-backed reminder', async () => {
    await activate();
    const localStart = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10) + 'T19:00';
    const decision = {
      kind: 'plan',
      title: 'Dinner',
      proposer: 0,
      location: null,
      leadMinutes: null,
      localStart,
    };
    const prompts: string[] = [];
    const model = createBotAI(
      new OpenAI({
        apiKey: 'unused',
        maxRetries: 0,
        fetch: async (_, init) => {
          prompts.push(JSON.parse(String(init?.body)).instructions);
          return Response.json({
            id: 'mock',
            object: 'response',
            status: 'completed',
            output: [
              {
                type: 'message',
                role: 'assistant',
                content: [{ type: 'output_text', text: JSON.stringify({ decision }) }],
              },
            ],
          });
        },
      }),
    );
    await webhook([entry('request', 'remind me about dinner ' + localStart)]);
    await drain(model);
    await deliver();
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /Never return a plan or ask for reactions/);
    assert.doesNotMatch(prompts[0], /one red heart|Hearts authorize|Default meetup reminders/);
    assert.match(graphSends[0].message.text, /What time should I send/);
    assert.equal((await db().query("SELECT 1 FROM threads WHERE plans <> '[]'")).rowCount, 0);
    await webhook([entry('policy', 'how many hearts for a reminder?')]);
    await drain();
    await deliver();
    assert.match(graphSends[1].message.text, /No heart needed/);
    await webhook([entry('task', 'remind me in 10 minutes about dinner')]);
    await drain();
    await deliver();
    assert.match(graphSends[2].message.text, /I’ll remind you.*dinner/i);
    assert.equal(
      (await db().query("SELECT 1 FROM deliveries WHERE kind='chat_reminder' AND status='pending'")).rowCount,
      1,
    );
    assert(!graphSends.some((m) => m.message.text.includes('❤')));
    assert.deepEqual(uniCalls, []);
  });
  test('a new opt-out cancels a queued reply without suppressing another sender in the same batch', async () => {
    await activate();
    const other = '9007199254740992';
    await webhook([entry('first')]);
    await drain();
    await webhook([entry('other', 'hugo', other), entry('stop', 'unsubscribe')]);
    await drain();
    await deliver();
    assert.deepEqual(
      graphSends.map((m) => m.recipient.id),
      [other],
    );
    assert.equal(
      (
        await db().query('SELECT 1 FROM threads WHERE stopped AND muted AND id=$1', [
          metaChatId(metaId, peer),
        ])
      ).rowCount,
      1,
    );
    assert.deepEqual(uniCalls, []);
  });
  test('changing the bound peer before dispatch fails closed without retrying via Unipile', async () => {
    await activate();
    await webhook([entry('before')]);
    await drain();
    await db().query("UPDATE threads SET direct_peer='other'");
    await deliver();
    assert.deepEqual(graphSends, []);
    assert.deepEqual(uniCalls, []);
    assert.equal(
      (await db().query("SELECT 1 FROM deliveries WHERE status IN ('pending','sending','sent')")).rowCount,
      0,
    );
  });
  test('private check-ins get an immediate answer even if the model is unavailable', async () => {
    await activate();
    for (const [i, text] of ['yo u there', 'hugo u there', 'hey, are you still there?'].entries()) {
      await webhook([entry('ping' + i, text)]);
      await drain();
      await deliver();
      assert.match(graphSends[i].message.text, /I.m here/);
    }
    assert.equal(seen.length, 0);
    await webhook([entry('actual-question', 'yo u there? what is a puffin?')]);
    await drain();
    await deliver();
    assert.equal(seen.length, 1);
  });
  test('at the actor cap cancellation and STOP suppress pending reminders and later messages', async () => {
    await activate();
    await webhook([entry('task', 'remind me in 10 minutes to stretch')]);
    await drain();
    await deliver();
    assert.match(graphSends[0].message.text, /stretch/i);
    const remaining = async () =>
      (await db().query("SELECT 1 FROM deliveries WHERE kind='chat_reminder' AND status='pending'")).rowCount;
    assert.equal(await remaining(), 1);
    await db().query("INSERT INTO bot_request_budget SELECT $1,'c',now() FROM generate_series(1,11)", [
      mac('reservation-actor', peer),
    ]);
    await webhook([entry('blocked', 'remind me in 5 minutes to read')]);
    await drain();
    assert.equal(await remaining(), 1);
    await deliver();
    assert.match(graphSends[1].message.text, /chat limit/i);
    await webhook([entry('blocked-again', 'please tell me a joke')]);
    await drain();
    assert.equal(seen.length, 0);
    assert.equal(await deliverNext(api), false);
    await webhook([entry('cancel', 'cancel reminder')]);
    await drain();
    assert.equal(await remaining(), 0);
    await deliver();
    assert.match(graphSends[2].message.text, /cancelled/i);
    await webhook([entry('stop', 'stop')]);
    await drain();
    const {
      rows: [t],
    } = await db().query('SELECT stopped,muted,history FROM threads');
    assert(t.stopped && t.muted && !t.history);
    await webhook([entry('after')]);
    await drain();
    assert.equal(await deliverNext(api), false);
    assert.equal(graphSends.length, 3);
    assert.deepEqual(uniCalls, []);
  });
});
