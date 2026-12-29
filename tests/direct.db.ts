// Isolated direct-message integration tests. Every network operation is fake.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, describe, mock, test, type TestContext } from 'node:test';
import { Temporal } from '@js-temporal/polyfill';
import { localZone } from '../src/zone';
import { GET as calendarPage, POST as calendarFile } from '../src/app/reminder/route';
import { ProviderError, type Chat, type RemoteMessage, type ProviderEvent } from '../src/provider';
import { voiceMarker } from '../src/provider/voice';
import { type Unipile, providerRoutes } from '../src/provider';
import { admitRequest, admitTurn } from '../src/server/hugo-safety';
import { enforcePause, enforcementStatus } from '../src/server/enforcement';
import { trackProviderRequest } from '../src/server/provider-usage';
import { control, status } from '../src/server/account';
import { actionCards, requestAction } from '../src/server/bot-actions';
import type { BotAI, BotInput, BotDecision } from '../src/server/bot-ai';
import { clearData, configureDirectMessages, db, transaction, type Thread } from '../src/server/db';
import { mac, open, seal } from '../src/server/config';
import { reminderRequest, scheduleChatReminder, type ChatReminder } from '../src/server/chat-reminders';
import { metaChatId } from '../src/server/meta-config';
import {
  checkChatUpdate,
  directoryAvailable,
  scanInbox,
  startReadWatch,
  startWatch,
  scanDelays,
} from '../src/server/inbox-recovery';
import { deliverNext } from '../src/server/deliver';
import { formPrompt } from '../src/server/form-fields';
import { inspectWhileChoosing } from '../src/server/waitlist-preview';
import { handleTool } from '../src/server/group-bot';
import { ingest, webhookKey } from '../src/server/inbox';
import { history, processNext, syncNext, type Client } from '../src/server/process';
import type { documentHtml } from '../src/server/public-document';
import type { FormTransport } from '../src/server/waitlist';
import type { FormSpec } from '../src/server/request-form';

const schema = 'direct_' + randomBytes(12).toString('hex');
const accountId = 'bot-account';
const peer = 'friend';
const dm = 'direct-1';
const self = 'bot-user';
const sent: { id: string; chat: string; text: string; quoted?: string }[] = [];
const reads: string[] = [];
const seen: BotInput[] = [];
const messages: RemoteMessage[] = [];
let api: Client,
  decision: BotDecision,
  created = false,
  tick = 0;
const ai: BotAI = {
  async decide(input) {
    seen.push(input);
    return decision;
  },
  async restaurants(area, query) {
    return query + ' in ' + area + '\nhttps://example.org/food';
  },
};
const chat = (id: string): Chat => ({ id, name: 'Private name', group: id.startsWith('group') });
function send(id: string, text: string, extra: Partial<RemoteMessage> = {}): RemoteMessage {
  tick = Math.max(tick + 1, Date.now());
  const msg = {
    id,
    text,
    at: new Date(tick).toISOString(),
    senderId: peer,
    chatId: dm,
    self: false,
    ...extra,
  };
  messages.push(msg);
  return msg;
}
const event = (message: RemoteMessage, chatId = message.chatId): ProviderEvent => ({
  eventId: 'event-' + message.id,
  accountId,
  message: { ...message, chatId },
  kind: 'new',
});
async function drain(...events: ProviderEvent[]) {
  await drainWith(undefined, ...events);
}
async function drainWith(transport: FormTransport | undefined, ...events: ProviderEvent[]) {
  for (const item of events) await ingest(item);
  await db().query('UPDATE events SET run_at=now() WHERE body IS NOT NULL');
  for (let i = 0; i < 20; i++) if (!(await processNext(api, ai, transport))) return;
  assert.fail('Queue did not drain');
}
async function reply(kind = 'reply', transport?: FormTransport) {
  const before = sent.length;
  const res = await db().query("UPDATE deliveries SET due_at=now() WHERE status='pending' AND kind=$1", [
    kind,
  ]);
  assert.equal(res.rowCount, 1, kind);
  assert(await deliverNext(api, transport ? ai : undefined, transport));
  assert.equal(sent.length, before + 1);
  return sent.at(-1)!;
}
async function thread(id = dm) {
  return (await db().query<Thread>('SELECT * FROM threads WHERE id=$1', [id])).rows[0];
}
describe('dedicated private bot', () => {
  before(async () => {
    mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected network request'));
    const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
    if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || !/^\/[\w-]+_test$/.test(url.pathname))
      throw Error('Use an isolated test database ending in _test');
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env = {
      ...process.env,
      DATABASE_URL: url.href,
      APP_SECRET: randomBytes(32).toString('hex'),
      APPROVED_SCOPE: 'bot',
      BOT_HANDLE: 'igbot',
      APP_ORIGIN: 'https://bot.example',
      PILOT_INVITE: randomBytes(32).toString('hex'),
      UNIPILE_API_KEY: 'fake',
      UNIPILE_WEBHOOK_SECRET: 'fake',
      IGBOT_ACTION_URL: 'https://merchant.example',
      IGBOT_ACTION_SECRET: 'test'.repeat(8),
    };
    delete process.env.OPENAI_API_KEY;
    const check = (
      await db().query("SELECT current_database() AS name,current_setting('search_path') AS path")
    ).rows[0];
    assert.equal(check.name, url.pathname.slice(1));
    assert.equal(check.path, schema);
    await db().query('CREATE SCHEMA ' + schema);
    created = true;
    assert.equal((await db().query('SELECT current_schema() AS name')).rows[0].name, schema);
    await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  });
  after(async () => {
    mock.restoreAll();
    try {
      if (created) await db().query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await db().end();
    }
  });
  beforeEach(async () => {
    await db().query('DELETE FROM bot_request_budget');
    process.env.IGBOT_DIRECT_MESSAGES = '1';
    sent.length = seen.length = messages.length = reads.length = tick = 0;
    decision = { kind: 'answer', text: 'try charades' };
    api = {
      account: async (id) => ({ id, userId: self, active: true, name: 'igbot' }),
      chat: async (_, id) => chat(id),
      chats: async () => ({ items: [] }),
      messages: async (_, id, after) => {
        assert(after);
        reads.push(id);
        return messages.filter((m) => m.chatId === id).map((m) => ({ ...m }));
      },
      reactions: async () => [],
      send: async (account, chat, text, quoted) => {
        assert.equal(account, accountId);
        const id = 'sent-' + sent.length;
        sent.push({ id, text, chat, quoted });
        return { id };
      },
    };
    await transaction(async (c) => {
      await clearData(c);
      await c.query("UPDATE organizer SET active=true,account_id=$1,self_id=$2,timezone='UTC'", [
        accountId,
        self,
      ]);
      await configureDirectMessages(c);
    });
  });

  describe('Hugo capacity', () => {
    async function known(id: string) {
      await db().query(
        `INSERT INTO threads(id,name,is_group,selected,bot_approved,direct_peer,started_at,synced)
      VALUES($1,'private',false,true,true,$2,now()-interval '2 seconds',true)`,
        [id, mac('participant', JSON.stringify([id, peer]))],
      );
    }
    test('a slow conversation cannot block unrelated DMs or reverse two of its own turns', async () => {
      const fast = 'other-dm';
      await known(dm);
      await known(fast);
      const first = send('first', 'remind me in 6 minutes to stretch');
      const second = send('second', 'remind me in 7 minutes to drink water');
      await ingest(event(second));
      await ingest(event(first));
      await ingest(event(send('third', 'hugo', { chatId: fast })));
      await transaction(async (c) => {
        await c.query('SELECT 1 FROM threads WHERE id=$1 FOR UPDATE', [dm]);
        assert(await processNext(api, ai));
        assert.equal(await processNext(api, ai), false);
        assert.equal((await reply()).chat, fast);
        assert.deepEqual(history(await thread()), []);
      });
      const turns = await Promise.all([processNext(api, ai), processNext(api, ai)]);
      assert(turns.some(Boolean));
      await drain();
      assert.deepEqual(
        history(await thread()).map((m) => m.id),
        ['first', 'second'],
      );
      const realSend = api.send;
      let attempted = 0;
      api.send = async (...params) => {
        attempted++;
        assert.equal(await deliverNext({ ...api, send: realSend }), false);
        return realSend(...params);
      };
      assert(await deliverNext(api));
      assert(await deliverNext(api));
      assert.equal(attempted, 2);
      assert.deepEqual(
        sent.slice(1).map((m) => m.quoted),
        ['first', 'second'],
      );
    });
    test('scheduled reminders get priority across chats and draw on reserved capacity', async () => {
      const other = 'other-dm';
      await known(dm);
      await known(other);
      await drain(event(send('remind', 'remind me in 10 minutes to stretch')));
      await reply();
      await drain(event(send('ordinary', 'hugo', { chatId: other })));
      await db().query("UPDATE deliveries SET due_at=now() WHERE kind='chat_reminder'");
      const route = providerRoutes.send;
      const key = mac('provider-quota', accountId);
      await db().query('DELETE FROM bot_provider_calls');
      await db().query(
        `INSERT INTO bot_provider_calls(route,account_key,completed_at,status)
       SELECT $1,$2,now(),200 FROM generate_series(1,45)`,
        [route, key],
      );
      const sendMessage = api.send;
      api.send = async (...args) => {
        await trackProviderRequest('send', accountId, async () => new Response('ok'));
        return sendMessage(...args);
      };
      assert(await deliverNext(api));
      assert.equal(sent.at(-1)!.chat, dm);
      assert.match(sent.at(-1)!.text, /stretch/i);
      assert(await deliverNext(api));
      assert.equal(sent.length, 2);
      const held = (await db().query("SELECT status,defer_until FROM deliveries WHERE plan_id='ordinary'"))
        .rows[0];
      assert(held.defer_until && held.status === 'pending');
      const usage = (await status('operator')).profile!.endpoints!.find((e) => e.route === route)!;
      assert.equal(usage.reminders, 1);
      assert.equal(usage.held, 1);
      assert.equal((await status(null)).profile, undefined);
      await db().query('DELETE FROM bot_provider_calls');
    });
    test('a warning persists through rollback, reconnect and stale review, with local cancellation and stop', async () => {
      await known(dm);
      await drain(event(send('remind', 'remind me in 10 minutes to stretch')));
      await reply();
      const locked = { accountId, eventId: 'lock', kind: 'interrupted', restriction: true } as const;
      await ingest({ ...locked, accountId: 'wrong-account' });
      assert.equal(await enforcementStatus(), undefined);
      await assert.rejects(
        transaction(async (c) => {
          await c.query('SELECT 1 FROM organizer FOR SHARE');
          await ingest(locked);
          throw Error('aborted worker');
        }),
        /aborted worker/,
      );
      const prior = await enforcementStatus();
      assert.equal(prior?.reason, 'account_locked');
      await ingest({ accountId, eventId: 'connected', kind: 'connected' });
      assert((await status('operator')).profile?.paused);
      await assert.rejects(control({ action: 'pause', paused: false }, 'operator'), /review/i);
      await ingest(event(send('wrong', 'stop', { senderId: 'stranger' })));
      assert(!(await thread()).stopped);
      await ingest(event(send('withdraw', 'cancel reminder')));
      assert.equal(
        (await db().query("SELECT status FROM deliveries WHERE kind='chat_reminder'")).rows[0].status,
        'cancelled',
      );
      assert.equal(await deliverNext(api), false);
      await ingest(event(send('stop', 'stop')));
      assert((await thread()).stopped);
      assert.equal(sent.length, 1);
      await enforcePause(accountId, 'warning');
      const live = await enforcementStatus();
      const review = (incident: string) =>
        control({ action: 'resume-reviewed', incident }, 'operator', api as Unipile);
      await assert.rejects(review(prior!.incident), /review/i);
      const read = api.account;
      api.account = async (id) => ({ ...(await read(id)), userId: 'different-user' });
      await assert.rejects(review(live!.incident), /resolve/i);
      api.account = read;
      await review(live!.incident);
      assert.equal(await enforcementStatus(), undefined);
      assert((await thread()).stopped);
    });
    test('an opt-out already queued when the warning arrives survives manual recovery', async () => {
      await known(dm);
      await ingest(event(send('withdraw', 'stop')));
      await enforcePause(accountId, 'challenge');
      assert.equal(await processNext(api, ai), false);
      await control(
        { action: 'resume-reviewed', incident: (await enforcementStatus())!.incident },
        'operator',
        api as Unipile,
      );
      assert((await thread()).stopped);
      assert.equal(sent.length, 0);
    });
    test('unrelated conversations remain eligible beyond 300 requests per hour', async () => {
      await db().query(
        "INSERT INTO bot_request_budget SELECT 'a'||i,'c'||i,now() FROM generate_series(1,300) i",
      );
      const accepted = await Promise.all(
        Array.from({ length: 15 }, (_, i) => admitTurn('peer' + i, 'dm' + i)),
      );
      assert(accepted.every(Boolean));
    });
    test('an uncommitted reservation leaves independent actors and chats free', async () => {
      await transaction(async (held) => {
        assert(await admitRequest(held, 'busy-person', 'busy-chat'));
        await transaction(async (other) => {
          await other.query("SET LOCAL lock_timeout='500ms'");
          assert(await admitRequest(other, 'another-person', 'another-chat'));
        });
      });
    });
    test('independent chats cannot double-spend the last turn for the same actor', async () => {
      await db().query("INSERT INTO bot_request_budget SELECT 'same','c',now() FROM generate_series(1,11)");
      const accepted = await Promise.all(Array.from({ length: 15 }, (_, i) => admitTurn('same', 'dm' + i)));
      assert.equal(accepted.filter(Boolean).length, 1);
      assert(await admitTurn('another', 'dm0'));
    });
    test('preparation retries reuse the last admitted turn only in the original chat', async () => {
      await db().query("INSERT INTO bot_request_budget SELECT 'same','c',now() FROM generate_series(1,11)");
      const retries = await Promise.all(Array.from({ length: 4 }, () => admitTurn('same', 'dm', 'once')));
      assert(retries.every(Boolean));
      assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 12);
      assert.equal(await admitTurn('same', 'other', 'once'), false);
      assert.equal(await admitTurn('same', 'dm', 'new'), false);
    });
    test('independent actors cannot double-spend the last turn in the same chat', async () => {
      await db().query("INSERT INTO bot_request_budget SELECT 'a'||i,$1,now() FROM generate_series(1,29) i", [
        mac('budget-chat', 'group'),
      ]);
      const accepted = await Promise.all(
        Array.from({ length: 15 }, (_, i) => admitTurn('peer' + i, 'group')),
      );
      assert.equal(accepted.filter(Boolean).length, 1);
      assert(await admitTurn('peer0', 'another'));
    });
  });

  test('a bare lowercase hugo in a DM answers once without a model call', async () => {
    const call = event(send('call', 'hugo'));
    await drain(call);
    assert.equal((await reply()).text, 'Yeah? What’s up?');
    await drain({ ...call, eventId: 'duplicate' });
    assert.equal(await deliverNext(api), false);
    assert.equal(seen.length, 0);
    assert.equal(sent.length, 1);
  });

  describe('delayed first notifications', () => {
    beforeEach(async () => {
      await db().query('DELETE FROM bot_history_usage; DELETE FROM bot_history_limits');
      await db().query(
        "INSERT INTO bot_history_usage(account_key,allowance,remaining,reset_at) VALUES ($1,3000,2850,now()+interval '1 hour')",
        [mac('history-limit', accountId)],
      );
      await drain(event(send('old', 'what is salsa?')));
      await reply();
      reads.length = 0;
    });

    test('identical webhook during verification cannot restart a recovered reply, but a stop can', async () => {
      const incoming = send('race', 'what is a platypus?');
      const hint = { ...chat(dm), lastMessageAt: incoming.at };
      assert(await checkChatUpdate(api, accountId, hint));
      await drain();
      const normal = api.messages;
      let checks = 0;
      api.messages = async (...args) => {
        checks++;
        const batch = await normal(...args);
        await ingest(event(incoming));
        return batch;
      };
      assert(await deliverNext(api));
      assert.equal(sent.length, 2, 'the original reservation should send on its first check');
      assert.equal(checks, 1);
      assert.equal(await processNext(api, ai), false);
      assert.equal(await deliverNext(api), false);
      const other = send('another', 'how does it swim?');
      await drain(event(other));
      api.messages = async (...args) => {
        const batch = await normal(...args);
        await ingest(event(send('new-stop', 'stop')));
        return batch;
      };
      assert(await deliverNext(api));
      assert.equal(sent.length, 2);
      await drain();
      assert((await thread()).stopped);
      assert.equal(await deliverNext(api), false);
    });
    test('a fresh inbox timestamp beats the missing message webhook, late delivery stays single', async () => {
      const first = send('first', 'what is a capybara?');
      api.chats = async () => ({ items: [{ ...chat(dm), lastMessageAt: first.at }] });
      assert.equal(await scanInbox(api, accountId), true);
      assert.deepEqual(reads, [dm]);
      await drain();
      assert.equal((await reply()).quoted, 'first');
      await drain(event(first));
      assert.equal(await deliverNext(api), false);
      assert.equal(sent.length, 2);
      assert.equal(seen.length, 2);
    });
    test('a verified alternate chat update recovers only the canonical DM and beats a late webhook', async () => {
      const key = webhookKey(accountId, 'alias');
      await db().query('INSERT INTO chat_routes(chat_id,webhook_key) VALUES ($1,$2)', [dm, key]);
      const incoming = send('opening', 'what is futsal?');
      const hint = { ...chat('alias'), lastMessageAt: incoming.at };
      assert.equal(await checkChatUpdate(api, accountId, hint), false);
      await db().query('UPDATE chat_routes SET verified=true,run_at=NULL WHERE webhook_key=$1', [key]);
      assert.equal(await checkChatUpdate(api, accountId, { ...hint, group: true }), false);
      assert.deepEqual(reads, []);
      assert.equal(await checkChatUpdate(api, accountId, hint), true);
      assert.equal(await checkChatUpdate(api, accountId, { ...hint, id: dm }), false);
      assert.deepEqual(reads, [dm]);
      await drain();
      const result = await reply();
      assert.equal(result.quoted, incoming.id);
      assert.equal(result.chat, dm);
      await drain(event(incoming, 'alias'));
      assert.equal(await deliverNext(api), false);
      assert.equal(sent.length, 2);
    });
    test('a changed or ambiguous alternate chat route cannot recover a DM', async () => {
      const key = webhookKey(accountId, 'alias');
      await db().query('INSERT INTO chat_routes(chat_id,webhook_key,verified) VALUES ($1,$2,true)', [
        dm,
        key,
      ]);
      const incoming = send('opening', 'what is futsal?');
      const hint = { ...chat('alias'), lastMessageAt: incoming.at };
      await db().query(
        "INSERT INTO threads(id,name,is_group,selected,started_at) VALUES ('alias','ambiguous',false,false,now())",
      );
      assert.equal(await checkChatUpdate(api, accountId, hint), false);
      assert.deepEqual(reads, []);
      await db().query("DELETE FROM threads WHERE id='alias'");
      const normal = api.messages;
      api.messages = async (...args) => {
        const batch = await normal(...args);
        await db().query('DELETE FROM chat_routes WHERE webhook_key=$1', [key]);
        return batch;
      };
      assert.equal(await checkChatUpdate(api, accountId, hint), false);
      assert.deepEqual(reads, [dm]);
      assert.equal(await processNext(api, ai), false);
      assert.equal(await deliverNext(api), false);
    });
    test('only admitted activity starts a shared watch that covers the measured delivery gap', async () => {
      const accepted = send('approved', 'hello');
      const unsigned = send('unknown', 'hello', { chatId: 'unknown' });
      await ingest(event(accepted));
      await ingest(event(unsigned));
      assert.equal(await startWatch(accountId, event(unsigned).eventId), false);
      assert.equal(await startWatch('wrong', event(accepted).eventId), false);
      const watchers = await Promise.all([1, 2, 3].map(() => startWatch(accountId, event(accepted).eventId)));
      assert.equal(watchers.filter(Boolean).length, 1);
      assert.equal(scanDelays[0], 2000);
      // Allow 1.75s each for the directory and history. The measured opening
      // DM was 66.544s after activity, which may itself trail the watch by 26s.
      const observed = 66544;
      for (let dmAt = 0; dmAt <= 67000 + 26000; dmAt += 100) {
        const readAt = scanDelays.find((t) => t >= dmAt);
        assert(readAt && readAt + 3500 < dmAt + 7554);
      }
      for (const offset of [0, 26000]) {
        const dmAt = observed + offset;
        const readAt = scanDelays.find((t) => t >= dmAt);
        assert(readAt && readAt + 3500 < dmAt + 7554);
      }
    });
    test('a fresh read of a sent Hugo message starts one watch across canonical, alternate and message events', async () => {
      const at = new Date().toISOString();
      const key = webhookKey(accountId, 'alias');
      await db().query('INSERT INTO chat_routes(chat_id,webhook_key) VALUES ($1,$2)', [dm, key]);
      assert.equal(await startReadWatch(accountId, 'alias', sent[0].id, at), false);
      await db().query('UPDATE chat_routes SET verified=true,run_at=NULL WHERE webhook_key=$1', [key]);
      assert.equal(await startReadWatch(accountId, 'alias', sent[0].id, at), true);
      assert.equal(await startReadWatch(accountId, dm, sent[0].id, at), false);
      const accepted = send('approved', 'hello');
      await ingest(event(accepted));
      assert.equal(await startWatch(accountId, event(accepted).eventId), false);
      assert.deepEqual(reads, []);
    });
    test('a read is only a hint for a fresh, approved thread and exact sent message', async () => {
      const now = new Date().toISOString();
      const receipt = sent[0].id;
      for (const at of [
        'invalid',
        new Date(Date.now() - 16000).toISOString(),
        new Date(Date.now() + 6000).toISOString(),
      ])
        assert.equal(await startReadWatch(accountId, dm, receipt, at), false);
      assert.equal(await startReadWatch('wrong', dm, receipt, now), false);
      assert.equal(await startReadWatch(accountId, 'unknown', receipt, now), false);
      assert.equal(await startReadWatch(accountId, dm, 'unknown', now), false);
      await db().query("UPDATE deliveries SET status='unavailable'");
      assert.equal(await startReadWatch(accountId, dm, receipt, now), false);
      await db().query("UPDATE deliveries SET status='sent'; UPDATE threads SET stopped=true");
      assert.equal(await startReadWatch(accountId, dm, receipt, now), false);
      await db().query('UPDATE threads SET stopped=false; UPDATE bot_history_usage SET remaining=5');
      assert.equal(await startReadWatch(accountId, dm, receipt, now), false);
      await db().query('UPDATE bot_history_usage SET remaining=2850');
      assert.equal(await startReadWatch(accountId, dm, receipt, now), true);
      assert.deepEqual(reads, []);
    });
    test('independent list quota protects regular delivery even when chat history has capacity', async () => {
      await db().query(
        "INSERT INTO bot_history_usage(account_key,allowance,remaining,reset_at) VALUES($1,3000,1799,now()+interval '1 hour')",
        [mac('directory-limit', accountId)],
      );
      let lists = 0;
      api.chats = async () => {
        lists++;
        return { items: [] };
      };
      assert.equal(await directoryAvailable(accountId), false);
      assert.equal(await startReadWatch(accountId, dm, sent[0].id, new Date().toISOString()), false);
      assert.equal(await scanInbox(api, accountId), false);
      assert.equal(lists, 0);
      const first = send('first', 'what is grass?');
      assert.equal(await checkChatUpdate(api, accountId, { ...chat(dm), lastMessageAt: first.at }), true);
      await drain(event(first));
      assert.equal((await reply()).quoted, first.id);
    });
    test('chat hint only admits fresh messages from the bound peer and stops when the webhook wins', async () => {
      const m = send('delayed', 'what is coffee?');
      const hint = { ...chat(dm), lastMessageAt: m.at };
      for (const other of [
        { ...hint, id: 'unknown' },
        { ...hint, group: true },
        { ...hint, lastMessageAt: new Date(Date.now() - 120000).toISOString() },
      ]) {
        assert.equal(await checkChatUpdate(api, accountId, other), false);
      }
      assert.equal(await checkChatUpdate(api, 'other', hint), false);
      assert.deepEqual(reads, []);
      const normal = api.messages;
      api.messages = async () => [
        { ...m, senderId: 'stranger' },
        { ...m, chatId: 'other' },
        { ...m, self: true },
      ];
      assert.equal(await checkChatUpdate(api, accountId, hint), false);
      assert.equal(await processNext(api, ai), false);
      await db().query('DELETE FROM bot_history_limits');
      api.messages = async (...args) => {
        await ingest(event(m));
        return normal(...args);
      };
      assert.equal(await checkChatUpdate(api, accountId, hint), false);
      await drain();
      assert.equal((await reply()).quoted, m.id);
      assert.equal(sent.length, 2);
    });
    test('racing hints, usage reserves, provider backoff and opt-out during a read', async () => {
      const m = send('delayed', 'what is a bear?');
      const hint = { ...chat(dm), lastMessageAt: m.at };
      await db().query('UPDATE bot_history_usage SET remaining=10');
      assert.equal(await checkChatUpdate(api, accountId, hint), false);
      await db().query('UPDATE bot_history_usage SET remaining=2850');
      await db().query("INSERT INTO bot_history_limits VALUES ($1,now()+interval '1 minute')", [
        mac('history-limit', accountId),
      ]);
      assert.equal(await checkChatUpdate(api, accountId, hint), false);
      assert.deepEqual(reads, []);
      await db().query('DELETE FROM bot_history_limits');
      const normal = api.messages;
      api.messages = async (...args) => {
        await db().query('UPDATE threads SET stopped=true WHERE id=$1', [dm]);
        return normal(...args);
      };
      assert.deepEqual(
        await Promise.all([checkChatUpdate(api, accountId, hint), checkChatUpdate(api, accountId, hint)]),
        [false, false],
      );
      assert.deepEqual(reads, [dm]);
      assert.equal(await processNext(api, ai), false);
    });
    test('one self echo cannot burn history quota or suppress the next real timestamp', async () => {
      const echo = send('echo', 'reply', { senderId: self, self: true });
      const hint = { ...chat(dm), lastMessageAt: echo.at };
      assert.equal(await checkChatUpdate(api, accountId, hint), false);
      assert.equal(await checkChatUpdate(api, accountId, hint), false);
      assert.deepEqual(reads, [dm]);
      const next = send('real', 'what is a kangaroo?');
      assert.equal(await checkChatUpdate(api, accountId, { ...hint, lastMessageAt: next.at }), true);
    });
    test('concurrent inbox reads share a cooldown and honor list Retry-After', async () => {
      let count = 0;
      api.chats = async () => {
        count++;
        throw new ProviderError(429, 180);
      };
      await Promise.all([scanInbox(api, accountId), scanInbox(api, accountId)]);
      assert.equal(count, 1);
      assert.equal(await directoryAvailable(accountId), false);
      assert.equal(
        (await db().query("SELECT 1 FROM bot_history_limits WHERE retry_at>now()+interval '2 minutes'"))
          .rowCount,
        1,
      );
      assert.equal(await scanInbox(api, accountId), false);
      assert.equal(count, 1);
    });
  });

  describe('private form requests', () => {
    const url = 'https://www.samplecafe.ca/waitlist';
    const form =
      '<form method="post" action="/waitlist">' +
      '<label>Email<input type="email" name="email" required></label>' +
      '<label>Phone<input type="tel" name="phone" required></label>' +
      '<button type="submit">Join waitlist</button></form>';
    const start = 'Join Sample Cafe waitlist';
    const email = 'sample.person@example.org';
    const corrected = 'sample.person+updated@example.org';
    const phone = '+16045550123';
    const guest = 'Casey Vale';
    const appointment: FormSpec = {
      label: 'Sample Studio',
      url: 'https://www.samplestudio.ca/appointments',
      button: 'Book appointment',
    };
    const slot =
      '<input type="date" name="date" required>' +
      '<input type="time" name="time" required>' +
      '<input type="text" name="name" required>';
    const studioForm =
      '<form method="post" action="/appointments">' +
      '<input type="text" name="service" required>' +
      slot +
      '<input type="email" name="email"><button>Book appointment</button></form>';

    function tomorrow(at: string) {
      return Temporal.Instant.from(at)
        .toZonedDateTimeISO(localZone('America/Vancouver', at))
        .toPlainDate()
        .add({ days: 1 })
        .toString();
    }

    const dayLabel = (iso: string) =>
      new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      });

    async function cleared() {
      const result = await db().query(
        "SELECT 1 FROM bot_actions WHERE chat_id=$1 AND requester LIKE 'form:%'",
        [dm],
      );
      assert.equal(result.rowCount, 0);
    }

    async function formSession(t: TestContext, spec: FormSpec, html: string, configured = true) {
      const original = process.env;
      const recommendations = t.mock.method(ai, 'restaurants');
      t.after(() => {
        process.env = original;
        assert.equal(recommendations.mock.callCount(), 0);
        assert.equal(seen.length, 0);
        assert(sent.every((m) => m.chat === dm && m.quoted === undefined));
      });
      process.env = {
        ...original,
        HUGO_WEB_ENABLED: '1',
        HUGO_REQUEST_FORMS: JSON.stringify(configured ? [spec] : []),
      };
      await db().query('DELETE FROM bot_web_budget');
      const page = { html, ambiguous: false };
      const visits: string[] = [];
      const posts: URLSearchParams[] = [];
      const transport: typeof documentHtml = async (target, post, publicPage) => {
        assert.equal(!!publicPage, !configured);
        visits.push(target.href);
        if (!post) return page.html;
        posts.push(new URLSearchParams(post.body));
        post.approval.dispatched = true;
        if (page.ambiguous) return '<output>Confirmed another-request</output>';
        return '<output>Confirmed ' + post.id + '</output>';
      };
      async function turn(text: string, replyTo?: string) {
        const message = send('turn-' + sent.length, text, { replyTo });
        await drainWith(transport, event(message));
        assert.equal(posts.length, 0, 'the last answer still needs the live DM check');
        const out = await reply('reply', transport);
        assert(
          (visits.length || /send the appointment link/i.test(out.text)) &&
            visits.every((target) => target === spec.url),
        );
        assert.doesNotMatch(out.text, /reply .?(?:join|book|reserve|confirm)\b/i);
        const decoded = history(await thread());
        assert.doesNotMatch(JSON.stringify([sent, decoded]), /sample\.person|16045550123|Casey Vale/i);
        // The fake provider must return the same self message that Hugo actually sent
        // when the worker checks the live conversation before the next reply.
        const prompt = decoded.find((m) => m.senderId === 'owner' && m.id === out.id);
        assert(prompt);
        tick = Math.max(tick, Date.parse(prompt.at));
        send(out.id, out.text, { self: true, senderId: self, replyTo: out.quoted, at: prompt.at });
        return out.text;
      }
      return { page, posts, transport, turn, visits };
    }
    const snappyURL = 'https://gosnappy.io/lineup/?force=true&storeId=5065';
    const party = /party size|how many|number of (?:guests|people)|guest count|headcount/i;
    const mobile = /phone|mobile/i;
    const day = /\bday\b|\bdate\b|\bwhen\b/i;
    const time = /\btime\b|\bwhen\b/i;
    function asksFor(text: string, ...essentials: RegExp[]) {
      // A field mentioned only in the disclosure isn't a question.
      const question = text.split('privacy-policy.html').at(-1)!;
      for (const field of essentials) assert.match(question, field);
      assert.equal(text.match(/\?/g)?.length, 1, text);
      assert.doesNotMatch(text, /reply .?(?:join|book|reserve|confirm)\b/i);
    }
    function assertNotice(text: string) {
      assert.match(text, /Coquitlam/i);
      assert.match(text, /your number signs you up for Big Way’s waitlist updates/i);
      assert.match(text, /mobile number/i);
      assert.match(text, /terms and privacy policy/i);
      assert.match(text, /promo texts/i);
      assert.match(text, /“Terms” for details/i);
      assert(text.includes('mobile number') && text.indexOf('?') < text.indexOf('promo texts'));
      assert.doesNotMatch(text, /join with texts/i);
    }
    async function snappy(t: TestContext, outcome: 'unknown' | 'confirmed' = 'unknown') {
      const original = process.env;
      process.env = { ...original, HUGO_WEB_ENABLED: '1', HUGO_BIG_WAY_STORES: '5065' };
      t.after(() => {
        process.env = original;
      });
      await db().query('DELETE FROM bot_web_budget');
      const submissions: unknown[] = [];
      const browser: FormTransport = {
        async inspectSnappy(url, street) {
          assert.equal(url, snappyURL);
          assert.equal(street, '2929 Barnet Hwy');
          return { fingerprint: 'snappy-form-1', waiting: 7 };
        },
        async submitSnappy(url, street, fingerprint, values, consent, beforeFill) {
          submissions.push(values);
          assert(beforeFill && (await beforeFill()));
          assert.equal(url, snappyURL);
          assert.equal(street, '2929 Barnet Hwy');
          assert.equal(fingerprint, 'snappy-form-1');
          const numberTurn = messages.findIndex((m) => !m.self && m.text.includes(phone));
          assert(numberTurn > 0);
          const notice = messages[numberTurn - 1];
          assert(notice.self);
          assertNotice(notice.text);
          assert.deepEqual(consent, { kind: 'mobile-after-notice', promptId: notice.id });
          return outcome;
        },
      };
      async function turn(text: string, replyTo?: string) {
        const message = send('user-' + sent.length, text, { replyTo });
        await drainWith(browser, event(message));
        assert.equal(submissions.length, 0);
        const out = await reply('reply', browser);
        assert.equal(out.chat, dm);
        // Public branch lookups can quote the original request. Private form
        // questions and receipts must never quote the contact answer.
        if (out.quoted !== undefined) {
          assert.equal(out.quoted, message.id);
          assert.match(out.text, /which Big Way location|live waitlist.*Snappy/i);
          assert.doesNotMatch(text, /Casey Vale|1604555012[34]|442079460123/);
        }
        assert.equal(seen.length, 0);
        const decoded = history(await thread());
        assert.doesNotMatch(JSON.stringify([sent, decoded]), /Casey Vale|1604555012[34]|442079460123/);
        const prompt = decoded.at(-1)!;
        tick = Math.max(tick, Date.parse(prompt.at));
        send(out.id, out.text, { self: true, senderId: self, at: prompt.at, replyTo: out.quoted });
        return out.text;
      }
      return { turn, submissions, browser };
    }
    test('a failed Big Way question and a scheduled reminder never silence DM check-ins', async (t) => {
      const { turn, browser, submissions } = await snappy(t, 'confirmed');
      await drain(event(send('schedule', 'remind me in 10 minutes to stretch')));
      await reply();
      assert.equal(await turn('Can you book a table at bigway for me'), 'Which Big Way location?');
      await drainWith(browser, event(send('branch', 'Coquitlam')));
      // Simulate the form question failing preflight, before any send.
      assert(
        await deliverNext(
          {
            ...api,
            messages: async () => {
              throw new ProviderError();
            },
          },
          ai,
          browser,
        ),
      );
      assert.deepEqual((await db().query("SELECT status FROM deliveries WHERE plan_id='branch'")).rows, [
        { status: 'unavailable' },
      ]);
      assert.equal(sent.length, 2);
      const first = await turn('Yo u there');
      assert.match(first, /I.m here/i);
      asksFor(first, /name/i, mobile, party);
      assertNotice(first);
      assert.match((await reply('chat_reminder')).text, /stretch/i);
      const second = await turn('hugo u there');
      assert.match(second, /I.m here/i);
      asksFor(second, /name/i, mobile, party);
      assertNotice(second);
      assert.equal(submissions.length, 0);
      assert.equal((await db().query('SELECT 1 FROM bot_web_budget')).rowCount, 1);
      assert.match(await turn(guest + ', ' + phone + ', 2'), /on the waitlist.*Coquitlam.*for 2/i);
      assert.deepEqual(submissions, [{ partySize: '2', name: guest, phone }]);
      await cleared();
    });
    test('a check-in cannot fill the last missing name or authorize a signup', async (t) => {
      const { turn, submissions } = await snappy(t, 'confirmed');
      assertNotice(await turn('book Big Way Coquitlam for two'));
      assert.match(await turn(phone), /name/i);
      for (const ping of ['Yo u there', 'hugo u there', 'hey, are you still there?', '??']) {
        const prompt = await turn(ping);
        assert.match(prompt, /I.m here.*name/i);
        assert.doesNotMatch(prompt, /mobile|party size/i);
        assert.equal(submissions.length, 0);
      }
      assert.match(await turn(guest), /on the waitlist.*Coquitlam.*for 2/i);
      assert.deepEqual(submissions, [{ partySize: '2', name: guest, phone }]);
      await cleared();
    });
    test('a DM can check the sole Big Way form while waiting for a branch and uses one browser allowance', async (t) => {
      const { turn, submissions } = await snappy(t);
      await drain(event(send('initial', 'Hugo, join Big Way waitlist')));
      // Use the isolated local database for the thread. Only the tool router
      // sees the simulated cloud browser settings, with no live transport.
      const chat = await thread();
      await transaction(async (c) => {
        await c.query("DELETE FROM deliveries WHERE chat_id=$1 AND status='pending'", [dm]);
        const local = process.env;
        try {
          process.env = { ...local, HUGO_CLOUD: '1', VERCEL: '1', HUGO_SNAPPY_BROWSER: 'serverless' };
          delete process.env.IGBOT_TABLE_BROWSER;
          t.mock.property(process, 'platform', 'linux');
          t.mock.property(process, 'arch', 'x64');
          assert(
            await handleTool(c, chat, history(chat), 'igbot', new Date().toISOString(), 'fixture-actor'),
          );
        } finally {
          process.env = local;
        }
      });
      const targets: import('../src/server/late-reply').FollowUpTarget[] = [];
      assert(await deliverNext(api, ai, undefined, (q) => targets.push(q)));
      assert.equal(sent[0].text, 'Which Big Way location?');
      const q = targets[0];
      assert.equal(q.previewUrl, snappyURL);
      assert.equal(q.promptId, sent[0].id);
      await inspectWhileChoosing(q.chatId, q.promptId, q.previewUrl, async () => ({
        fingerprint: 'snappy-form-1',
      }));
      const prompt = history(await thread()).at(-1)!;
      tick = Math.max(tick, Date.parse(prompt.at));
      send(sent[0].id, sent[0].text, { self: true, senderId: self, at: prompt.at, replyTo: sent[0].quoted });
      assertNotice(await turn('coquitlam centre'));
      assert.equal((await db().query('select 1 from bot_web_budget')).rowCount, 1);
      assert.match(await turn('cancel'), /cancelled/i);
      assert.equal(submissions.length, 0);
      await cleared();
    });
    test('Big Way combines name and mobile with the notice, then retries only the missing mobile', async (t) => {
      const { turn, submissions } = await snappy(t);
      const first = await turn('use the computer to join Big Way Coquitlam waitlist for two');
      assert.match(first, /7 parties/i);
      asksFor(first, /name/i, mobile);
      assertNotice(first);
      assert.doesNotMatch(first, party);
      const notice = await turn(guest);
      assertNotice(notice);
      assert.doesNotMatch(notice, /Browserbase/i);
      for (const text of ['yes', 'join']) assertNotice(await turn(text));
      const retry = await turn('+442079460123');
      assert.match(retry, /\+1/);
      assertNotice(retry);
      assert.match(await turn(phone), /couldn.t verify.*check your texts/i);
      assert.deepEqual(submissions, [{ partySize: '2', name: guest, phone }]);
      await cleared();
    });
    test('the remote Snappy number question discloses Browserbase alongside the text terms', () => {
      const question = formPrompt({
        spec: {
          label: 'Big Way Coquitlam',
          url: snappyURL,
          button: 'Join waitlist',
          timeZone: 'America/Vancouver',
        },
        fields: ['partySize', 'name', 'phone'],
        values: { partySize: '2', name: guest },
        fingerprint: 'snappy-form-1',
        snappy: { street: '2929 Barnet Hwy', engine: 'browserbase/us-west-2/test' },
      });
      assertNotice(question);
      assert.match(question, /Browserbase/i);
      assert.doesNotMatch(question, /Casey Vale/i);
    });
    test('one reply to the inline Big Way notice can provide both the name and number', async (t) => {
      const { turn, submissions } = await snappy(t, 'confirmed');
      const question = await turn('join Big Way Coquitlam waitlist for two');
      assertNotice(question);
      asksFor(question, /name/i, mobile);
      const result = await turn(guest + ', ' + phone, sent.at(-1)!.id);
      assert.match(result, /on the waitlist.*Coquitlam.*for 2/i);
      assert.equal(sent.length, 2);
      assert.deepEqual(submissions, [{ partySize: '2', name: guest, phone }]);
      await cleared();
    });
    test('one Big Way question and one answer are enough even with no initial party count', async (t) => {
      const { turn, submissions } = await snappy(t, 'confirmed');
      const question = await turn('join Big Way Coquitlam waitlist');
      asksFor(question, party, /name/i, mobile);
      assertNotice(question);
      assert.doesNotMatch(question, /party of (?:4|undefined)|email/i);
      const result = await turn('party of 3, ' + guest + ', ' + phone);
      assert.match(result, /on the waitlist.*Coquitlam.*for 3/i);
      assert.equal(sent.length, 2);
      assert.deepEqual(submissions, [{ partySize: '3', name: guest, phone }]);
      await cleared();
    });
    test('Big Way keeps the original notice when the mobile number arrives before the name', async (t) => {
      const { turn, submissions } = await snappy(t, 'confirmed');
      assertNotice(await turn('join Big Way Coquitlam waitlist for two'));
      const next = await turn(phone, sent[0].id);
      asksFor(next, /name/i);
      assert.doesNotMatch(next, mobile);
      assert.equal(submissions.length, 0);
      assert.match(await turn(guest), /on the waitlist.*Coquitlam.*for 2/i);
      assert.deepEqual(submissions, [{ partySize: '2', name: guest, phone }]);
      await cleared();
    });
    test('the original Big Way notice must still be present when the last detail arrives', async (t) => {
      const { turn, submissions } = await snappy(t);
      assertNotice(await turn('join Big Way Coquitlam waitlist for two'));
      asksFor(await turn(phone), /name/i);
      assert.equal(messages.splice(1, 1)[0].id, sent[0].id);
      assert.match(await turn(guest), /didn.t join/i);
      assert.equal(submissions.length, 0);
      await cleared();
    });
    test('a corrected Big Way number must be tied to a new notice', async (t) => {
      const { turn, submissions } = await snappy(t, 'confirmed');
      assertNotice(await turn('join Big Way Coquitlam waitlist for two'));
      asksFor(await turn('+16045550124'), /name/i);
      const updated = await turn('change my phone');
      assertNotice(updated);
      asksFor(updated, /name/i, mobile);
      assert.match(await turn(guest + ', ' + phone), /on the waitlist.*Coquitlam.*for 2/i);
      assert.deepEqual(submissions, [{ partySize: '2', name: guest, phone }]);
      await cleared();
    });
    test('a Big Way number answering an older prompt cannot authorize signup', async (t) => {
      const { turn, submissions } = await snappy(t);
      await turn('join Big Way Coquitlam waitlist for two');
      assertNotice(await turn(guest));
      assert.match(await turn(phone, sent[0].id), /older message/i);
      assert.equal(submissions.length, 0);
      await cleared();
    });
    test('a combined answer to an altered initial Snappy notice cannot submit a request', async (t) => {
      const { turn, submissions } = await snappy(t);
      assertNotice(await turn('join Big Way Coquitlam waitlist for two'));
      messages.at(-1)!.text = 'Name and phone?';
      assert.match(await turn(guest + ', ' + phone), /didn.t submit/i);
      assert.equal(submissions.length, 0);
      await cleared();
    });
    test('a shortened live number question without the terms cannot trigger a Big Way submission', async (t) => {
      const { turn, submissions } = await snappy(t);
      await turn('join Big Way Coquitlam waitlist for two');
      assertNotice(await turn(guest));
      messages.at(-1)!.text = 'What’s your mobile number?';
      assert.match(await turn(phone), /didn.t submit/i);
      assert.equal(submissions.length, 0);
      await cleared();
    });
    test('Big Way keeps an explicit party count across a branch question and lets the person decline', async (t) => {
      const { turn, submissions } = await snappy(t);
      assert.match(await turn('join Big Way waitlist for 3'), /Which Big Way location/);
      const question = await turn('Coquitlam');
      assert.match(question, /7 parties/i);
      assertNotice(question);
      asksFor(question, /name/i, mobile);
      assert.doesNotMatch(question, party);
      const notice = await turn(guest);
      assertNotice(notice);
      assert.match(question, /for 3/i);
      assert.match(await turn('cancel'), /cancelled/i);
      assert.equal(submissions.length, 0);
      await cleared();
    });
    test('a booking followed by Coquitlam Centre becomes one short DM question about the live queue', async (t) => {
      const { turn, submissions } = await snappy(t, 'confirmed');
      assert.equal(await turn('Hugo, book Big Way'), 'Which Big Way location?');
      const question = await turn('coquitlam centre');
      assert.equal(
        question.split('\n')[0],
        'Coquitlam Centre, gotcha. What’s your name, mobile number and party size?',
      );
      assertNotice(question);
      assert.doesNotMatch(question, /https?:|reserved/i);
      assert(question.length <= 210);
      assert.match(await turn(guest + ', ' + phone + ', 3'), /on the waitlist.*Coquitlam.*for 3/i);
      assert.deepEqual(submissions, [{ partySize: '3', name: guest, phone }]);
      await cleared();
    });
    test('Snappy terms links are available on demand without sending the request', async (t) => {
      const { turn, submissions } = await snappy(t, 'confirmed');
      await turn('book Big Way Coquitlam for 2');
      const terms = await turn('terms');
      assert.match(terms, /https:\/\/gosnappy\.io\/terms-of-service\.html/);
      assert.match(terms, /https:\/\/gosnappy\.io\/privacy-policy\.html/);
      assert.match(terms, /Google reCAPTCHA/);
      assert.match(terms, /Msg & data rates may apply/i);
      assert.match(terms, /frequency varies.*opt out anytime/i);
      assert.match(terms, /waitlist updates, offers and promotions/i);
      assertNotice(terms);
      assert.equal(submissions.length, 0);
      assert.match(await turn(guest + ', ' + phone), /on the waitlist.*for 2/i);
      await cleared();
    });
    test('looking up a Big Way link followed by a location never starts signup', async (t) => {
      const { turn } = await snappy(t);
      assert.equal(await turn('Hugo, can I get the Big Way waitlist link?'), 'Which Big Way location?');
      const handoff = await turn('Coquitlam Centre');
      assert.match(handoff, /live waitlist.*Snappy/i);
      assert.doesNotMatch(handoff, /name|mobile|phone number|promo/i);
      assert(handoff.endsWith(snappyURL));
      await cleared();
    });
    for (const request of [
      'book Big Way Coquitlam now',
      'can u get on the waitlist at Big Way Coquitlam?',
      'get us in at Big Way Coquitlam',
      'can you get us on the Big Way Coquitlam waitlist?',
    ]) {
      test('a clear immediate queue request asks once with no link preview: ' + request, async (t) => {
        const { turn, submissions } = await snappy(t);
        const question = await turn(request);
        assert.equal(
          question.split('\n')[0],
          'Coquitlam, gotcha. What’s your name, mobile number and party size?',
        );
        assertNotice(question);
        assert.doesNotMatch(question, /https?:/);
        assert.equal(submissions.length, 0);
      });
    }
    test('a scheduled table remains a handoff even if the branch arrives separately', async (t) => {
      const { turn, submissions } = await snappy(t);
      assert.equal(await turn('book Big Way on Jan 5 for 3'), 'Which Big Way location?');
      const link = await turn('coquitlam centre');
      assert(link.endsWith(snappyURL));
      assert.doesNotMatch(link, /name|mobile|promo/i);
      assert.equal(submissions.length, 0);
      await cleared();
    });
    test('asking to reserve later never starts a live Big Way signup', async (t) => {
      const { turn } = await snappy(t);
      assert.match(await turn('book Big Way Coquitlam for tomorrow at 3pm'), /live waitlist.*Snappy/i);
      await cleared();
    });
    async function waitlist(t: TestContext) {
      const session = await formSession(t, { label: 'Sample Cafe', url, button: 'Join waitlist' }, form);
      const { turn, transport } = session;
      async function askForPhone() {
        await turn(start);
        assert.match(await turn(email), /phone|number|mobile/i);
        assert.equal(session.posts.length, 0);
      }
      async function replayLastAnswer() {
        const answer = messages.findLast((m) => !m.self)!;
        await drainWith(transport, event(answer));
        assert.equal(await deliverNext(api, ai, transport), false);
        await cleared();
      }
      return { ...session, askForPhone, replayLastAnswer };
    }

    test('an unconfigured public booking link gets a read-only handoff without collecting details', async (t) => {
      const { turn, posts, visits } = await formSession(t, appointment, studioForm, false);
      const result = await turn('Book an appointment at ' + appointment.url);
      assert.match(result, /service, date, time, and name/i);
      assert.match(result, /finish on the original page/i);
      assert.match(result, /haven.t submitted/i);
      assert.doesNotMatch(result, /email|\?/i);
      assert.deepEqual(visits, [appointment.url]);
      assert.equal(posts.length, 0);
      await cleared();
    });

    test('a booking request can arrive one turn before the link without losing the slot or service', async (t) => {
      const { turn, posts } = await formSession(t, appointment, studioForm);
      assert.match(
        await turn('Hugo, book a haircut appointment tomorrow at 3pm'),
        /send the appointment link/i,
      );
      const question = await turn(appointment.url);
      asksFor(question, /name/i);
      assert.doesNotMatch(question, /day|time|service|email/i);
      assert.match(await turn(guest), /appointment is confirmed at Sample Studio \(haircut\).*3pm/i);
      assert.equal(posts.length, 1);
      assert.deepEqual(Object.fromEntries(posts[0]), {
        date: tomorrow(messages[0].at),
        time: '15:00',
        service: 'haircut',
        name: guest,
      });
    });
    test('a private field sent after draft cleanup stays out of history and the model', async (t) => {
      const { turn } = await formSession(t, appointment, studioForm);
      await turn('book an appointment tomorrow at 3pm at ' + appointment.url);
      await turn('service: Haircut');
      await db().query("DELETE FROM bot_actions WHERE requester LIKE 'form:%'");
      assert.match(await turn(guest), /closed that request/i);
      await cleared();
    });
    test('a question about why a contact field is required never becomes a name', async (t) => {
      const { turn, posts } = await waitlist(t);
      await turn(start);
      const explanation = await turn('why do you need my email?');
      assert.match(explanation, /requires it/i);
      assert.doesNotMatch(explanation, /until you approve/i);
      assert.match(await turn(email), /phone/i);
      await turn('cancel');
      assert.equal(posts.length, 0);
    });
    test('a generic acknowledgement or old command cannot be submitted as a guest name', async (t) => {
      const { turn, posts } = await formSession(t, appointment, studioForm);
      await turn('Book a haircut appointment tomorrow at 3pm at ' + appointment.url);
      for (const message of ['yes', 'book', 'not sure']) assert.match(await turn(message), /what name/i);
      await turn('cancel');
      assert.equal(posts.length, 0);
      await cleared();
    });

    test('an appointment link uses the requested slot and asks only for the missing service and name', async (t) => {
      const { turn, posts } = await formSession(t, appointment, studioForm);
      const first = await turn('Book an appointment tomorrow at 3pm at ' + appointment.url);
      const date = tomorrow(messages[0].at);
      asksFor(first, /service/i, /name/i);
      assert.doesNotMatch(first, /what day|what time|email/i);
      // Both free-text fields are missing. Do not guess which answer is
      // the name and accidentally include it in the service receipt.
      const ambiguous = await turn(guest);
      asksFor(ambiguous, /service/i, /name/i);
      assert.match(ambiguous, /label/i);
      const remaining = await turn('service: Haircut');
      asksFor(remaining, /name/i);
      assert.doesNotMatch(remaining, /service/i);
      const result = await turn(guest);
      assert.equal(
        result,
        'Your appointment is confirmed at Sample Studio (Haircut) on ' +
          dayLabel(date) +
          ' at 3pm (Vancouver time).',
      );
      assert.equal(posts.length, 1);
      assert.deepEqual(Object.fromEntries(posts[0]), {
        service: 'Haircut',
        date,
        time: '15:00',
        name: guest,
      });
      await cleared();
    });

    test('a single appointment answer can include service, day, time and name', async (t) => {
      const { turn, posts } = await formSession(t, appointment, studioForm);
      const question = await turn('Book an appointment at ' + appointment.url);
      asksFor(question, /service/i, day, time, /name/i);
      assert.doesNotMatch(question, /email/i);
      const result = await turn('service: Haircut, tomorrow at 3pm, name: ' + guest);
      assert.match(result, /appointment is confirmed at Sample Studio \(Haircut\).*3pm/i);
      assert.equal(sent.length, 2);
      assert.equal(posts.length, 1);
      assert.deepEqual(Object.fromEntries(posts[0]), {
        service: 'Haircut',
        date: tomorrow(messages.at(-2)!.at),
        time: '15:00',
        name: guest,
      });
      assert.deepEqual((await thread()).plans, []);
      await cleared();
    });

    async function reservation(t: TestContext) {
      const spec: FormSpec = {
        label: 'Sample Cafe',
        url: 'https://www.samplecafe.ca/tables',
        button: 'Reserve',
      };
      const html =
        '<form method="post" action="/tables">' +
        '<input type="number" name="party_size" min="2" max="6" required>' +
        slot +
        '<button>Reserve</button></form>';
      return formSession(t, spec, html);
    }
    test('a named reservation uses the venue party range and accepts date and time together', async (t) => {
      const { turn, posts } = await reservation(t);
      asksFor(await turn('Reserve a table at Sample Cafe'), party, day, time, /name/i);
      assert.match(await turn('8'), /2 to 6/i);
      const remaining = await turn('four');
      asksFor(remaining, day, time, /name/i);
      assert.doesNotMatch(remaining, party);
      asksFor(await turn('tomorrow at 7pm'), /name/i);
      const date = tomorrow(messages.at(-2)!.at);
      const result = await turn(guest);
      assert.equal(
        result,
        'Your reservation is confirmed at Sample Cafe for 4 on ' +
          dayLabel(date) +
          ' at 7pm (Vancouver time).',
      );
      assert.equal(posts.length, 1);
      assert.deepEqual(Object.fromEntries(posts[0]), { party_size: '4', date, time: '19:00', name: guest });
      await cleared();
    });

    test('a single reservation answer can include count, day, time and name', async (t) => {
      const { turn, posts } = await reservation(t);
      asksFor(await turn('Reserve a table at Sample Cafe'), party, day, time, /name/i);
      const result = await turn('four, tomorrow at 7pm, ' + guest);
      const date = tomorrow(messages.at(-2)!.at);
      assert.match(result, /reservation is confirmed at Sample Cafe for 4.*7pm/i);
      assert.equal(sent.length, 2);
      assert.equal(posts.length, 1);
      assert.deepEqual(Object.fromEntries(posts[0]), { party_size: '4', date, time: '19:00', name: guest });
      await cleared();
    });

    test('asks for both contacts together and submits once on the last valid answer', async (t) => {
      const { turn, posts, replayLastAnswer } = await waitlist(t);
      const first = await turn(start);
      asksFor(first, /email/i, mobile);
      assert.match(first, /send the request to www\.samplecafe\.ca/i);
      assert.doesNotMatch(first, /name/i);
      asksFor(await turn('sample.person@incomplete'), /email/i, mobile);
      const remaining = await turn(email);
      asksFor(remaining, mobile);
      assert.doesNotMatch(remaining, /email/i);
      assert.match(await turn('yes'), /phone|number|mobile/i);
      assert.equal(posts.length, 0);
      assert.match(await turn(phone), /on the waitlist at Sample Cafe/i);
      await replayLastAnswer();
      assert.equal(posts.length, 1);
      assert.deepEqual(
        [...posts[0]],
        [
          ['email', email],
          ['phone', phone],
        ],
      );
    });

    test('a mixed-validity contact answer preserves the email and retries only the invalid phone', async (t) => {
      const { turn, posts, replayLastAnswer } = await waitlist(t);
      asksFor(await turn(start), /email/i, mobile);
      const retry = await turn('email: ' + email + ', phone: invalid');
      asksFor(retry, mobile);
      assert.doesNotMatch(retry, /email/i);
      assert.equal(posts.length, 0);
      assert.match(await turn(phone), /on the waitlist at Sample Cafe/i);
      await replayLastAnswer();
      assert.equal(posts.length, 1);
      assert.deepEqual(Object.fromEntries(posts[0]), { email, phone });
    });

    test('a sign-up uses the same one-question intake with the answers in reverse order', async (t) => {
      const { turn, posts } = await formSession(
        t,
        { label: 'Sample Cafe', url: 'https://www.samplecafe.ca/signup', button: 'Sign up' },
        form.replace('/waitlist', '/signup').replace('Join waitlist', 'Sign up'),
      );
      asksFor(await turn('Sign me up at Sample Cafe'), /email/i, mobile);
      assert.match(await turn(phone + ', ' + email), /signed up with Sample Cafe/i);
      assert.equal(sent.length, 2);
      assert.equal(posts.length, 1);
      assert.deepEqual(Object.fromEntries(posts[0]), { email, phone });
      await cleared();
    });

    test('skips optional contact details in both the questions and the submission', async (t) => {
      const { turn, page, posts } = await waitlist(t);
      page.html = form.replace('name="phone" required', 'name="phone"');
      const question = await turn(start);
      asksFor(question, /email/i);
      assert.doesNotMatch(question, mobile);
      const result = await turn(email);
      assert.match(result, /on the waitlist at Sample Cafe/i);
      assert.doesNotMatch(result, /phone|mobile/i);
      assert.equal(posts.length, 1);
      assert.deepEqual([...posts[0]], [['email', email]]);
      await cleared();
    });

    test('a clear join request alone is enough when every field is optional', async (t) => {
      const { turn, page, posts, replayLastAnswer } = await waitlist(t);
      page.html = form.replaceAll(' required', '');
      assert.match(await turn(start), /on the waitlist at Sample Cafe/i);
      assert.equal(sent.length, 1);
      await replayLastAnswer();
      assert.equal(posts.length, 1);
      assert.deepEqual([...posts[0]], []);
    });

    test('cancellation discards the supplied email and a fresh request starts over', async (t) => {
      const { turn, posts } = await waitlist(t);
      await turn(start);
      await turn(email);
      assert.match(await turn('cancel'), /cancel|stopped|dropped|discard|won’t|won't/i);
      await cleared();
      assert.match(await turn(start), /email/i);
      assert.equal(posts.length, 0);
    });

    test('an email and phone sent together submit without a redundant question', async (t) => {
      const { turn, posts, replayLastAnswer } = await waitlist(t);
      asksFor(await turn(start), /email/i, mobile);
      const result = await turn('my email is ' + email + ' and my phone is ' + phone);
      assert.match(result, /on the waitlist at Sample Cafe/i);
      assert.equal(sent.length, 2);
      await replayLastAnswer();
      assert.equal(posts.length, 1);
      assert.deepEqual(Object.fromEntries(posts[0]), { email, phone });
    });
    test('a correction updates only the chosen detail before the last answer', async (t) => {
      const { askForPhone, turn, posts } = await waitlist(t);
      await askForPhone();
      assert.match(await turn('actually, change my email'), /email/i);
      assert.match(await turn(corrected), /phone|number|mobile/i);
      assert.match(await turn(phone), /on the waitlist at Sample Cafe/i);
      assert.equal(posts.length, 1);
      assert.deepEqual(Object.fromEntries(posts[0]), { email: corrected, phone });
      await cleared();
    });

    test('a final answer to an older question cannot trigger a submission', async (t) => {
      const { askForPhone, turn, posts } = await waitlist(t);
      await askForPhone();
      assert.match(await turn(phone, sent[0].id), /older message/i);
      assert.equal(posts.length, 0);
      await cleared();
    });

    test('a missing live question blocks submission even when it remains in local history', async (t) => {
      const { askForPhone, turn, posts } = await waitlist(t);
      await askForPhone();
      assert.equal(messages.pop()?.id, sent.at(-1)?.id);
      assert.match(await turn(phone), /didn.t submit/i);
      assert.equal(posts.length, 0);
      await cleared();
    });

    for (const change of ['deleted', 'edited']) {
      test('queued submission is blocked when a contact message is ' + change, async (t) => {
        const { askForPhone, posts, transport } = await waitlist(t);
        await askForPhone();
        await drainWith(transport, event(send('last-answer', phone)));
        assert.equal(posts.length, 0);
        const index = messages.findIndex((m) => m.text === email);
        assert(index >= 0);
        if (change === 'deleted') messages.splice(index, 1);
        else messages[index].text = corrected;
        await db().query("UPDATE deliveries SET due_at=now() WHERE status='pending'");
        assert(await deliverNext(api, ai, transport));
        await drainWith(transport);
        // Reconciliation may defer a send until the edit event is consumed.
        await deliverNext(api, ai, transport);
        assert.equal(posts.length, 0);
        assert.equal(sent.length, 2);
        await cleared();
      });
    }

    test('an ambiguous receipt cannot be reported as success or retried automatically', async (t) => {
      const { askForPhone, turn, page, posts, replayLastAnswer } = await waitlist(t);
      await askForPhone();
      page.ambiguous = true;
      const result = await turn(phone);
      assert.match(result, /check with Sample Cafe/i);
      assert.doesNotMatch(result, /on the waitlist/i);
      await replayLastAnswer();
      assert.equal(posts.length, 1);
    });

    test('a quick thanks after the last field does not cancel or duplicate the request', async (t) => {
      const { askForPhone, posts, transport } = await waitlist(t);
      await askForPhone();
      await drainWith(transport, event(send('last-answer', phone)), event(send('courtesy', 'thank you!')));
      assert.equal(posts.length, 0);
      assert.match((await reply('reply', transport)).text, /on the waitlist at Sample Cafe/i);
      assert.equal(posts.length, 1);
      assert.equal(await deliverNext(api, ai, transport), false);
      await cleared();
    });

    test('a missed stop between the last answer and delivery blocks the submission', async (t) => {
      const { askForPhone, posts, transport } = await waitlist(t);
      await askForPhone();
      await drainWith(transport, event(send('last-answer', phone)));
      assert.equal(posts.length, 0);
      send('late-stop', 'stop');
      await db().query("UPDATE deliveries SET due_at=now() WHERE status='pending'");
      assert(await deliverNext(api, ai, transport));
      await drainWith(transport);
      assert((await thread()).stopped);
      assert.equal(await deliverNext(api, ai, transport), false);
      assert.equal(posts.length, 0);
      await cleared();
    });

    test('a changed form after the last question cannot receive the details', async (t) => {
      const { askForPhone, turn, page, posts } = await waitlist(t);
      await askForPhone();
      page.html = form.replace('name="phone" required', 'name="phone"');
      const result = await turn(phone);
      assert.equal(posts.length, 0);
      assert.match(result, /nothing was sent/i);
      await cleared();
    });
  });

  for (const [message, response] of [
    ['hiii!', 'Hey! What’s up?'],
    ['Hugo, yo 👋', 'Hey! What’s up?'],
    ['what’s up?', 'Not much. What’s up with you?'],
  ]) {
    test('a fresh DM and a thank you skip both models and deliver once: ' + message, async () => {
      const first = event(send('opening', message));
      await drain(first, first);
      assert.equal((await reply()).text, response);
      // A real question still gets the conversation, including the local greeting.
      await drain(event(send('question', 'hey, what can we play?')));
      assert.equal((await reply()).text, 'Try charades');
      await drain(event(send('thanks', 'tysm!')));
      assert.equal((await reply()).text, 'Anytime!');
      assert.equal(seen.length, 1);
      assert.deepEqual(
        seen[0].history.map((m) => m.id),
        ['opening', 'sent-0', 'question'],
      );
      assert.equal(await deliverNext(api), false);
    });
  }

  test('short DMs in context and quoted replies keep the conversation path', async () => {
    decision = { kind: 'answer', text: 'Which word should I translate?' };
    await drain(event(send('start', 'translate a word for me')));
    await reply();
    for (const text of ['hi', 'thanks', 'what’s up?', 'thanks, what about for two?']) {
      await drain(event(send(text, text)));
      assert.equal((await reply()).text, decision.text);
    }
    decision = { kind: 'answer', text: 'Try hola.' };
    await drain(event(send('translate', 'translate hello into Spanish')));
    const prompt = await reply();
    decision = { kind: 'answer', text: 'Gracias.' };
    await drain(event(send('quoted', 'thanks', { replyTo: prompt.id })));
    assert.equal((await reply()).text, decision.text);
    assert.equal(seen.length, 7);
  });

  test('first human DM requires a live private match. It works without any groups, mention or prior sync', async () => {
    send('old', 'private history', { at: new Date(Date.now() - 900000).toISOString() });
    const first = send('first', 'what game works for three?');
    await ingest(event(first));
    assert(!(await thread()));
    const probe = (await db().query('SELECT * FROM bot_direct_probes')).rows[0];
    assert(!JSON.stringify(probe).includes(first.text));
    assert.equal((await db().query('SELECT 1 FROM events')).rowCount, 0);
    await drain();
    assert.equal(seen.length, 1);
    assert(seen[0].direct && seen[0].addressed);
    assert.deepEqual(
      seen[0].history.map((m) => m.id),
      [first.id],
    );
    const out = await reply();
    assert.equal(out.chat, dm);
    assert.equal(out.quoted, first.id);
    assert.equal(out.text, 'Try charades');
    await drain(event(first), event(send(out.id, out.text, { self: true, senderId: self })));
    assert.equal(seen.length, 1);
    assert.equal(await syncNext(api), false);
    assert.equal((await thread()).name, 'Direct message');
    const view = await status('private');
    assert(view.directMessages);
    assert.deepEqual(view.profile?.chats, []);
    assert.deepEqual(view.profile?.plans, []);
    assert.equal(await deliverNext(api), false);
  });

  test('group webhooks, stale messages, bot echoes and unverified direct messages do not enable DMs', async () => {
    const hidden = send('private', 'unapproved group', { chatId: 'group-new' });
    const bad = send('miss', 'original');
    const stale = send('stale', 'old', { at: new Date(Date.now() - 900000).toISOString() });
    const me = send('self', 'echo', { self: true, senderId: self, chatId: 'own' });
    await drain(event(hidden), event(stale), event(me), event({ ...bad, text: 'changed' }));
    assert(!reads.includes('group-new'));
    assert.deepEqual(seen, []);
    assert.equal((await db().query('SELECT 1 FROM threads')).rowCount, 0);
    assert.equal(await deliverNext(api), false);
  });

  test('a first DM burst shares one lookup and history read, then rechecks history before delivery', async () => {
    const lookup = mock.fn(async (_account: string, id: string) => chat(id === 'alias' ? dm : id));
    api.chat = lookup;
    const first = send('one', 'what can we play?');
    const second = send('two', 'for three people');
    const third = send('three', 'how about outdoors?');
    await drain(event(third, 'alias'), event(first, 'alias'), event(second, 'alias'));
    assert.equal(lookup.mock.callCount(), 1);
    assert.deepEqual(reads, [dm]);
    assert.equal((await db().query('SELECT 1 FROM bot_direct_probes')).rowCount, 0);
    assert.deepEqual(
      seen.map((input) => input.history.at(-1)?.id),
      ['one', 'two', 'three'],
    );
    assert.equal((await thread()).started_at.toISOString(), first.at);
    // A missed stop arriving after discovery must still block every queued reply.
    send('late-stop', 'stop');
    await db().query("UPDATE deliveries SET due_at=now() WHERE status='pending'");
    assert(await deliverNext(api));
    assert.deepEqual(reads, [dm, dm]);
    assert.equal(lookup.mock.callCount(), 2);
    await drain();
    assert((await thread()).stopped);
    assert.equal(await deliverNext(api), false);
    assert.deepEqual(sent, []);
  });

  test('a stop in the opening burst cancels replies and prevents later turns in the same batch', async () => {
    const first = send('one', 'suggest a game');
    const stop = send('two', 'stop');
    const afterStop = send('three', 'are you there?');
    await drain(event(first), event(afterStop), event(stop));
    assert.deepEqual(reads, [dm]);
    assert.equal((await db().query('SELECT 1 FROM bot_direct_probes')).rowCount, 0);
    const t = await thread();
    assert(t.stopped && t.muted && !t.history);
    assert.deepEqual(
      seen.map((input) => input.history.at(-1)?.id),
      [first.id],
    );
    assert.equal(await deliverNext(api), false);
    assert.equal((await db().query("SELECT 1 FROM deliveries WHERE status='pending'")).rowCount, 0);
  });

  test('only proven, due messages from the same peer and webhook route join the first DM batch', async () => {
    api.chat = async () => chat(dm);
    const first = send('first', 'we have three people');
    const valid = send('valid', 'what can we play?');
    const changed = send('changed', 'original');
    const shifted = send('shifted', 'different timestamp');
    const wrongPeer = send('peer', 'other person', { senderId: 'another-peer' });
    const own = send('profile', 'echo', { profileId: self });
    const otherRoute = send('route', 'other alias');
    const deferred = send('deferred', 'still waiting');
    const future = send('future', 'clock skew', { at: new Date(Date.now() + 60000).toISOString() });
    const ambiguous = send('ambiguous', 'duplicated provider entry');
    messages.push({ ...ambiguous });
    send('no-webhook', 'never requested');
    for (const message of [
      first,
      valid,
      { ...changed, text: 'edited' },
      {
        ...shifted,
        at: new Date(Date.parse(shifted.at) + 1).toISOString(),
      },
      wrongPeer,
      own,
      deferred,
      future,
      ambiguous,
    ])
      await ingest(event(message, 'alias'));
    await ingest(event(otherRoute, 'other-alias'));
    await db().query(
      "UPDATE bot_direct_probes SET run_at=now()+interval '1 minute' WHERE message_id='deferred'",
    );
    assert(await processNext(api, ai));
    const remaining = await db().query('SELECT message_id FROM bot_direct_probes ORDER BY message_id');
    assert.deepEqual(
      remaining.rows.map((row) => row.message_id),
      ['ambiguous', 'changed', 'deferred', 'future', 'peer', 'profile', 'route', 'shifted'],
    );
    assert.deepEqual(reads, [dm]);
    assert.equal((await db().query('SELECT 1 FROM events WHERE body IS NOT NULL')).rowCount, 2);
    assert(await processNext(api, ai));
    assert(await processNext(api, ai));
    assert.deepEqual(
      seen.map((input) => input.history.at(-1)?.id),
      ['first', 'valid'],
    );
  });

  test('a verified webhook alias routes a follow-up and opt-out to the original direct thread only', async () => {
    const first = send('first', 'suggest a game');
    api.chat = async (_, id) => chat(id === 'alias' ? dm : id);
    await drain(event(first, 'alias'));
    assert.equal((await reply()).chat, dm);
    const follow = send('next', 'another idea?');
    await drain(event(follow, 'alias'));
    assert.deepEqual(
      seen[1].history.map((m) => m.id),
      [first.id, 'sent-0', follow.id],
    );
    await drain(event(send('stop', 'stop'), 'alias'));
    const current = await thread();
    assert(current.stopped && current.muted && !current.history);
    await drain(event(send('again', 'hello'), 'alias'));
    assert.equal(seen.length, 2);
    assert.equal(await deliverNext(api), false);
    assert(!(await thread('alias')));
  });

  test('when a webhook ID is unavailable only unique matching inbox metadata can locate a DM', async () => {
    const m = send('first', 'suggest a game');
    api.chat = async (_, id) => {
      if (id === 'alias') throw new ProviderError(404);
      return chat(id);
    };
    api.chats = async () => ({ items: [chat('other'), { ...chat(dm), lastMessageId: m.id }] });
    await drain(event(m, 'alias'));
    assert.equal((await reply()).chat, dm);
    assert(reads.every((id) => id === dm));
  });

  test('private histories and sender identity remain isolated throughout DM use', async () => {
    await drain(event(send('a', 'one')));
    await reply();
    await drain(event(send('b', 'two', { chatId: 'second', senderId: 'other' })));
    assert.equal((await reply()).chat, 'second');
    await drain(event(send('bad', 'different person', { senderId: 'other' })));
    assert.equal(seen.length, 2);
    assert.deepEqual(
      seen[1].history.map((m) => m.text),
      ['two'],
    );
    assert.notEqual(seen[0].history[0].senderId, seen[1].history[0].senderId);
    assert.equal(await deliverNext(api), false);
  });

  describe('personal chat reminders in a DM', () => {
    async function schedule() {
      // The webhook arrived late. Count from the message, not processing time.
      await db().query(
        "UPDATE organizer SET enabled_at=now()-interval '1 minute',bot_direct_since=now()-interval '1 minute'",
      );
      const source = send('stretch', 'remind me in 10 minutes to stretch', {
        at: new Date(Date.now() - 12000).toISOString(),
      });
      await drain(event(source));
      assert(await deliverNext(api), 'the acknowledgement should be due immediately');
      assert.equal(sent.length, 1);
      const [ack] = sent;
      assert.equal(ack.chat, dm);
      assert.doesNotMatch(ack.text, /❤️|google meet|google calendar/i);
      const { rows } = await db().query(
        "SELECT chat_id,plan_id,revision,kind,due_at,reply_body FROM deliveries WHERE status='pending'",
      );
      assert.equal(rows.length, 1);
      const [scheduled] = rows;
      assert.equal(scheduled.chat_id, dm);
      assert.equal(scheduled.plan_id, source.id);
      assert.equal(scheduled.revision, 1);
      assert.equal(scheduled.kind, 'chat_reminder');
      assert.equal(+scheduled.due_at, Date.parse(source.at) + 600000);
      assert(Buffer.isBuffer(scheduled.reply_body) && !scheduled.reply_body.includes('stretch'));
      assert.deepEqual((await thread()).plans, []);
      assert.equal(seen.length, 0);
      assert.equal(await deliverNext(api), false);
      return source;
    }

    test('one due message survives expired chat history and duplicate events without any heart', async () => {
      const source = await schedule();
      await drain({ ...event(source), eventId: 'second-notification' });
      assert.equal(await deliverNext(api), false);
      await db().query('UPDATE threads SET history=NULL,history_until=NULL');
      messages.length = 0;
      const reminder = await reply('chat_reminder');
      assert.equal(reminder.chat, dm);
      assert.match(reminder.text, /stretch/i);
      await drain({ ...event(source), eventId: 'late-notification' });
      assert.equal(await deliverNext(api), false);
      assert.equal(sent.length, 2);
      assert.equal(seen.length, 0);
      const result = await db().query("SELECT status,reply_body FROM deliveries WHERE kind='chat_reminder'");
      assert.deepEqual(result.rows, [{ status: 'sent', reply_body: null }]);
    });

    for (const action of ['cancel reminder', 'update', 'delete'] as const) {
      test(action + ' withdraws the pending message and clears its content', async () => {
        const source = await schedule();
        if (action === 'cancel reminder') {
          await drain(event(send('cancel', action)));
          assert.match((await reply()).text, /cancel|removed|won’t|won't|cleared|off/i);
        } else {
          await drain({
            accountId,
            eventId: 'changed-source',
            kind: action,
            message: { ...source, text: action === 'delete' ? '' : 'never mind' },
          });
        }
        const result = await db().query(
          "UPDATE deliveries SET due_at=now() WHERE kind='chat_reminder' RETURNING status,reply_body",
        );
        assert.deepEqual(result.rows, [{ status: 'cancelled', reply_body: null }]);
        assert.equal(await deliverNext(api), false);
        assert.equal(seen.length, 0);
      });
    }

    test('a pending reminder cannot follow a changed DM peer', async () => {
      await schedule();
      await db().query('UPDATE threads SET direct_peer=$1 WHERE id=$2', [
        mac('participant', JSON.stringify([dm, 'other'])),
        dm,
      ]);
      await db().query("UPDATE deliveries SET due_at=now() WHERE kind='chat_reminder'");
      await deliverNext(api);
      assert.equal(sent.length, 1);
      assert.equal((await db().query("SELECT 1 FROM deliveries WHERE status='pending'")).rowCount, 0);
    });

    test('an exhausted actor budget still allows cancellation and stop without calling a model', async () => {
      await schedule();
      await drain(event(send('second', 'remind me in 30 minutes to exercise')));
      const ack = await reply();
      await db().query(
        `INSERT INTO bot_request_budget(actor_key,chat_key)
        SELECT $1,'another-chat' FROM generate_series(1,10)`,
        [mac('reservation-actor', peer)],
      );
      await drain(event(send('ask', 'remind me in 40 minutes to relax')));
      await drain(event(send('ambiguous', 'cancel reminder')));
      assert.equal(await deliverNext(api), false);
      // Simulate an unrelated open form. A reminder command must never be
      // consumed as a contact field or need access to its private payload.
      await db().query(
        `INSERT INTO bot_actions(id, chat_id, requester, sources, payload, state)
         SELECT gen_random_uuid(),id,'form:'||direct_peer,ARRAY['form'],'','draft' FROM threads WHERE id=$1`,
        [dm],
      );
      await drain(event(send('mine', 'remove my reminder', { replyTo: ack.id })));
      assert.match((await reply()).text, /cancelled/i);
      const kept = await db().query(
        "SELECT plan_id FROM deliveries WHERE status='pending' AND kind='chat_reminder'",
      );
      assert.deepEqual(kept.rows, [{ plan_id: 'stretch' }]);
      assert.equal((await db().query('SELECT 1 FROM bot_actions')).rowCount, 1);
      await drain(event(send('abandon', 'cancel my draft')));
      assert.match((await reply()).text, /cleared your details/i);
      assert.equal((await db().query('SELECT 1 FROM bot_actions')).rowCount, 0);
      await drain(event(send('stop', 'Hugo unsubscribe')));
      assert.equal((await thread()).stopped, true);
      assert.equal((await db().query("SELECT 1 FROM deliveries WHERE status='pending'")).rowCount, 0);
      assert.equal(seen.length, 0);
    });
  });

  describe('private reminder calendar links', () => {
    const host = 'https://bot.example';
    const file = (key: string, origin = host) =>
      calendarFile(
        new Request(host + '/reminder', {
          method: 'POST',
          headers: { origin },
          body: new URLSearchParams({ key }),
        }),
      );
    function keyOf(text: string) {
      const url = new URL(text.split('\n').at(-1)!);
      assert.equal(url.origin + url.pathname + url.search, host + '/reminder');
      assert.match(url.hash, /^#[\w-]+$/);
      return url.hash.slice(1);
    }
    async function ask(id: string, text: string, replyTo?: string) {
      await drain(event(send(id, text, { replyTo })));
      const result = await reply();
      assert.equal(seen.length, 0);
      return result;
    }

    test('Meta reminders at or after 24h offer an opt-in alert without promising a DM', async () => {
      const id = metaChatId('123', '456');
      const senderId = mac('participant', JSON.stringify([id, peer]));
      await db().query("UPDATE organizer SET meta_dm_key='active'");
      await db().query(
        `INSERT INTO threads(id,name,is_group,selected,bot_approved,direct_peer,started_at,synced,meta_recipient)
         VALUES ($1,'private',false,true,true,$2,now()-interval '1 minute',true,$3)`,
        [id, senderId, seal(id, '456')],
      );
      const t = await thread(id);
      const start = Date.now() + 10;
      async function request(key: string, text: string, offset = 0) {
        const at = new Date(start + offset).toISOString();
        const message = { id: key, senderId, at, text };
        const parsed = reminderRequest([message], 'igbot', 'UTC', false, true, undefined);
        assert(parsed);
        const now = new Date(start + offset + 1_000).toISOString();
        return (await transaction((c) => scheduleChatReminder(c, t, message, parsed, 'UTC', now))).text;
      }
      async function saved() {
        const result = await db().query(
          "SELECT reply_body FROM deliveries WHERE chat_id=$1 AND kind='chat_reminder' AND status='pending'",
          [id],
        );
        assert.equal(result.rowCount, 1);
        return open<ChatReminder>(id, result.rows[0].reply_body);
      }
      const task = 'remind me in 24 hours to stretch';
      const offer = await request('source', task);
      assert.match(offer, /outside Instagram’s 24h window.*add to calendar/);
      assert.doesNotMatch(offer, /I’ll remind|https:/);
      assert.equal((await saved()).calendar, undefined);
      assert.equal((await saved()).calendarOnly, true);
      assert.equal(await request('repeat', task), offer);
      const key = keyOf(await request('m'.repeat(512), 'add to calendar', 1));
      assert.equal((await saved()).calendarOnly, true);
      assert.match(await (await file(key)).text(), /SUMMARY:stretch/);
      // Only explicitly requesting the same reminder inside the window enables a DM.
      const again = await request('inside', 'remind me in 23 hours to stretch', 3_600_000);
      assert.match(again, /Got it.*I’ll remind you to stretch/);
      assert.equal((await saved()).calendarOnly, undefined);
      await request('stop', 'cancel reminder', 3_600_001);
      assert.equal((await file(key)).status, 404);

      const laterId = 'a'.repeat(512);
      const later = await request(laterId, 'remind me in 48 hours to study and add it to my calendar');
      assert.match(later, /outside Instagram’s 24h window.*Save this/);
      assert.doesNotMatch(later, /I’ll remind/);
      assert(Buffer.byteLength(later) <= 1_000);
      assert.equal((await saved()).calendarOnly, true);
      assert.match(await (await file(keyOf(later))).text(), /SUMMARY:study/);
      const rotated = keyOf(await request('a'.repeat(511) + 'b', 'add to calendar', 5));
      assert.equal((await file(keyOf(later))).status, 404);
      assert.equal((await file(rotated)).status, 200);
      await db().query('INSERT INTO message_marks(chat_id,message_id,digest) VALUES ($1,$2,NULL)', [
        id,
        laterId,
      ]);
      assert.equal((await file(rotated)).status, 404);
    });

    test('only an explicit DM request offers a private alarm with the original task and instant', async () => {
      const ack = await ask('source', 'hugo remind me tmr at 8am to stretch, add to calendar');
      assert.match(ack.text, /I’ll remind you to stretch\.\nAdd to Calendar/);
      const key = keyOf(ack.text);
      const page = calendarPage();
      assert.equal(page.status, 200);
      assert.match(page.headers.get('cache-control')!, /no-store/);
      const html = await page.text();
      assert(!html.includes(key) && !html.includes('stretch'));
      assert.match(html, /button disabled>Add to Calendar/);
      assert(!JSON.stringify(history(await thread())).includes(key));
      await drain(event(send('paste', 'open ' + host + '/reminder#' + key)));
      assert.equal(seen.length, 0);
      assert.equal(await deliverNext(api), false);
      assert(!JSON.stringify(history(await thread())).includes(key));
      const result = await file(key);
      assert.equal(result.status, 200);
      assert.match(result.headers.get('content-type')!, /^text\/calendar/);
      assert.match(result.headers.get('cache-control')!, /no-store/);
      const ics = await result.text();
      const day = Temporal.Instant.from(messages[0].at)
        .toZonedDateTimeISO('UTC')
        .toPlainDate()
        .add({ days: 1 });
      assert(ics.includes('DTSTART:' + day.toString().replaceAll('-', '') + 'T080000Z\r\n'));
      assert.match(ics, /SUMMARY:stretch\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:PT0S/);
      assert(!ics.includes(dm) && !ics.includes(key));
      assert.equal((await file(key, 'https://elsewhere.example')).status, 404);
      assert.equal((await file((key[0] === 'a' ? 'b' : 'a') + key.slice(1))).status, 404);
      assert.equal((await file('a'.repeat(701))).status, 404);
      const cancel = await ask('cancel', 'cancel this reminder', ack.id);
      assert.match(cancel.text, /cancelled.*delete that copy/i);
      assert.equal((await file(key)).status, 404);
    });

    test('resolves a swipe, rotates only that link, and leaves both chat reminders intact', async () => {
      const first = await ask('first', 'remind me tmr at 8am to stretch');
      assert.doesNotMatch(first.text, /calendar|https:/i);
      await ask('second', 'remind me tmr at 9am to study');
      assert.match((await ask('choose', 'add to calendar')).text, /Which one/);
      const key = keyOf((await ask('calendar', 'add to my calendar', first.id)).text);
      assert.match(await (await file(key)).text(), /SUMMARY:stretch/);
      const replacement = await ask('again', 'remind me tmr at 8am to stretch with a calendar link');
      assert.match(replacement.text, /Already set/);
      const fresh = keyOf(replacement.text);
      assert.equal((await file(key)).status, 404);
      assert.equal((await file(fresh)).status, 200);
      assert.equal(
        (await db().query("SELECT 1 FROM deliveries WHERE kind='chat_reminder' AND status='pending'"))
          .rowCount,
        2,
      );
      await ask('cancel', 'cancel my reminder please', replacement.id);
      assert.equal((await file(fresh)).status, 404);
      assert.match(await (await file(keyOf((await ask('link', '/calendar')).text))).text(), /SUMMARY:study/);
    });

    test('a time clarification preserves opt-in and an edit to the request withdraws access', async () => {
      const prompt = await ask('task', 'remind me to stretch, add to calendar');
      assert.match(prompt.text, /what time/i);
      const key = keyOf((await ask('time', 'tomorrow at 8am', prompt.id)).text);
      assert.equal((await file(key)).status, 200);
      await drain({
        kind: 'update',
        eventId: 'changed-task',
        accountId,
        message: { ...messages[0], text: 'never mind' },
      });
      assert.equal((await file(key)).status, 404);
    });

    test('speaker perspective carries through a time clarification, calendar and later reminder', async () => {
      const prompt = await ask('task', 'remind me to bring my notes, add to calendar');
      assert.match(prompt.text, /what time/i);
      const ack = await ask('time', 'tomorrow at 8am', prompt.id);
      assert.match(ack.text, /I’ll remind you to bring your notes\./);
      assert.match(await (await file(keyOf(ack.text))).text(), /SUMMARY:bring your notes/);
      assert.equal((await reply('chat_reminder')).text, 'Quick reminder 👋\nBring your notes');
    });

    test('a direct link expires within a day, follows neither peer changes nor stops', async (t) => {
      const ack = await ask('source', 'remind me in 48 hours to study and add it to my calendar');
      const key = keyOf(ack.text);
      assert.equal((await file(key)).status, 200);
      const now = Date.now();
      const clock = t.mock.method(Date, 'now', () => now + 86_401_000);
      assert.equal((await file(key)).status, 404);
      clock.mock.restore();
      const original = (await thread()).direct_peer;
      await db().query("UPDATE threads SET direct_peer='other'");
      assert.equal((await file(key)).status, 404);
      await db().query('UPDATE threads SET direct_peer=$1', [original]);
      assert.equal((await file(key)).status, 200);
      await ingest(event(send('stop', 'Hugo stop')));
      assert.equal((await file(key)).status, 404);
      await drain();
      assert.equal((await thread()).stopped, true);
      assert.equal((await file(key)).status, 404);
    });
  });

  test('DM reminders take one human reaction, verify it on delivery and allow /cancel', async () => {
    const localStart = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10) + 'T19:00';
    decision = { kind: 'plan', proposer: 0, title: 'Dinner', location: null, localStart, leadMinutes: null };
    await drain(event(send('request', 'remind me about dinner ' + localStart)));
    const prompt = await reply('confirm');
    assert.match(prompt.text, /❤️/);
    assert.doesNotMatch(prompt.text, /friend|you two/i);
    const reaction: ProviderEvent = {
      eventId: 'heart',
      accountId,
      kind: 'reaction',
      removed: false,
      message: {
        ...send('react', '❤️', { replyTo: prompt.id }),
        at: new Date(Date.now() + 50).toISOString(),
      },
    };
    messages.pop(); // Provider message lists do not contain reaction events.
    await drain({
      ...reaction,
      eventId: 'self-heart',
      message: { ...reaction.message, self: true, senderId: self },
    });
    assert.equal((await thread()).plans[0].status, 'confirming');
    await drain(reaction);
    const [plan] = (await thread()).plans;
    assert.equal(plan.status, 'confirmed');
    assert.equal(plan.group, false);
    assert.equal(plan.participants.length, 1);
    assert(plan.reminderAt && plan.secondReminderAt);
    assert.deepEqual((await status('private')).profile?.plans, []);
    assert.equal((await reply('locked')).chat, dm);
    api.reactions = async () => [{ senderId: peer, self: false, value: '❤' }];
    assert.equal((await reply('remind')).chat, dm);
    await drain(event(send('cancel', '/cancel')));
    assert.equal((await thread()).plans[0].status, 'cancelled');
    await reply('followup');
    assert.equal((await db().query("SELECT 1 FROM deliveries WHERE status='pending'")).rowCount, 0);
  });

  test('direct booking requests can return a link even with a merchant configured, never a private checkout or approval', async () => {
    await drain(event(send('greet', 'hello')));
    await reply();
    const t = await thread();
    const request = {
      id: 'request',
      text: 'book a table',
      senderId: t.direct_peer!,
      at: new Date().toISOString(),
    };
    const answer = await transaction((c) =>
      requestAction(c, t, request, request.text, undefined, request.at, async () => ({
        kind: 'restaurant',
        subject: 'Example Grill',
        area: 'Vancouver',
        from: null,
        to: null,
        date: '2099-05-03',
        end: null,
        time: '19:00',
        count: 3,
        roundTrip: false,
        preferences: null,
      })),
    );
    assert.match(answer!, /https:\/\/www.opentable.ca/);
    assert.deepEqual(await actionCards(), []);
    assert.equal((await db().query('SELECT 1 FROM bot_actions')).rowCount, 0);
  });

  test('voice transcripts in DMs use the conversational path, handle opt-out and never transcribe twice', async () => {
    const a = send('voice', voiceMarker('note-1'), {
      voice: { id: 'note-1', transcript: 'what can we play?' },
    });
    const transcribe = mock.fn(async () => {
      return 'stop';
    });
    api.voiceText = transcribe;
    await drain(event(a), event(a));
    assert.equal(transcribe.mock.callCount(), 0);
    assert.equal(seen[0].history[0].text, 'what can we play?');
    assert.equal((await reply()).chat, dm);
    const stop = send('voice-stop', voiceMarker('note-2'), { voice: { id: 'note-2' } });
    await drain(event(stop));
    assert.equal(transcribe.mock.callCount(), 1);
    assert((await thread()).stopped);
    assert.equal(seen.length, 1);
  });

  test('turning private mode off clears pending sends and prevents new direct replies', async () => {
    await drain(event(send('first', 'what’s a quick game?')));
    process.env.IGBOT_DIRECT_MESSAGES = '0';
    await transaction(configureDirectMessages);
    assert(!(await thread()));
    assert.equal(await deliverNext(api), false);
    await drain(event(send('second', 'hello')));
    assert.equal(seen.length, 1);
    assert.equal((await status('private')).directMessages, false);
  });
});
