// Run from repo root: node --import tsx docs/hugo-capacity/worker-bench.mjs
// No external traffic. Local test database only. No app files or settings changed.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, statfsSync, statSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
const url = new URL(parseEnv(readFileSync('.env.local', 'utf8')).TEST_DATABASE_URL);
assert(['postgresql:', 'postgres:'].includes(url.protocol) && /^\/[\w-]+_test$/.test(url.pathname));
assert(['localhost', '127.0.0.1'].includes(url.hostname));
const socket = url.searchParams.get('host');
assert(
  socket?.startsWith(process.cwd() + '/') &&
    statSync(socket + '/.s.PGSQL.' + (url.port || '5432')).isSocket(),
);
url.search = '';
url.searchParams.set('host', socket);
const mode = process.argv[2] ?? '--worker';
assert(['--worker', '--caps', '--admissions', '--burst', '--cancel-check'].includes(mode));
const capsOnly = mode === '--caps';
const schema = 'scale_worker_' + randomBytes(12).toString('hex');
url.searchParams.set(
  'options',
  '-c search_path=' + schema + ' -c statement_timeout=30000 -c lock_timeout=22500',
);
const secret = () => randomBytes(32).toString('hex');
process.env = {
  DATABASE_URL: url.href,
  APP_SECRET: secret(),
  APPROVED_SCOPE: 'bot',
  BOT_HANDLE: 'hugothedog.co',
  APP_ORIGIN: 'https://example.invalid',
  PILOT_INVITE: secret(),
  IGBOT_DIRECT_MESSAGES: '1',
};
globalThis.fetch = async () => assert.fail('Unexpected external request');
const { db, transaction, configureDirectMessages } = await import('../../src/server/db.ts');
const { mac } = await import('../../src/server/config.ts');
const { ingest } = await import('../../src/server/inbox.ts');
const { processNext } = await import('../../src/server/process.ts');
const { deliverNext } = await import('../../src/server/deliver.ts');
const local = db();
const q = async (s, params) => (await local.query(s, params)).rows;
const row = async (...args) => (await q(...args))[0];
const out = (v) => console.log(JSON.stringify(v));
const round = (n) => Math.round(n * 100) / 100;
const free = () => {
  const d = statfsSync('.');
  return Math.floor((d.bsize * d.bavail) / (1024 * 1024));
};
const account = 'synthetic-account',
  bot = 'synthetic-hugo';
const peer = (i) => 'user-' + i,
  chat = (i) => 'dm-' + i;
const percentile = (a, p) => a.slice().sort((x, y) => x - y)[Math.ceil(p * a.length) - 1];
const ai = {
  decide: async () => assert.fail('Unexpected AI request'),
  restaurants: async () => assert.fail('Unexpected AI request'),
};
let created = false;
try {
  assert(free() >= 500);
  assert.deepEqual(
    await row(
      "select current_database() as name,current_setting('search_path') as path, inet_server_addr() is null as local",
    ),
    { name: url.pathname.slice(1), path: schema, local: true },
  );
  await q('create schema ' + schema);
  created = true;
  assert.equal((await row('select current_schema() as s')).s, schema);
  await local.query(readFileSync('scripts/schema.sql', 'utf8'));
  await transaction(async (c) => {
    await c.query("UPDATE organizer SET active=true,account_id=$1,self_id=$2,timezone='UTC'", [account, bot]);
    await configureDirectMessages(c);
  });
  if (mode === '--admissions') {
    const { admitRequest } = await import('../../src/server/hugo-safety.ts');
    const started = performance.now();
    let admitted = 0;
    const callers = 100000;
    // Commit in bounded batches so transaction-scoped locks are released.
    for (let first = 0; first < callers; first += 100) {
      await transaction(async (c) => {
        for (let n = first; n < first + 100; n++) {
          assert(await admitRequest(c, mac('reservation-actor', peer(n)), chat(n)));
          admitted++;
        }
      });
    }
    const ledger = await row(
      'select count(*)::int as accepted, count(distinct actor_key)::int as actors,count(distinct chat_key)::int as threads from bot_request_budget',
    );
    assert.deepEqual(ledger, { accepted: callers, actors: callers, threads: callers });
    out({
      case: 'distinct actors and chats, batched admission SQL only',
      callers,
      admitted,
      rejected: callers - admitted,
      ledger,
      ms: round(performance.now() - started),
    });
  } else if (mode === '--burst') {
    const { seal } = await import('../../src/server/config.ts');
    const n = 1000;
    const ids = Array.from({ length: n }, (_, i) => chat(i));
    const peers = ids.map((id, i) => mac('participant', JSON.stringify([id, peer(i)])));
    await q(
      "insert into threads(id,name,is_group,selected,bot_approved,direct_peer,synced,sync_after) select id,'Direct message',false,true,true,peer,true,null from unnest($1::text[],$2::text[]) as t(id,peer)",
      [ids, peers],
    );
    const sourceAt = new Date().toISOString();
    const rows = ids.map((id, i) =>
      seal(id, {
        text: 'Quick reminder to stretch',
        requester: peers[i],
        quoteId: id,
        sourceAt,
        omitQuote: true,
      }),
    );
    const due = Date.now();
    await q(
      "insert into deliveries(chat_id,plan_id,revision,kind,due_at,reply_body) select id,id,1,'chat_reminder',$3,body from unnest($1::text[],$2::bytea[]) as t(id,body)",
      [ids, rows, new Date(due)],
    );
    let sent = 0;
    const api = {
      account: async (id) => ({ id, userId: bot, active: true, name: 'hugothedog.co' }),
      chat: async (_, id) => ({ id, name: 'Direct message', group: false }),
      chats: async () => ({ items: [] }),
      messages: async () => [],
      reactions: async () => [],
      send: async () => ({ id: 'send-' + ++sent }),
    };
    const ms = 1840 + 1881; // slowest parallel read, then send
    const realNow = Date.now;
    // All rows are due in PG. Advance only the worker's age check,
    // interpolating the service time measured in the group test.
    try {
      Date.now = () => due + sent * ms;
      for (let i = 0; i < n; i++) assert(await deliverNext(api, ai));
      assert.equal(await deliverNext(api, ai), false);
    } finally {
      Date.now = realNow;
    }
    const stats = await q('select status,count(*)::int as count from deliveries group by 1 order by 1');
    out({ case: 'all due together, virtual elapsed time, one worker', n, service_ms: ms, stats });
    assert.equal(sent, Math.floor(300000 / ms) + 1);
    assert.equal(stats.find((r) => r.status === 'unavailable').count, n - sent);
  } else if (mode === '--cancel-check') {
    const id = chat(1),
      sender = peer(1);
    const digest = mac('participant', JSON.stringify([id, sender]));
    await q(
      "insert into threads(id,name,is_group,selected,bot_approved,direct_peer,synced,sync_after) values ($1,'Direct message',false,true,true,$2,true,null)",
      [id, digest],
    );
    let sends = 0;
    const records = [];
    const client = {
      account: async (id) => ({ id, userId: bot, active: true, name: 'hugothedog.co' }),
      chat: async (_, id) => ({ id, name: 'Direct message', group: false }),
      chats: async () => ({ items: [] }),
      messages: async () => records,
      reactions: async () => [],
      send: async () => ({ id: 'out-' + ++sends }),
    };
    async function request(text) {
      const m = {
        id: 'request-' + records.length,
        senderId: sender,
        chatId: id,
        self: false,
        text,
        at: new Date().toISOString(),
      };
      records.push(m);
      await ingest({ kind: 'new', eventId: 'event-' + m.id, accountId: account, message: m });
      for (let i = 0; i < 6; i++) {
        const process = await processNext(client, ai);
        const delivery = await deliverNext(client, ai);
        if (!process && !delivery) break;
      }
      const state = await row(
        "select (select count(*)::int from bot_request_budget) as admissions, (select count(*)::int from deliveries where kind='chat_reminder' and status='pending') as scheduled, (select stopped from threads where id=$1) as stopped",
        [id],
      );
      out({ text, ...state, sends });
      return state;
    }
    const original = await request('hugo remind me in 20 minutes to stretch');
    assert.equal(original.scheduled, 1);
    assert.equal(sends, 1);
    await q(
      "insert into bot_request_budget(actor_key,chat_key) select $1,'prior-chat-'||i from generate_series(1,11) i",
      [mac('reservation-actor', sender)],
    );
    const canceled = await request('cancel reminder');
    assert.equal(canceled.admissions, 12);
    assert.equal(canceled.scheduled, 0);
    const stopped = await request('hugo stop');
    assert.equal(stopped.scheduled, 0);
    assert.equal(stopped.stopped, true);
  } else {
    const seed = performance.now();
    for (let j = 0; j < (capsOnly ? 5000 : 100000); j += 5000) {
      const chats = Array.from({ length: 5000 }, (_, k) => chat(j + k));
      const peers = chats.map((id, k) => mac('participant', JSON.stringify([id, peer(j + k)])));
      await q(
        "insert into threads(id,name,is_group,selected,bot_approved,direct_peer,synced,sync_after) select id,'Direct message',false,true,true,peer,true,null from unnest($1::text[],$2::text[]) as t(id,peer)",
        [chats, peers],
      );
    }
    await q('analyze threads');
    out({
      seed: await row(
        "select count(*)::int as chats,pg_total_relation_size('threads')::int as bytes from threads",
      ),
      seed_ms: round(performance.now() - seed),
      freeMiB: free(),
    });
    let offset = 0;
    async function run(name, n, workers, scale, { newDM = false, remind = false, exhausted = false } = {}) {
      assert(free() >= 350);
      await q('truncate events,bot_direct_probes,bot_request_budget,deliveries,message_marks');
      const records = new Map(),
        ticks = [],
        calls = { account: 0, chat: 0, chats: 0, messages: 0, send: 0 };
      let active = 0,
        peak = 0,
        history = 0;
      const wait = async (ms) => {
        if (scale > 0) await delay(Math.round(ms * scale));
      };
      const client = {
        account: async (id) => {
          calls.account++;
          active++;
          peak = Math.max(active, peak);
          await wait(637);
          return { id, userId: bot, active: true, name: 'hugothedog.co' };
        },
        chat: async (_, id) => {
          calls.chat++;
          await wait(1460);
          return { id, name: 'Direct message', group: false };
        },
        chats: async () => {
          calls.chats++;
          return { items: [] };
        },
        messages: async (_, id) => {
          calls.messages++;
          await wait(1840);
          return [records.get(id)];
        },
        reactions: async () => assert.fail('Unexpected reaction call'),
        send: async (_, id, text) => {
          calls.send++;
          await wait(1881);
          active--;
          ticks.push(performance.now() - start);
          return { id: 'reply-' + id };
        },
      };
      const start = performance.now();
      for (let j = 0; j < n; j++) {
        const i = offset + j + (newDM ? 100000 : 0);
        records.set(chat(i), {
          id: 'message-' + i,
          senderId: peer(i),
          chatId: chat(i),
          self: false,
          text: remind ? 'hugo remind me in 20 minutes to stretch' : 'hugo',
          at: new Date().toISOString(),
        });
      }
      offset += n;
      if (exhausted)
        await q(
          "insert into bot_request_budget(actor_key,chat_key) select actor,'prior-chat-'||i from unnest($1::text[]) actor cross join generate_series(1,12) i",
          [[...records.values()].map((m) => mac('reservation-actor', m.senderId))],
        );
      const inputs = [...records.values()].values();
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (const m of inputs)
            await ingest({ kind: 'new', eventId: 'event-' + m.id, accountId: account, message: m });
        }),
      );
      const queued = performance.now();
      const inbound = await row(
        'select (select count(*)::int from events) as events,(select count(*)::int from bot_direct_probes) as probes',
      );
      const runWorker = async () => {
        for (let j = 0; j < 3 * n + 5; j++) {
          const processed = await processNext(client, ai);
          const delivered = await deliverNext(client, ai);
          if (!processed && !delivered) return;
        }
        assert.fail('Work remained');
      };
      await Promise.all(Array.from({ length: workers }, runWorker));
      const end = performance.now();
      const counts = await row(
        `select (select count(*)::int from message_marks) as processed,(select count(*)::int from bot_request_budget) as admitted, count(*) filter(where status='sent')::int as sent,count(distinct provider_id)::int as receipts,count(*) filter(where kind='chat_reminder' and status='pending')::int as scheduled,count(*) filter(where status='unavailable')::int as failed, (select count(*)::int from events where body is not null) as leftover from deliveries`,
      );
      if (exhausted) counts.admitted -= 12 * n;
      out({
        name,
        requests: n,
        workers,
        simulated_provider_time_scale: scale,
        ...inbound,
        ...counts,
        calls,
        max_simultaneous_deliveries: peak,
        ingest_ms: round(queued - start),
        drain_ms: round(end - queued),
        reply_ms_from_burst: {
          p50: round(percentile(ticks, 0.5)),
          p95: round(percentile(ticks, 0.95)),
          last: round(ticks.at(-1)),
        },
      });
      assert.equal(counts.processed, n);
      assert.equal(counts.admitted, exhausted ? 0 : n);
      assert.equal(counts.sent, counts.admitted);
      assert.equal(counts.receipts, counts.sent);
      assert.equal(counts.scheduled, remind ? counts.admitted : 0);
      assert.equal(counts.failed, 0);
      assert.equal(counts.leftover, 0);
    }
    if (capsOnly) {
      const { admitRequest } = await import('../../src/server/hugo-safety.ts');
      const { owner } = await import('../../src/server/db.ts');
      for (const [kind, limit] of [
        ['actor_min', 12],
        ['actor_hr', 40],
        ['thread_min', 30],
        ['thread_hr', 120],
      ]) {
        await q('truncate bot_request_budget');
        await transaction(async (c) => {
          await owner(c, true);
          const attempt = async (i) =>
            admitRequest(
              c,
              kind.startsWith('actor') ? 'same' : 'actor-' + i,
              kind.startsWith('thread') ? 'same' : 'thread-' + i,
            );
          for (let i = 0; i < limit; i++) {
            assert.equal(await attempt(i), true);
            if (kind.endsWith('_hr'))
              await c.query(
                "update bot_request_budget set at = now()-interval '2 minutes' where at >= now()-interval '1 minute'",
              );
          }
          const firstExcess = await attempt(limit);
          assert.equal(firstExcess, false);
          await c.query("update bot_request_budget set at=now()-interval '61 minutes'");
          const afterExpiry = await attempt(limit);
          assert.equal(afterExpiry, true);
          out({ kind, accepted: limit, firstExcess, afterExpiry });
        });
      }
      await run('exhausted_existing_dm', 10, 2, 0, { exhausted: true });
      await run('exhausted_new_dm', 10, 2, 0, { newDM: true, exhausted: true });
    } else {
      await run('warm_up', 2, 1, 0);
      await run('1k_known_dms', 1000, 4, 0);
      await run('1k_reminders', 1000, 4, 0, { remind: true });
      await run('new_dms_first_contact', 10, 1, 0, { newDM: true });
      await run('burst_serial', 20, 1, 0.05);
      await run('burst_parallel', 20, 4, 0.05);
      await run('burst_full_delays', 4, 4, 1);
    }
  }
} catch (err) {
  console.error(
    'Benchmark error',
    err.name,
    err.code,
    err.stack
      ?.split('\n')
      .slice(1, 4)
      .map((s) => s.replace(/postgres\S+/g, '[db]')),
  );
  process.exitCode = 1;
} finally {
  try {
    if (created) {
      await q('drop schema ' + schema + ' cascade');
      assert.equal((await row('select to_regnamespace($1) is null as gone', [schema])).gone, true);
      out({ schema_removed: true, freeMiB: free() });
    }
  } finally {
    await local.end();
  }
}
