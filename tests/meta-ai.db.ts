// Simulated authorized DMs and groups, real PostgreSQL transactions, no external calls.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, describe, test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { BotAI, BotDecision } from '../src/server/bot-ai';
import { mac, open, seal } from '../src/server/config';
import { controlDb, db, owner, transaction, type Thread } from '../src/server/db';
import { deliverNext } from '../src/server/deliver';
import { reminderRequest, scheduleChatReminder, type ChatReminder } from '../src/server/chat-reminders';
import { savePreferences } from '../src/server/personal-setup';
import { acknowledgeReminderMail } from '../src/server/reminder-email';
import { ingest } from '../src/server/inbox';
import { metaBinding, metaChatId } from '../src/server/meta-config';
import { ingestMeta } from '../src/server/meta-routing';
import { processNext, type Client } from '../src/server/process';
import { draftAssistant, type BotReply } from '../src/server/group-bot';
import { botActivity } from '../src/server/hugo-monitor';
import { pendingSupport } from '../src/server/support';
import { control } from '../src/server/account';
import { pendingFor } from '../src/server/reconcile';
import { reminderCalendar } from '../src/server/reminder-calendar';
import {
  claimWorkers,
  leaseMs,
  refreshWorker,
  releaseWorker,
  startWorkerHeartbeat,
} from '../src/server/worker-leases';

const schema = 'meta_ai_' + randomBytes(10).toString('hex');
const account = '17841400000000001',
  secret = randomBytes(32).toString('hex');
let created = false;
const api = new Proxy({} as Client, {
  get() {
    assert.fail('No Unipile access');
  },
});
const model: BotAI = {
  async decide() {
    return { kind: 'answer', text: 'fresh answer' };
  },
  async restaurants() {
    return 'nearby places';
  },
};
function send(
  sender = 1,
  id = 'first',
  text = 'how do we play charades?',
  kind: 'new' | 'edit' | 'delete' = 'new',
) {
  return ingestMeta([
    {
      accountId: account,
      senderId: String(sender),
      at: new Date().toISOString(),
      id,
      eventId: 'event-' + kind + '-' + sender + '-' + id,
      text,
      kind,
    },
  ]);
}
async function replies() {
  const { rows } = await db().query(
    "SELECT chat_id,reply_body FROM deliveries WHERE kind='reply' AND status='pending'",
  );
  return rows.map((r) => open<{ text: string }>(r.chat_id, r.reply_body).text);
}
function blocked(client: Client = api, decision?: BotDecision) {
  const begun = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const work = processNext(client, {
    ...model,
    async decide() {
      begun.resolve();
      await resume.promise;
      return decision ?? { kind: 'answer', text: 'stale answer' };
    },
  });
  return {
    work,
    started: Promise.race([
      begun.promise,
      work.then(() => {
        throw Error('expected model call');
      }),
    ]),
    release: resume.resolve,
  };
}
async function groupMessage(id: string, text: string, kind: 'new' | 'update' = 'new') {
  await ingest({
    eventId: 'group-' + kind + '-' + id,
    accountId: 'a',
    kind,
    message: { id, text, at: new Date().toISOString(), chatId: 'group', senderId: 'friend', self: false },
  });
}
async function groupSetup() {
  await db().query(`INSERT INTO threads(id,name,is_group,selected,bot_approved,started_at,synced)
  VALUES ('group','Dinner',true,true,true,now()-interval '1 minute',true)`);
  await groupMessage('game', 'Hugo, how do we play charades?');
}
async function unresolvedStop() {
  await db().query(`INSERT INTO events(id,account_id,chat_id,occurred_at,run_at,body,stop_candidate)
    VALUES ('possible-stop','a','unknown-route',now(),now(),decode('01','hex'),'')`);
}
describe('fenced chat model turns', { timeout: 30000 }, () => {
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
      PILOT_INVITE: randomBytes(32).toString('hex'),
      APP_ORIGIN: 'https://bot.example',
      APPROVED_SCOPE: 'bot',
      IGBOT_DIRECT_MESSAGES: '1',
      BOT_HANDLE: 'hugothedog.co',
      META_IG_ACCOUNT_ID: account,
      META_IG_APP_ID: '120001',
      META_IG_ACCESS_TOKEN: randomBytes(32).toString('hex'),
      META_APP_SECRET: secret,
      META_VERIFY_TOKEN: randomBytes(32).toString('hex'),
      META_DM_MODE: 'active',
      META_TYPING_ENABLED: '0',
    };
    assert.deepEqual(
      (await db().query("SELECT current_database() AS name,current_setting('search_path') AS path")).rows[0],
      { name: url.pathname.slice(1), path: schema },
    );
    await db().query('CREATE SCHEMA ' + schema);
    created = true;
    assert.equal((await db().query('SELECT current_schema() AS name')).rows[0].name, schema);
    await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  });
  after(async () => {
    try {
      if (created) await db().query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await Promise.all([db().end(), controlDb().end()]);
    }
  });
  beforeEach(async () => {
    await db().query(`TRUNCATE threads,events,bot_request_budget,bot_meta_invalid,bot_latency CASCADE;
    UPDATE organizer SET active=true,paused=false,unipile_offline=false,interrupted=false,account_id='a',self_id='b',bot_handle='hugothedog.co',
    bot_direct_since=now()-interval '30 seconds',enabled_at=now()-interval '30 seconds',meta_dm_since=now()-interval '10 seconds'`);
    await db().query('UPDATE organizer SET meta_dm_key=$1,meta_checked_at=now(),meta_credential=$2', [
      metaBinding(await owner()),
      mac('meta-credential', process.env.META_IG_ACCESS_TOKEN!),
    ]);
  });
  test('support routes bypass exhausted request budgets, deduplicate and never expose report details', async () => {
    await db().query(
      'INSERT INTO bot_request_budget(actor_key,chat_key) SELECT $1,$2 FROM generate_series(1,40)',
      [mac('reservation-actor', '1'), 'limited'],
    );
    for (const [id, text] of [
      ['report', 'Report a problem: private content'],
      ['repeat', 'REPORT A PROBLEM'],
      ['delete', 'Privacy request — delete my Hugo data. Private chat'],
    ]) {
      assert(await send(1, id, text));
      assert(await processNext(api, model));
    }
    const tickets = await pendingSupport();
    assert(tickets);
    assert.deepEqual(
      tickets.map((t) => t.title),
      ['Problem report', 'Deletion request'],
    );
    assert(!JSON.stringify(tickets).includes('private content'));
    assert((await botActivity()).alerts.includes('support_pending'));
    const responses = await replies();
    assert.equal(responses.length, 2);
    assert(responses.some((text) => text.includes('hasn’t been deleted')));
    for (const ticket of tickets)
      assert.equal(responses.filter((text) => text.includes(ticket.reference)).length, 1);
    assert.equal((await db().query('SELECT 1 FROM threads WHERE history IS NOT NULL')).rowCount, 0);
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 40);
  });
  test('support handoff suspends private automation until an operator resolves the request', async () => {
    assert(await send(1, 'handoff', 'Hugo, can I talk to a human?'));
    assert(await processNext(api, model));
    const [ticket] = (await pendingSupport())!;
    assert(ticket.paused);
    assert(await send(1, 'private-details', 'here is the problem'));
    assert(await processNext(api, model));
    assert.equal((await replies()).length, 1);
    assert.match((await replies())[0], /paused/);
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 0);
    await control({ action: 'resolve-support', reference: ticket.reference }, 'session');
    assert.deepEqual(await pendingSupport(), []);
    assert(!(await botActivity()).alerts.includes('support_pending'));
    await assert.rejects(control({ action: 'resolve-support', reference: ticket.reference }, 'session'), {
      status: 409,
    });
    assert(await send(1, 'again'));
    assert(await processNext(api, model));
    assert((await replies()).includes('fresh answer'));
  });
  test('support respects STOP during handoff and accepts silent deletion requests afterward', async () => {
    assert(await send(1, 'handoff', 'talk to a human'));
    assert(await processNext(api, model));
    const [ticket] = (await pendingSupport())!;
    assert(await send(1, 'halt', 'UnSuBsCrIbE!'));
    assert(await processNext(api, model));
    await control({ action: 'resolve-support', reference: ticket.reference }, 'session');
    assert.equal(await send(1, 'privacy', 'delete my data'), false);
    assert.equal(await send(1, 'regular'), false);
    assert.equal((await pendingSupport())?.[0].title, 'Deletion request');
    assert.equal((await db().query('SELECT 1 FROM threads WHERE stopped AND muted')).rowCount, 1);
    assert.deepEqual(await replies(), []);
  });
  test('support in groups redirects privately and never pauses the whole group, even at capacity', async () => {
    await db().query(`INSERT INTO threads(id,name,is_group,selected,bot_approved,started_at,synced)
      VALUES ('group','Dinner',true,true,true,now()-interval '1 minute',true)`);
    await db().query(
      'INSERT INTO bot_request_budget(actor_key,chat_key) SELECT $1,$2 FROM generate_series(1,40)',
      [mac('reservation-actor', 'friend'), mac('budget-chat', 'group')],
    );
    await groupMessage('handoff', 'Hugo, talk to a human');
    assert(await processNext({} as Client, model));
    const [ticket] = (await pendingSupport())!;
    assert(ticket.group && !ticket.paused);
    assert.match((await replies())[0], /DM @hugothedog\.co privately/);
    await groupMessage('halt', 'Hugo UNSUBSCRIBE');
    assert(await processNext({} as Client, model));
    assert.equal(
      (await db().query('SELECT 1 FROM threads WHERE stopped AND muted AND NOT support_paused')).rowCount,
      1,
    );
    assert.deepEqual(await replies(), []);
  });
  test('copied takeover, payment and cart links never reach the model or request history', async () => {
    const token = 'p'.repeat(43);
    const checkout = 'https://store.example/cart/c/fixture01?key=' + token;
    const links = [
      ...['checkout', 'assist', 'cart'].flatMap((page) => {
        const link = 'https://bot.example/' + page + '#' + token;
        return [link, encodeURIComponent(link)];
      }),
      checkout,
      'https://wrapper.example/?u=' + encodeURIComponent(checkout),
      encodeURIComponent(encodeURIComponent(checkout)),
      checkout.replace('/cart/', '/ca\u200brt/'),
    ];
    for (const [index, link] of links.entries()) {
      assert(await send(1, 'link-' + index, 'Explain ' + link));
      assert(
        await processNext(api, {
          ...model,
          async decide() {
            return assert.fail('Link sent to model');
          },
        }),
      );
    }
    assert.deepEqual(await replies(), []);
    assert.equal((await db().query('SELECT 1 FROM threads WHERE history IS NOT NULL')).rowCount, 0);
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 0);
  });
  test('a private question about acting on my behalf describes enabled tools without executing one', async (t) => {
    const env = process.env;
    process.env = { ...env, OPENAI_API_KEY: 'fixture', HUGO_WEB_ENABLED: '1', HUGO_BIG_WAY_STORES: '5065' };
    t.after(() => {
      process.env = env;
    });
    let calls = 0;
    await send(1, 'capabilities', 'u can do stuff on behalf right');
    assert(
      await processNext(api, {
        ...model,
        async decide() {
          calls++;
          return { kind: 'answer', text: 'I can’t take actions on your behalf.' };
        },
      }),
    );
    assert.equal(calls, 0);
    const answers = await replies();
    assert.equal(answers.length, 1);
    assert.match(answers[0], /reminders.*supported sites.*waitlist.*\?$/i);
    for (const table of ['bot_actions', 'bot_web_budget', 'chat_tasks'])
      assert.equal((await db().query('SELECT 1 FROM ' + table)).rowCount, 0);
  });
  test('private booking capabilities answer without opening a checkout or calling a model', async (t) => {
    const env = process.env;
    process.env = {
      ...env,
      HUGO_WEB_ENABLED: '1',
      HUGO_WEB_AGENT: '1',
      HUGO_CONCIERGE: '1',
      HUGO_BIG_WAY_STORES: '5065',
    };
    t.after(() => {
      process.env = env;
    });
    const questions = ['only waitlists?', 'what can you actually book?', 'what can you submit?'];
    for (const [index, question] of questions.entries()) {
      assert(await send(index + 1, 'capability-' + index, question));
      assert(
        await processNext(api, {
          ...model,
          async decide() {
            return assert.fail('Capability question sent to model');
          },
        }),
      );
    }
    const answers = await replies();
    assert.equal(answers.length, questions.length);
    for (const answer of answers) assert.match(answer, /Cal\.com.*Big Way waitlist/i);
    for (const table of ['bot_actions', 'bot_web_budget', 'chat_tasks', 'bot_booking_attempts'])
      assert.equal((await db().query('SELECT 1 FROM ' + table)).rowCount, 0);
  });
  describe('private reminder email', () => {
    const to = 'guest@example.org';
    const actor = () => mac('reservation-actor', '1');
    const verifiedAt = new Date(Date.now() - 4 * 86400000).toISOString();
    const verify = (email = to) =>
      transaction((c) =>
        savePreferences(c, actor(), {
          email,
          emailReceiptOptIn: { address: email, verifiedAt },
        }),
      );
    let env: NodeJS.ProcessEnv;
    before(() => {
      env = process.env;
      process.env = {
        ...env,
        HUGO_PERSONAL_SETUP: '1',
        HUGO_RECEIPT_EMAIL: 'resend',
        HUGO_RECEIPT_FROM: 'receipts@hugo.example.org',
        HUGO_RESEND_API_KEY: 're_' + 'a'.repeat(32),
      };
    });
    after(() => {
      process.env = env;
    });
    beforeEach(async () => {
      await db().query('TRUNCATE bot_customer_profiles,bot_receipt_mail_limits');
    });
    function conversation(t: TestContext) {
      let receipt = 0;
      t.mock.method(globalThis, 'fetch', async () =>
        Response.json({ recipient_id: '1', message_id: 'mid.' + ++receipt }),
      );
      return async (id: string, text: string) => {
        assert(await send(1, id, text));
        assert(await processNext(api, model));
        const {
          rows: [raw],
        } = await db().query(
          "SELECT * FROM deliveries WHERE kind='reply' AND status='pending' AND plan_id=$1",
          [id],
        );
        assert(raw, 'missing reply for ' + id);
        const answer = open<BotReply>(raw.chat_id, raw.reply_body);
        assert(await deliverNext(api));
        const sent = await db().query(
          "SELECT 1 FROM deliveries WHERE kind='reply' AND plan_id=$1 AND status='sent'",
          [id],
        );
        assert.equal(sent.rowCount, 1);
        return answer;
      };
    }
    async function pendingReminder(id: string) {
      const {
        rows: [raw],
      } = await db().query(
        "SELECT * FROM deliveries WHERE kind='chat_reminder' AND status='pending' AND plan_id=$1",
        [id],
      );
      return raw ? open<ChatReminder>(raw.chat_id, raw.reply_body) : undefined;
    }
    for (const answer of ['yes', 'both', 'just email', 'calendar only', 'no']) {
      test('a short reply to the latest offer selects only the requested channels: ' + answer, async (t) => {
        await verify();
        const ask = conversation(t);
        await ask('other', 'remind me in 4 days to water my plants');
        const prompt = await ask('request', 'remind me in 3 days to finish my project');
        assert.match(prompt.text, /Want a calendar alert and an email reminder to finish your project\?/);
        assert.equal(prompt.reminderOffer, 'both');
        const reply = await ask('answer', answer);
        const untouched = await pendingReminder('other');
        assert(untouched && !untouched.email && !untouched.calendar);
        const saved = await pendingReminder('request');
        if (answer === 'no') {
          assert.match(reply.text, /won’t set/);
          assert.equal(saved, undefined);
          return;
        }
        assert(saved && !saved.offerId);
        assert.equal(!!saved.email?.acknowledged, answer !== 'calendar only');
        assert.equal(!!saved.calendar, answer !== 'just email');
        if (saved.calendar) {
          const ics = await reminderCalendar(reply.text.split('/reminder#')[1]);
          assert(ics);
          assert.match(ics, /BEGIN:VALARM/);
          assert.match(ics, /SUMMARY:finish your project/);
        } else assert.doesNotMatch(reply.text, /\/reminder#/);
      });
    }
    test('without a verified address, both grants a calendar link and offers setup separately', async (t) => {
      const ask = conversation(t);
      await ask('request', 'remind me in 3 days to stretch');
      const reply = await ask('both', 'yeah please');
      assert.match(reply.text, /want the setup link\?/i);
      assert.equal(reply.reminderOffer, 'setup');
      assert.equal(reply.setupToken, undefined);
      const key = reply.text.split('/reminder#')[1];
      assert(await reminderCalendar(key));
      const invite = await ask('setup', 'yes');
      assert(invite.setupToken && invite.plainSetupLink);
      assert.doesNotMatch(invite.text, /\/reminder#/);
      await verify();
      assert.equal((await pendingReminder('request'))?.email, undefined);
      await ask('grant', 'email reminder');
      assert((await pendingReminder('request'))?.email?.acknowledged);
      assert(await reminderCalendar(key));
    });
    test('asking for both up front and declining setup keeps the calendar grant only', async (t) => {
      const ask = conversation(t);
      const reply = await ask('inline', 'remind me by email in 3 days to stretch, add to calendar');
      assert.equal(reply.reminderOffer, 'setup');
      const key = reply.text.split('/reminder#')[1];
      assert(await reminderCalendar(key));
      const declined = await ask('decline', 'no thank you');
      assert.equal(declined.setupToken, undefined);
      assert.match(declined.text, /leave your existing/);
      const saved = await pendingReminder('inline');
      assert(saved?.calendar && saved.calendarOnly && !saved.email && !saved.offerId);
      assert(await reminderCalendar(key));
    });
    test('only an explicit opt-in schedules mail, a duplicate stays single and editing the opt-in cancels it', async () => {
      await verify();
      const request = async (id: string, text: string, kind: 'new' | 'edit' = 'new') => {
        assert(await send(1, id, text, kind));
        assert(await processNext(api, model));
      };
      const pending = async () => {
        const { rows } = await db().query(
          "SELECT * FROM deliveries WHERE kind='chat_reminder' AND status='pending'",
        );
        assert.equal(rows.length, 1);
        return open<ChatReminder>(rows[0].chat_id, rows[0].reply_body);
      };
      await request('source', 'remind me in 3 days to finish my project');
      assert.match((await replies())[0], /email reminder/);
      assert.equal((await pending()).email, undefined);
      await request('grant', 'email reminder');
      assert((await replies()).some((text) => text.includes('I’ll email your reminder')));
      assert.equal((await pending()).email?.request, 'grant');
      await request('again', 'email reminder');
      assert.equal((await pending()).email?.request, 'again');
      await request('again', 'changed', 'edit');
      assert.equal(
        (await db().query("SELECT 1 FROM deliveries WHERE kind='chat_reminder' AND status='pending'"))
          .rowCount,
        0,
      );
    });
    test('a contact alone only gets a setup link, then the user can opt in without repeating their task', async () => {
      await transaction((c) => savePreferences(c, actor(), { email: to }));
      assert(await send(1, 'mail', 'remind me by email in 24 hours to stretch'));
      assert(await processNext(api, model));
      const read = async <T>(kind: string) => {
        const { rows } = await db().query(
          'SELECT chat_id,reply_body FROM deliveries WHERE kind=$1 AND plan_id=$2',
          [kind, 'mail'],
        );
        return open<T>(rows[0].chat_id, rows[0].reply_body);
      };
      const invite = await read<{ setupToken: string; text: string; plainSetupLink: boolean }>('reply');
      assert.match(invite.text, /verify your email/i);
      assert.match(invite.setupToken, /^[\w-]{43}$/);
      assert(invite.plainSetupLink);
      assert.equal((await read<ChatReminder>('chat_reminder')).calendarOnly, true);
      await verify();
      assert.equal((await read<ChatReminder>('chat_reminder')).email, undefined);
      assert(await send(1, 'opt-in', 'email reminder'));
      assert(await processNext(api, model));
      assert.equal((await read<ChatReminder>('chat_reminder')).email?.request, 'opt-in');
    });
    test('a three-day calendar request also offers email without authorizing it', async () => {
      assert(await send(1, 'later', 'remind me in 3 days to stretch, add to calendar'));
      assert(await processNext(api, model));
      assert.match((await replies())[0], /email reminder[\s\S]*\/reminder#/i);
      const {
        rows: [row],
      } = await db().query("SELECT chat_id,reply_body FROM deliveries WHERE kind='chat_reminder'");
      const pending = open<ChatReminder>(row.chat_id, row.reply_body);
      assert(pending.calendar && pending.calendarOnly);
      assert.equal(pending.email, undefined);
    });
    test('stop email reminders withdraws all and only this sender’s scheduled email', async () => {
      await verify();
      for (const [id, text] of [
        ['one', 'remind me by email in 24 hours to stretch'],
        ['two', 'remind me in 48 hours to exercise, by email'],
        ['dm', 'remind me in 5 minutes to go outside'],
        ['stop-mail', 'stop email reminders'],
      ]) {
        assert(await send(1, id, text));
        assert(await processNext(api, model));
      }
      const { rows } = await db().query(
        "SELECT plan_id,status FROM deliveries WHERE kind='chat_reminder' ORDER BY plan_id",
      );
      assert.deepEqual(rows, [
        { plan_id: 'dm', status: 'pending' },
        { plan_id: 'one', status: 'cancelled' },
        { plan_id: 'two', status: 'cancelled' },
      ]);
    });
    test('only a successful Graph acknowledgment unlocks the deferred email', async (t) => {
      await verify();
      const sent = t.mock.method(globalThis, 'fetch', async () =>
        Response.json({ recipient_id: '1', message_id: 'mid.123' }),
      );
      assert(await send(1, 'future', 'remind me by email in 3 days to stretch'));
      assert(await processNext(api, model));
      const read = async () => {
        const {
          rows: [r],
        } = await db().query("SELECT * FROM deliveries WHERE kind='chat_reminder'");
        return open<ChatReminder>(r.chat_id, r.reply_body);
      };
      assert.equal((await read()).email?.acknowledged, undefined);
      assert(await deliverNext(api));
      assert.equal(sent.mock.callCount(), 1);
      assert.equal((await read()).email?.acknowledged, true);
      assert.equal(await deliverNext(api), false);
    });
    for (const scenario of [
      'success',
      'changed address',
      'no acknowledgment',
      'opt out',
      'overdue',
      'provider failure',
    ]) {
      test('a 48-hour reminder never calls Instagram or Gmail even on ' + scenario, async (t) => {
        const calls: { url: string; body: Record<string, unknown>; key: string | null }[] = [];
        t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
          calls.push({
            url,
            body: JSON.parse(String(init.body)),
            key: new Headers(init.headers).get('idempotency-key'),
          });
          return scenario === 'provider failure'
            ? new Response('', { status: 503 })
            : Response.json({ id: '1357e5c0-ea10-4a43-bede-7355ee11dffa' });
        });
        await verify();
        const id = metaChatId(account, '1');
        const senderId = mac('participant', JSON.stringify([id, '1']));
        const at = new Date(
          Date.now() - 48 * 3600000 - (scenario === 'overdue' ? 310000 : 1500),
        ).toISOString();
        await db().query(
          "UPDATE organizer SET enabled_at=now()-interval '3 days',bot_direct_since=now()-interval '3 days',meta_dm_since=now()-interval '3 days'",
        );
        const {
          rows: [thread],
        } = await db().query<Thread>(
          `INSERT INTO threads(id,name,is_group,selected,bot_approved,direct_peer,started_at,synced,meta_recipient)
           VALUES ($1,'private',false,true,true,$2,now()-interval '3 days',true,$3) RETURNING *`,
          [id, senderId, seal(id, '1')],
        );
        const message = {
          id: 'source',
          senderId,
          at,
          text: 'remind me by email in 48 hours to finish my project',
        };
        const zone = 'America/Vancouver';
        const req = reminderRequest([message], 'hugo', zone, false, true, undefined);
        assert(req);
        const ack = await transaction((c) => scheduleChatReminder(c, thread, message, req, zone, at));
        assert.match(ack.text, /I’ll email you a reminder to finish your project/);
        if (scenario !== 'no acknowledgment') {
          const clock = t.mock.method(Date, 'now', () => Date.parse(at) + 1000);
          await transaction((c) => acknowledgeReminderMail(c, id, ack.emailReminderId!, message.id));
          clock.mock.restore();
        }
        if (scenario === 'changed address') await verify('other@example.org');
        if (scenario === 'opt out') await transaction((c) => savePreferences(c, actor(), { email: to }));
        assert(await deliverNext(api));
        assert.equal(await deliverNext(api), false);
        const {
          rows: [delivery],
        } = await db().query("SELECT status,reply_body FROM deliveries WHERE kind='chat_reminder'");
        assert.equal(delivery.reply_body, null);
        if (scenario === 'success' || scenario === 'provider failure') {
          assert.equal(calls.length, 1);
          assert.equal(calls[0].url, 'https://api.resend.com/emails');
          assert.deepEqual(calls[0].body.to, [to]);
          assert.equal(calls[0].body.from, 'receipts@hugo.example.org');
          assert.match(String(calls[0].body.text), /finish your project[\s\S]*America\/Vancouver/);
          assert.match(calls[0].key!, /^hugo-reminder\/[\w-]{43}$/);
          assert.equal(delivery.status, scenario === 'success' ? 'sent' : 'unavailable');
        } else {
          assert.deepEqual(calls, []);
          assert.equal(delivery.status, scenario === 'overdue' ? 'unavailable' : 'cancelled');
        }
      });
    }
  });
  test('a possible stop holds an unrelated group request until the route hold expires', async () => {
    await groupSetup();
    await unresolvedStop();
    const client = {} as Client;
    assert.equal(await processNext(client, model), false);
    assert.equal(
      (await db().query("SELECT 1 FROM events WHERE chat_id='group' AND body IS NOT NULL")).rowCount,
      1,
    );
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 0);
    await db().query("UPDATE events SET received_at=now()-interval '16 seconds' WHERE id='possible-stop'");
    assert(await processNext(client, model));
    assert.deepEqual(await replies(), ['fresh answer']);
  });
  test('a possible stop arriving during inference holds delivery without repeating or losing the model turn', async () => {
    await groupSetup();
    const gate = blocked({} as Client);
    try {
      await gate.started;
      await unresolvedStop();
    } finally {
      gate.release();
      await gate.work;
    }
    assert.deepEqual(await replies(), ['stale answer']);
    assert.equal((await db().query(pendingFor('$1'), ['group'])).rowCount, 1);
    await db().query("DELETE FROM events WHERE id='possible-stop'");
    assert.equal((await db().query(pendingFor('$1'), ['group'])).rowCount, 0);
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 1);
  });
  test('a verified Meta STOP is still binding if the channel expires before pickup', async () => {
    await db().query('UPDATE organizer SET active=false,interrupted=true,unipile_offline=true');
    assert(await send(1, 'halt', 'stop'));
    await db().query("UPDATE organizer SET meta_checked_at=now()-interval '3 hours'");
    assert(await processNext(api, model));
    assert.equal((await db().query('SELECT 1 FROM threads WHERE stopped AND muted')).rowCount, 1);
    assert.deepEqual(await replies(), []);
  });
  test('a Meta calendar link remains available during a Unipile outage and is revoked by cancellation', async () => {
    await db().query('UPDATE organizer SET active=false,interrupted=true,unipile_offline=true');
    assert(await send(1, 'reminder', 'remind me in 48 hours to study and add it to my calendar'));
    assert(await processNext(api, model));
    const token = (await replies())[0].split('/reminder#')[1];
    assert(token);
    assert(await reminderCalendar(token));
    await db().query('UPDATE organizer SET paused=true');
    assert.equal(await reminderCalendar(token), undefined);
    await db().query('UPDATE organizer SET paused=false');
    assert(await send(1, 'cancel', 'cancel reminder'));
    assert.equal(await reminderCalendar(token), undefined);
    assert(await processNext(api, model));
    assert.equal(await reminderCalendar(token), undefined);
  });
  test('group answers preserve queue order, release both pools and cancel superseded nudges', async () => {
    await groupSetup();
    await db().query(
      "INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at) VALUES ('group','prior',1,'nudge',now())",
    );
    const client = {} as Client;
    const gate = blocked(client);
    try {
      await gate.started;
      assert.equal(db().totalCount, db().idleCount);
      assert.equal(controlDb().totalCount, controlDb().idleCount);
      await groupMessage('more', 'Hugo, what about teams?');
      assert.equal(await processNext(client, model), false);
    } finally {
      gate.release();
      await gate.work;
    }
    assert.deepEqual(await replies(), ['stale answer']);
    assert.equal(
      (await db().query("SELECT status FROM deliveries WHERE kind='nudge'")).rows[0].status,
      'cancelled',
    );
    const histories: string[][] = [];
    await processNext(client, {
      ...model,
      async decide(input) {
        histories.push(input.history.map((m) => m.id));
        return { kind: 'answer', text: 'yes' };
      },
    });
    assert.deepEqual(histories, [['game', 'more']]);
  });
  for (const change of ['stop', 'edit', 'new plan', 'unchanged']) {
    test('only a current approved group turn can create a heart prompt after ' + change, async () => {
      await groupSetup();
      const gate = blocked({} as Client, {
        kind: 'plan',
        title: 'Game night',
        location: null,
        localStart: new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10) + 'T20:00',
        proposer: 0,
        leadMinutes: null,
      });
      try {
        await gate.started;
        if (change === 'stop') await groupMessage('stop', 'stop');
        if (change === 'edit') await groupMessage('game', 'new topic', 'update');
        if (change === 'new plan') await db().query(`UPDATE threads SET plans='[{"id":"replacement"}]'`);
      } finally {
        gate.release();
        await gate.work;
      }
      const plans = (await db().query('SELECT plans FROM threads')).rows[0].plans;
      if (change === 'unchanged') {
        assert.equal(plans.length, 1);
        assert.equal(plans[0].status, 'confirming');
        assert.deepEqual(plans[0].evidence, ['game']);
        assert.deepEqual(plans[0].participants, [mac('participant', JSON.stringify(['group', 'friend']))]);
      } else assert.deepEqual(plans, change === 'new plan' ? [{ id: 'replacement' }] : []);
      assert.equal(
        (await db().query("SELECT 1 FROM deliveries WHERE status='pending' AND kind='confirm'")).rowCount,
        change === 'unchanged' ? 1 : 0,
      );
    });
  }
  test('more than six concurrent model calls can wait and still leave every DB client available', async () => {
    const count = 9;
    for (let i = 1; i <= count; i++) assert(await send(i));
    const gates = Array.from({ length: count }, () => blocked());
    try {
      await Promise.all(gates.map((g) => g.started));
      for (const pool of [db(), controlDb()]) {
        assert.equal(pool.waitingCount, 0);
        assert.equal(pool.totalCount, pool.idleCount);
      }
      assert.equal(
        (await db().query('SELECT 1 FROM events WHERE ai_claim IS NOT NULL AND body IS NOT NULL')).rowCount,
        count,
      );
      assert.equal((await db().query('SELECT 1 FROM message_marks')).rowCount, 0);
      assert(await send(1, 'follow', 'what about teams?'));
      assert.equal(await processNext(api, model), false);
    } finally {
      gates.forEach((g) => g.release());
      await Promise.all(gates.map((g) => g.work));
    }
    const seen: string[][] = [];
    assert(
      await processNext(api, {
        ...model,
        async decide(input) {
          seen.push(input.history.map((m) => m.id));
          return { kind: 'answer', text: 'teams work' };
        },
      }),
    );
    assert.deepEqual(seen, [['first', 'follow']]);
    assert.equal((await replies()).length, count + 1);
  });
  test('restaurant search also waits without retaining a SQL transaction', async () => {
    await send();
    const idle: boolean[] = [];
    await processNext(api, {
      async decide() {
        return { kind: 'restaurant', area: 'here', query: 'lunch' };
      },
      async restaurants() {
        idle.push(db().idleCount === db().totalCount && controlDb().idleCount === controlDb().totalCount);
        return 'lunch nearby';
      },
    });
    assert.deepEqual(idle, [true]);
    assert.deepEqual(await replies(), ['lunch nearby']);
  });
  test('a lost AI transaction recovers on the real clock while a healthy slow call keeps both leases', async (t) => {
    assert(leaseMs <= 8000);
    await send(1, 'abandoned');
    const started = performance.now();
    const [abandoned] = await claimWorkers(1);
    await db().query(`CREATE FUNCTION interrupt_turn() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'worker lost'; END $$;
      CREATE TRIGGER interrupt_turn BEFORE UPDATE ON events FOR EACH ROW
      WHEN (OLD.ai_claim IS NOT NULL AND NEW.body IS NULL) EXECUTE FUNCTION interrupt_turn()`);
    try {
      await assert.rejects(processNext(api, model), /worker lost/);
    } finally {
      await db().query('DROP TRIGGER interrupt_turn ON events; DROP FUNCTION interrupt_turn()');
    }
    assert.equal(
      (await db().query('SELECT 1 FROM events WHERE ai_claim IS NOT NULL AND run_at>clock_timestamp()'))
        .rowCount,
      1,
    );
    await send(2, 'healthy');
    const [healthy] = await claimWorkers(1);
    const heartbeat = startWorkerHeartbeat(healthy);
    const slow = blocked(api, { kind: 'answer', text: 'slow answer' });
    try {
      await slow.started;
      assert.equal(await processNext(api, model), false);
      // No clock skips or forced SQL expiry. Outlive the nominal lease.
      await wait(leaseMs + 250);
      assert.equal(await refreshWorker(abandoned), false);
      assert(await heartbeat.keep());
      assert.equal(
        (await db().query('SELECT 1 FROM bot_worker_leases WHERE expires_at>clock_timestamp()')).rowCount,
        1,
      );
      const [replacement] = await claimWorkers(1);
      try {
        assert.equal(replacement.slot, abandoned.slot);
        assert.notEqual(replacement.claim, abandoned.claim);
        await releaseWorker(abandoned);
        assert(await refreshWorker(replacement));
        assert(await processNext(api, model));
        assert.deepEqual(await replies(), ['fresh answer']);
        t.diagnostic(
          'Elapsed through recovered reply preparation: ' + Math.round(performance.now() - started) + ' ms',
        );
        assert.equal(await processNext(api, model), false);
      } finally {
        await releaseWorker(replacement);
      }
    } finally {
      slow.release();
      await slow.work;
      await heartbeat.stop();
      await releaseWorker(healthy);
    }
    assert.deepEqual((await replies()).sort(), ['fresh answer', 'slow answer']);
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 2);
    assert.equal(
      (await db().query('SELECT 1 FROM events WHERE body IS NOT NULL OR ai_claim IS NOT NULL')).rowCount,
      0,
    );
  });
  test('an expired worker cannot overwrite a replacement or consume a second admission', async () => {
    await send();
    const gate = blocked();
    try {
      await gate.started;
      await db().query('UPDATE events SET run_at=clock_timestamp()');
      assert(await processNext(api, model));
    } finally {
      gate.release();
      await gate.work;
    }
    assert.deepEqual(await replies(), ['fresh answer']);
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 1);
    assert.equal((await db().query('SELECT 1 FROM message_marks')).rowCount, 1);
  });
  test('expired private questions stay visible after draining, without counting replays or opt-outs', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    assert(await send());
    const gate = blocked();
    try {
      await gate.started;
      assert(await send(2));
      assert(await send(3, 'halt', 'stop'));
      t.mock.timers.tick(301_000);
    } finally {
      gate.release();
      await gate.work;
    }
    assert(await processNext(api, model));
    assert(await processNext(api, model));
    assert.equal(await send(2), false);
    assert.equal(await processNext(api, model), false);
    assert.deepEqual(await replies(), []);
    assert.equal((await db().query('SELECT 1 FROM events WHERE body IS NOT NULL')).rowCount, 0);
    assert.equal((await db().query('SELECT 1 FROM threads WHERE stopped')).rowCount, 1);
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 1);
    const state = await botActivity();
    assert.deepEqual(state.expiredLastHour, { beforeProcessing: 1, duringInference: 1 });
    assert(state.alerts.includes('inbox_expired'));
    assert(state.alerts.includes('inference_expired'));
    assert.doesNotMatch(JSON.stringify(state), /charades|event-new|meta:/);
    assert.deepEqual((await db().query('SELECT stage,duration_ms FROM bot_latency ORDER BY stage')).rows, [
      { stage: 'inbox_expired', duration_ms: 301_000 },
      { stage: 'inference_expired', duration_ms: 301_000 },
    ]);
  });
  test('a missing optional latency table cannot strand old questions', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    await send();
    t.mock.timers.tick(301_000);
    await db().query('ALTER TABLE bot_latency RENAME TO offline_latency');
    try {
      assert(await processNext(api, model));
      assert.equal(
        (await db().query('SELECT 1 FROM events WHERE body IS NOT NULL OR retries>0')).rowCount,
        0,
      );
      assert.deepEqual(await replies(), []);
      assert.equal((await botActivity()).expiredLastHour, undefined);
    } finally {
      await db().query('ALTER TABLE offline_latency RENAME TO bot_latency');
    }
  });
  test('a withdrawal during inference still wins when the answer is also late', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    await send();
    const gate = blocked();
    try {
      await gate.started;
      await send(1, 'first', '', 'delete');
      t.mock.timers.tick(301_000);
    } finally {
      gate.release();
      await gate.work;
    }
    assert(await processNext(api, model));
    assert.deepEqual(await replies(), []);
    assert.deepEqual((await botActivity()).expiredLastHour, { beforeProcessing: 0, duringInference: 0 });
  });
  for (const reason of [
    'queued stop',
    'processed stop',
    'unsend',
    'edit',
    'pause',
    'ineligible',
    'stale window',
    'credential revoked',
    'changed context',
  ]) {
    test('drops an in-flight answer after ' + reason, async () => {
      await send();
      const gate = blocked();
      try {
        await gate.started;
        if (reason === 'queued stop' || reason === 'processed stop') {
          await send(1, 'stop', 'stop');
          if (reason === 'processed stop') {
            assert(await processNext(api, model));
            assert.equal((await db().query('SELECT 1 FROM threads WHERE stopped')).rowCount, 1);
          }
        } else if (reason === 'edit') await send(1, 'first', 'updated', 'edit');
        else if (reason === 'unsend') await send(1, 'first', '', 'delete');
        else if (reason === 'pause') await db().query('UPDATE organizer SET paused=true');
        else if (reason === 'ineligible') await db().query('UPDATE threads SET selected=false');
        else if (reason === 'stale window')
          await db().query("UPDATE bot_meta_windows SET inbound_at=now()-interval '1 day'");
        else if (reason === 'credential revoked')
          await db().query('INSERT INTO bot_meta_invalid(credential) SELECT meta_credential FROM organizer');
        else await db().query('UPDATE threads SET changed_at=now()');
      } finally {
        gate.release();
        await gate.work;
      }
      assert.deepEqual(await replies(), []);
      assert.equal((await db().query('SELECT 1 FROM threads WHERE history IS NOT NULL')).rowCount, 0);
    });
  }
  test('confirmed Unipile outage while inferring keeps independently authorized Meta DMs usable', async () => {
    await send();
    const gate = blocked();
    try {
      await gate.started;
      await db().query('UPDATE organizer SET active=false,interrupted=true,unipile_offline=true');
    } finally {
      gate.release();
      await gate.work;
    }
    assert.deepEqual(await replies(), ['stale answer']);
  });
  test('a missing private model answer gets one short reply and ignored group chatter stays silent', async () => {
    const input = {
      history: [],
      now: new Date().toISOString(),
      timeZone: 'UTC',
      handle: 'hugothedog.co',
      addressed: true,
      direct: true,
      metaDirect: true,
    };
    for (const decision of [null, { kind: 'ignore' }, { kind: 'answer', text: '   ' }, new Error('failed')]) {
      const ai = {
        ...model,
        async decide() {
          if (decision instanceof Error) throw decision;
          return decision as BotDecision;
        },
      };
      const text = await draftAssistant(input, [], ai);
      assert(text?.trim() && text.length < 100);
      assert.equal(
        await draftAssistant({ ...input, addressed: false, direct: false, metaDirect: false }, [], ai),
        undefined,
      );
    }
  });
});
