// Exercise both transports through the shared PostgreSQL queue. All outbound
// calls, including group history checks, are intercepted at the HTTP boundary.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { providerRoutes, type RemoteMessage } from '../src/provider';
import type { BotAI } from '../src/server/bot-ai';
import { drainCloud } from '../src/server/cloud';
import { mac } from '../src/server/config';
import { controlDb, db, owner } from '../src/server/db';
import { ingest } from '../src/server/inbox';
import { Instagram } from '../src/server/instagram';
import { metaBinding, metaChatId } from '../src/server/meta-config';
import { ingestSignedMeta } from '../src/server/meta-ingress';
import { processNext } from '../src/server/process';
import {
  claimWorkers,
  releaseWorker,
  startWorkerHeartbeat,
  workerStartDelay,
} from '../src/server/worker-leases';

// HUGO_PRESSURE_REALTIME=1 replays the provider latencies from the large
// delivery benchmark with twelve lanes sharing one instance's real pools.
const delayed = process.env.HUGO_PRESSURE_REALTIME === '1';
const workers = delayed ? 12 : 4;
const modelMs = delayed ? 2116 : 15;
const sendMs = delayed ? 1414 : 20;
const schema = 'mixed_' + randomBytes(10).toString('hex');
const account = 'fixture';
const ig = '17841400000000001';
const api = new Instagram('test-key');
const groups = Array.from({ length: 12 }, (_, i) => 'group-' + i);
const peers = Array.from({ length: 12 }, (_, i) => String(7000 + i));
const chats = [...groups, ...peers];
const thread = (chat: string) => (groups.includes(chat) ? chat : metaChatId(ig, chat));
const actor = (chat: string) => (groups.includes(chat) ? 'member-' + chat : chat);
const sent: { chat: string; text: string; receipt: string; completed: number }[] = [];
const messages: RemoteMessage[] = [];
const decisions: string[][] = [];
let created = false;
let inFlight = 0,
  peak = 0;
const unexpected: string[] = [];
const model: BotAI = {
  async decide({ history }) {
    const ids = history.map((m) => m.id);
    decisions.push(ids);
    await wait(modelMs);
    return { kind: 'answer', text: 'Answer for ' + ids.at(-1) };
  },
  async restaurants() {
    throw Error('Unexpected search');
  },
};

async function receipt(chat: string, text: string) {
  const id = 'receipt-' + sent.length;
  const record = { chat, text, receipt: id, completed: 0 };
  sent.push(record);
  peak = Math.max(peak, ++inFlight);
  await wait(sendMs);
  record.completed = performance.now();
  inFlight--;
  return Response.json({ message_id: id, recipient_id: chat });
}

async function transport(input: string | URL, init: RequestInit = {}) {
  const url = new URL(input);
  const request = init.method + ' ' + url.pathname;
  if (url.origin === 'https://graph.facebook.com' && request === 'POST /v27.0/' + ig + '/messages') {
    const body = JSON.parse(String(init.body));
    if (peers.includes(body.recipient.id)) return receipt(body.recipient.id, body.message.text);
  }
  if (url.origin === 'https://api.unipile.com') {
    if (request === 'GET /v2/accounts/' + account)
      return Response.json({ id: account, provider: 'instagram', user_id: 'self', status: 'running' });
    const match = /^\/v2\/fixture\/chats\/(group-\d+)(.*)$/.exec(url.pathname);
    if (match && groups.includes(match[1])) {
      const [, id, path] = match;
      if (path === '') return Response.json({ id, name: id, type: 'group', is_readonly: false });
      if (path === '/composing') return Response.json({ object: 'ComposingSet' });
      if (path === '/messages')
        return Response.json({
          data: messages
            .filter((m) => m.chatId === id)
            .map((m) => ({
              id: m.id,
              chat_id: id,
              text: m.text,
              sender_id: m.senderId,
              timestamp: m.at,
              is_sender: false,
            })),
        });
      if (path === '/messages/send') return receipt(id, JSON.parse(String(init.body)).text);
    }
  }
  unexpected.push(request);
  throw Error('Unexpected request');
}

before(async () => {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  const socket = url?.searchParams.get('host');
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]', ''].includes(url.hostname) ||
    !/^\/[\w-]+_test$/.test(url.pathname) ||
    (socket && !socket.startsWith('/')) ||
    [...url.searchParams.keys()].some((key) => key !== 'host') ||
    url.searchParams.getAll('host').length > 1 ||
    url.pathname === URL.parse(process.env.DATABASE_URL ?? '')?.pathname
  )
    throw Error('A dedicated local TEST_DATABASE_URL ending in _test is required');
  url.searchParams.set('options', '-c search_path=' + schema);
  process.env = {
    NODE_ENV: 'test',
    DATABASE_URL: url.href,
    APPROVED_SCOPE: 'bot',
    APP_SECRET: randomBytes(32).toString('hex'),
    APP_ORIGIN: 'https://example.invalid',
    PILOT_INVITE: randomBytes(32).toString('hex'),
    HUGO_MAX_WORKERS: String(workers),
    HUGO_INSTANCE_WORKERS: String(workers),
    IGBOT_DIRECT_MESSAGES: '1',
    BOT_HANDLE: 'hugothedog.co',
    META_IG_ACCOUNT_ID: ig,
    META_IG_APP_ID: '120001',
    META_IG_ACCESS_TOKEN: randomBytes(32).toString('hex'),
    META_APP_SECRET: randomBytes(32).toString('hex'),
    META_VERIFY_TOKEN: randomBytes(32).toString('hex'),
    META_LOGIN: 'unified',
    META_GRAPH_VERSION: 'v27.0',
    META_DM_MODE: 'active',
    META_TYPING_ENABLED: '0',
  };
  for (const pool of [db(), controlDb()])
    assert.deepEqual(
      (await pool.query("SELECT current_database() AS name,current_setting('search_path') AS path")).rows[0],
      { name: url.pathname.slice(1), path: schema },
    );
  await db().query('CREATE SCHEMA ' + schema);
  created = true;
  await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  await db().query(
    `UPDATE organizer SET account_id=$1,self_id='self',bot_handle='hugothedog.co',
    active=true,timezone='UTC',enabled_at=now()-interval '2 minutes',
    bot_direct_since=now()-interval '2 minutes',meta_dm_since=now()-interval '2 minutes'`,
    [account],
  );
  await db().query('UPDATE organizer SET meta_dm_key=$1,meta_checked_at=now(),meta_credential=$2', [
    metaBinding(await owner()),
    mac('meta-credential', process.env.META_IG_ACCESS_TOKEN!),
  ]);
});
after(async () => {
  if (!created) return;
  try {
    await db().query('DROP SCHEMA ' + schema + ' CASCADE');
  } finally {
    await Promise.all([db().end(), controlDb().end()]);
  }
});
beforeEach(async (t) => {
  assert('mock' in t);
  t.mock.method(globalThis, 'fetch', transport);
  delete process.env.META_TEXT_SEND_RPS;
  sent.length = messages.length = decisions.length = unexpected.length = peak = inFlight = 0;
  await db().query(
    'TRUNCATE threads,events,bot_history_limits,bot_provider_calls,bot_request_budget CASCADE',
  );
  await db().query(
    `INSERT INTO threads(id,name,is_group,selected,bot_approved,started_at,synced)
      SELECT id,id,true,true,true,now()-interval '2 minutes',true FROM unnest($1::text[]) AS id`,
    [groups],
  );
});

async function enqueue(chat: string, key: string, text: string, replay = false) {
  const id = key + '-' + chat;
  const eventId = 'event-' + id;
  const at = new Date().toISOString();
  if (groups.includes(chat)) {
    const message = { id, chatId: chat, senderId: actor(chat), at, self: false, text };
    messages.push(message);
    const event = { eventId, accountId: account, kind: 'new' as const, message };
    await ingest(event);
    if (replay) await ingest(event);
  } else {
    const events = [{ eventId, accountId: ig, kind: 'new' as const, senderId: chat, id, text, at }];
    assert(await ingestSignedMeta(events));
    if (replay) assert.equal(await ingestSignedMeta(events), false);
  }
}

async function runWorkers(count = workers) {
  const leases = await claimWorkers(workers);
  assert.equal(leases.length, Math.min(count, workers));
  const deadline = Date.now() + (delayed ? 60_000 : 15_000);
  const results = await Promise.allSettled(
    leases.map(async (lease) => {
      const heartbeat = startWorkerHeartbeat(lease);
      try {
        const delay = workerStartDelay(lease.slot);
        if (delay) await wait(delay);
        await drainCloud(api, deadline, undefined, undefined, heartbeat.keep, false, model);
      } finally {
        await heartbeat.stop();
        await releaseWorker(lease);
      }
    }),
  );
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  assert.deepEqual(unexpected, []);
  assert.equal(inFlight, 0);
  assert.equal(
    (await db().query('SELECT 1 FROM events WHERE body IS NOT NULL OR retries>0 OR ai_claim IS NOT NULL'))
      .rowCount,
    0,
  );
  assert.equal((await db().query('SELECT 1 FROM bot_worker_leases WHERE expires_at>now()')).rowCount, 0);
}

async function audit() {
  const result = await db().query(
    `SELECT chat_id,provider_id FROM deliveries WHERE status='sent' ORDER BY provider_id`,
  );
  const expected = sent.map(({ chat, receipt }) => ({ chat_id: thread(chat), provider_id: receipt }));
  assert.deepEqual(
    result.rows.sort((a, b) => a.provider_id.localeCompare(b.provider_id)),
    expected.sort((a, b) => a.provider_id.localeCompare(b.provider_id)),
  );
  assert.equal(
    (
      await db().query(
        "SELECT 1 FROM deliveries WHERE status NOT IN ('sent','cancelled') OR reply_body IS NOT NULL",
      )
    ).rowCount,
    0,
  );
}

test('mixed group and private bursts preserve every chat order with duplicate inputs and concurrent workers', async (t) => {
  const start = performance.now();
  await Promise.all(
    chats.map(async (chat) => {
      await enqueue(chat, 'first', 'hugo how do we play charades?', true);
      await enqueue(chat, 'second', 'hugo what about teams?', true);
    }),
  );
  await runWorkers();
  assert.equal(sent.length, 2 * chats.length);
  assert.equal(decisions.length, sent.length);
  assert(peak > 1);
  for (const chat of chats) {
    const first = 'first-' + chat,
      second = 'second-' + chat;
    assert.deepEqual(
      sent.filter((s) => s.chat === chat).map((s) => s.text),
      ['Answer for ' + first, 'Answer for ' + second],
    );
    assert(decisions.some((ids) => ids.length === 2 && ids[0] === first && ids[1] === second));
  }
  await audit();
  const times = sent.map((s) => Math.round(s.completed - start)).sort((a, b) => a - b);
  t.diagnostic(
    JSON.stringify({
      workers,
      modelMs,
      sendMs,
      p95Ms: times[Math.ceil(times.length * 0.95) - 1],
      chats: chats.length,
      replays: 2 * chats.length,
      receipts: sent.length,
      peakSends: peak,
      elapsedMs: Math.round(performance.now() - start),
    }),
  );
});

test('due reminders win across chats while queued cancellations and opt-outs win within their own chats', async (t) => {
  const scheduled = [...groups.slice(0, 8), ...peers.slice(0, 8)];
  const ordinary = chats.filter((chat) => !scheduled.includes(chat));
  await Promise.all(
    scheduled.map((chat) => enqueue(chat, 'task', 'hugo remind me in 10 mins to stretch', true)),
  );
  await runWorkers();
  assert.equal(sent.length, scheduled.length);
  assert(sent.every((s) => /I’ll remind you/.test(s.text)));
  await Promise.all(ordinary.map((chat) => enqueue(chat, 'other', 'hugo how do we play charades?')));
  assert((await Promise.all(ordinary.map(() => processNext(api, model)))).every(Boolean));
  const controls = [groups[0], groups[1], peers[0], peers[1]];
  for (const [i, chat] of controls.entries()) {
    await db().query("INSERT INTO bot_request_budget SELECT $1,'fixture',now() FROM generate_series(1,12)", [
      mac('reservation-actor', actor(chat)),
    ]);
    await enqueue(chat, 'withdraw', i % 2 ? 'stop' : 'hugo cancel reminder', true);
  }
  assert.equal(
    (
      await db().query(
        "UPDATE deliveries SET due_at=clock_timestamp() WHERE kind='chat_reminder' AND status='pending'",
      )
    ).rowCount,
    scheduled.length,
  );
  const start = performance.now();
  await runWorkers();
  const wave = sent.slice(scheduled.length);
  assert.equal(wave.length, scheduled.length - 4 + ordinary.length + 2);
  assert(wave.slice(0, 4).every((s) => /quick reminder/i.test(s.text)));
  assert.deepEqual(
    wave
      .filter((s) => /quick reminder/i.test(s.text))
      .map((s) => s.chat)
      .sort(),
    scheduled.filter((chat) => !controls.includes(chat)).sort(),
  );
  assert.deepEqual(
    wave
      .filter((s) => /cancelled/i.test(s.text))
      .map((s) => s.chat)
      .sort(),
    [groups[0], peers[0]].sort(),
  );
  assert.deepEqual(
    wave
      .filter((s) => /Answer for/.test(s.text))
      .map((s) => s.chat)
      .sort(),
    ordinary.sort(),
  );
  assert.equal(
    (await db().query("SELECT 1 FROM deliveries WHERE status='cancelled' AND kind='chat_reminder'")).rowCount,
    4,
  );
  assert.equal((await db().query('SELECT 1 FROM threads WHERE stopped')).rowCount, 2);
  await audit();
  t.diagnostic(
    JSON.stringify({
      scheduled: scheduled.length,
      cancelled: 4,
      receipts: wave.length,
      elapsedMs: Math.round(performance.now() - start),
    }),
  );
});

test('reserved delivery capacity protects group reminders and allows private DMs during Unipile holds', async (t) => {
  const tasks = [...groups.slice(0, 5), peers[0]];
  await Promise.all(tasks.map((chat) => enqueue(chat, 'task', 'hugo remind me in 10 minutes to stretch')));
  await runWorkers(tasks.length);
  assert.equal(sent.length, tasks.length);
  const other = groups[5];
  for (const chat of [other, peers[1]]) {
    await enqueue(chat, 'other', 'hugo how do we play charades?');
    assert(await processNext(api, model));
  }
  // Five acknowledgements have already used the group routes. Fill the rest
  // of each ordinary budget, leaving precisely five slots for reminders.
  const routes = [providerRoutes.account, providerRoutes.chat, providerRoutes.messages, providerRoutes.send];
  await db().query(
    `INSERT INTO bot_provider_calls(route,account_key,status,completed_at)
     SELECT route,$1,200,now() FROM unnest($2::text[]) AS route CROSS JOIN generate_series(1,40)`,
    [mac('provider-quota', account), routes],
  );
  process.env.META_TEXT_SEND_RPS = '2';
  await db().query(`UPDATE deliveries SET due_at=clock_timestamp() WHERE kind='chat_reminder';
    UPDATE bot_provider_calls SET started_at=clock_timestamp(),completed_at=clock_timestamp()`);
  const start = performance.now();
  await runWorkers(tasks.length + 2);
  const wave = sent.slice(tasks.length);
  assert.deepEqual(
    wave
      .filter((s) => /quick reminder/i.test(s.text))
      .map((s) => s.chat)
      .sort(),
    tasks.sort(),
  );
  assert.deepEqual(
    wave.filter((s) => /Answer for/.test(s.text)).map((s) => s.chat),
    [peers[1]],
  );
  const calls = await db().query(
    `SELECT count(*) FILTER(WHERE NOT held)::int AS used,
      count(*) FILTER(WHERE reminder AND status=200)::int AS reminders
     FROM bot_provider_calls WHERE route=ANY($1::text[]) GROUP BY route`,
    [routes],
  );
  assert.deepEqual(
    calls.rows,
    routes.map(() => ({ used: 50, reminders: 5 })),
  );
  assert.deepEqual(
    (await db().query("SELECT chat_id FROM deliveries WHERE status='pending' AND defer_until>now()")).rows,
    [{ chat_id: other }],
  );
  assert.equal(
    (
      await db().query(
        "SELECT 1 FROM bot_provider_calls WHERE route LIKE 'Meta %' AND reminder AND status=200",
      )
    ).rowCount,
    1,
  );
  // Move the fixture beyond the provider window, then verify the deferred
  // reply is rechecked against history and delivered once without new AI work.
  await db().query(`UPDATE bot_provider_calls SET started_at=now()-interval '2 minutes';
    UPDATE deliveries SET defer_until=now() WHERE status='pending'`);
  await runWorkers(1);
  assert.equal(sent.at(-1)?.chat, other);
  assert.equal(sent.length, 2 * tasks.length + 2);
  assert.equal(decisions.length, 2);
  await audit();
  t.diagnostic(
    JSON.stringify({
      reservedGroupReminders: 5,
      privateReminders: 1,
      resumedReplies: 1,
      elapsedMs: Math.round(performance.now() - start),
    }),
  );
});

for (const scenario of ['reply', 'reminder', 'cancel', 'stop', 'repeat rejection']) {
  test('group send rejected by Unipile before dispatch, then ' + scenario, async (t) => {
    const chat = groups[0];
    const scheduled = scenario !== 'reply';
    if (scheduled) {
      await enqueue(chat, 'task', 'hugo remind me in 10 minutes to stretch', true);
      await runWorkers(1);
      assert.equal(sent.length, 1);
      await db().query("UPDATE deliveries SET due_at=now() WHERE kind='chat_reminder'");
    } else {
      await enqueue(chat, 'question', 'hugo how do we play charades?', true);
    }
    let attempts = 0;
    t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit = {}) => {
      if (
        new URL(input).pathname.endsWith('/messages/send') &&
        (++attempts === 1 || scenario === 'repeat rejection')
      ) {
        return Response.json(
          { type: 'api/too_many_requests' },
          {
            status: 429,
            headers: {
              'Retry-After': '3',
              'X-RateLimit-Limit': '50',
              'X-RateLimit-Remaining': '0',
              'X-RateLimit-Reset': '15',
            },
          },
        );
      }
      return transport(input, init);
    });
    await runWorkers(1);
    assert.equal(attempts, 1);
    assert.equal(sent.length, scheduled ? 1 : 0);
    assert.equal(
      (
        await db().query(
          "SELECT 1 FROM deliveries WHERE status='pending' AND defer_until>now()+interval '12 seconds'",
        )
      ).rowCount,
      1,
    );
    // Advance the provider reset and wake time without sleeping. Recheck
    // pending controls and history before the only permitted retry.
    await db().query(`UPDATE bot_history_limits SET retry_at=now()-interval '1 second';
      UPDATE bot_provider_calls SET reset_at=now()-interval '1 second',retry_at=now()-interval '1 second' WHERE status=429;
      UPDATE deliveries SET defer_until=now() WHERE status='pending'`);
    if (scenario === 'cancel' || scenario === 'stop') {
      await enqueue(chat, 'withdraw', scenario === 'cancel' ? 'hugo cancel reminder' : 'stop', true);
    }
    await runWorkers(1);
    assert.equal(attempts, scenario === 'stop' ? 1 : 2);
    if (scenario === 'repeat rejection') {
      assert.equal(sent.length, 1);
      assert.equal(
        (
          await db().query(
            "SELECT 1 FROM deliveries WHERE status='unavailable' AND kind='chat_reminder' AND reply_body IS NULL",
          )
        ).rowCount,
        1,
      );
      return;
    }
    assert.equal(sent.length, scheduled && scenario !== 'stop' ? 2 : 1);
    if (scenario === 'reminder') assert.match(sent[1].text, /quick reminder/i);
    if (scenario === 'cancel') assert.match(sent[1].text, /cancelled/i);
    if (scenario === 'reply') {
      assert.match(sent[0].text, /Answer for/);
      assert.equal(decisions.length, 1);
    }
    await audit();
  });
}
