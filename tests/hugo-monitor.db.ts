import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { GET } from '../src/app/api/health/[probe]/route';
import { control, status } from '../src/server/account';
import { mac } from '../src/server/config';
import { controlDb, db, transaction } from '../src/server/db';
import { hugoReady, monitorSnapshot, runMonitor, workerFresh } from '../src/server/hugo-monitor';
import { maintain } from '../src/server/maintenance';
import { recordTaskReport, reportTaskFailure, taskReports } from '../src/server/task-reports';

const schema = 'health_' + randomBytes(12).toString('hex');
const env = process.env;
let created = false;
let configured = false;
before(async () => {
  const url = URL.parse(env.TEST_DATABASE_URL ?? '');
  const socket = url?.searchParams.get('host');
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !/^\/[\w-]+_test$/.test(url.pathname) ||
    !['', 'localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    (socket && !socket.startsWith('/')) ||
    [...url.searchParams.keys()].some((k) => k !== 'host') ||
    url.searchParams.getAll('host').length > 1 ||
    url.pathname === URL.parse(env.DATABASE_URL ?? '')?.pathname
  )
    throw Error('Set TEST_DATABASE_URL to a dedicated local database ending in _test');
  url.searchParams.set('options', '-c search_path=' + schema);
  process.env = {
    NODE_ENV: 'test',
    DATABASE_URL: url.href,
    APPROVED_SCOPE: 'bot',
    APP_ORIGIN: 'https://hugo.invalid',
    APP_SECRET: 's'.repeat(32),
    PILOT_INVITE: 'p'.repeat(32),
    BOT_HANDLE: 'hugotest',
    UNIPILE_API_KEY: 'fake',
    UNIPILE_WEBHOOK_SECRET: 'fake',
    OPENAI_API_KEY: 'fake',
    IGBOT_RECORD_USAGE: '1',
  };
  configured = true;
  const {
    rows: [check],
  } = await db().query("SELECT current_database() AS name, current_setting('search_path') AS path");
  assert.equal(check.name, url.pathname.slice(1));
  assert.equal(check.path, schema);
  await db().query('CREATE SCHEMA ' + schema);
  created = true;
  await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  await db().query(await readFile(new URL('../scripts/google.sql', import.meta.url), 'utf8'));
});
after(async () => {
  try {
    if (created) await db().query('DROP SCHEMA ' + schema + ' CASCADE');
  } finally {
    if (configured) await Promise.all([db().end(), controlDb().end()]);
    process.env = env;
  }
});
beforeEach(async (t) => {
  assert.ok('mock' in t);
  t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected external request'));
  for (const key of ['BOT_EXCLUDED_USER', 'HUGO_CLOUD', 'HUGO_ALERT_WEBHOOK_URL', 'HUGO_ALERT_WEBHOOK_TOKEN'])
    delete process.env[key];
  await db()
    .query(`UPDATE organizer SET account_id='private-account',self_id='private-self',active=true,paused=false,
    interrupted=false,all_chats=false,enabled_at=now()-interval '2 hours',worker_at=now();
    DELETE FROM bot_monitor_alerts; DELETE FROM bot_history_usage; DELETE FROM bot_history_limits;
    DELETE FROM bot_model_usage; DELETE FROM threads; DELETE FROM bot_latency`);
});

test('operator support queue redacts identities, retains open tickets and expires resolved tickets only', async () => {
  const reference = 'abcd1234abcd1234';
  await db().query(`INSERT INTO threads(id,name,is_group,selected,bot_approved,synced,started_at)
      VALUES ('meta:private-peer','private',false,true,true,true,now()-interval '9 days');
    INSERT INTO bot_support_requests(reference,chat_id,requester,kind,opened_at)
      VALUES ('abcd1234abcd1234','meta:private-peer','private-user','delete',now()-interval '8 days')`);
  await maintain();
  assert.equal((await status(null)).profile, undefined);
  const tickets = (await status('test-operator')).profile?.monitor?.support;
  assert.equal(tickets?.length, 1);
  assert.equal(tickets?.[0].reference, reference);
  assert.equal(tickets?.[0].title, 'Deletion request');
  assert.doesNotMatch(JSON.stringify(tickets), /private/);
  assert.deepEqual((await monitorSnapshot()).alerts, ['support_pending']);
  await control({ action: 'resolve-support', reference }, 'test-operator');
  assert.deepEqual((await monitorSnapshot()).alerts, []);
  assert.deepEqual((await status('test-operator')).profile?.monitor?.support, []);
  assert.equal((await db().query('SELECT 1 FROM threads')).rowCount, 1);
  await db().query("UPDATE bot_support_requests SET resolved_at=now()-interval '8 days'");
  await maintain();
  assert.equal((await db().query('SELECT 1 FROM bot_support_requests')).rowCount, 0);
});

test('a durable, redacted operator report survives a rolled-back send and duplicate attempts', async () => {
  const chat = { id: 'meta:private-peer', is_group: false };
  const source = 'private-draft-identifier';
  const recovery = 'I couldn’t verify the booking. Check with Private Merchant before trying again.';
  await assert.rejects(
    transaction(async () => {
      const reply = await reportTaskFailure(recovery, chat, source);
      assert.equal(reply, recovery + ' I’ve reported this to the team.');
      throw Error('delivery interrupted');
    }),
    /delivery interrupted/,
  );
  const original = await taskReports();
  assert.equal(original?.length, 1);
  const references = await Promise.all(
    Array.from({ length: 5 }, () => recordTaskReport('receipt', chat, source)),
  );
  assert.match(references[0]!, /^[a-f0-9]{16}$/);
  assert.deepEqual(new Set(references), new Set([original![0].reference]));
  assert.equal((await status(null)).profile, undefined);
  const dashboard = (await status('test-operator')).profile?.monitor?.reports;
  assert.deepEqual(dashboard, original);
  assert.equal(dashboard?.[0].channel, 'Meta DM');
  assert.equal(dashboard?.[0].title, 'Receipt unverified');
  assert.deepEqual((await monitorSnapshot()).alerts, ['task_failures']);
  const stored = await db().query('SELECT * FROM bot_monitor_alerts');
  assert.equal(stored.rowCount, 1);
  assert.equal(stored.rows[0].code, 'task.v1.meta.receipt.' + references[0]);
  assert.doesNotMatch(JSON.stringify({ dashboard, stored: stored.rows }), /private|draft|peer/i);
  await db().query(`INSERT INTO bot_monitor_alerts(code) VALUES ('history_low');
    UPDATE bot_monitor_alerts SET last_logged=now()-interval '8 days'`);
  assert.deepEqual(await taskReports(), []);
  await maintain();
  assert.deepEqual((await db().query('SELECT code FROM bot_monitor_alerts')).rows, [{ code: 'history_low' }]);
});

test('failure collection is private, ignores normal handoffs and never claims a failed write', async (t) => {
  const chat = { id: 'group-1', is_group: true };
  for (const message of [
    'I couldn’t find an opening then. What other day or time works?',
    'Finish payment here. https://checkout.invalid/',
    'Stopped.',
    'Booked! See you tomorrow.',
  ])
    assert.equal(await reportTaskFailure(message, chat, 'source'), message);
  assert.deepEqual(await taskReports(), []);
  const ref = await recordTaskReport('payment', chat, 'attempt');
  assert.ok(ref);
  assert.equal((await taskReports())?.[0].channel, 'Group chat');
  const warnings: string[] = [];
  t.mock.method(console, 'warn', (warning: string) => warnings.push(warning));
  t.mock.method(controlDb(), 'query', async () => {
    throw Error('private provider error');
  });
  const msg = 'I couldn’t verify a cancellation. Check with the salon before trying again.';
  assert.equal(await reportTaskFailure(msg, chat, 'source'), msg);
  assert.equal(await recordTaskReport('payment', chat, 'attempt-2'), undefined);
  assert.deepEqual(warnings, ['Hugo task reporting unavailable', 'Hugo task reporting unavailable']);
  assert.equal((await taskReports())?.length, 1);
});

async function probe(status: number) {
  const result = await GET(new Request('https://hugo.invalid/api/health/ready'), {
    params: Promise.resolve({ probe: 'ready' }),
  });
  assert.equal(result.status, status);
  assert.equal(await result.text(), '');
  assert.match(result.headers.get('cache-control')!, /no-store/);
}

test('readiness requires the worker, compatible schema and an enabled bot account', async () => {
  await probe(200);
  assert.deepEqual((await monitorSnapshot()).alerts, []);
  await db().query("UPDATE organizer SET worker_at=now()-interval '2 minutes'");
  await probe(503);
  assert.deepEqual((await monitorSnapshot()).alerts, ['worker_stale']);
  // Cloud mode requires a TLS-only production database. Exercise its heartbeat
  // independently, keeping the local fixture out of the cloud connection path.
  assert.equal(workerFresh(60), false);
  process.env.HUGO_CLOUD = '1';
  try {
    assert.equal(workerFresh(120), true);
    assert.equal(workerFresh(179.9), true);
    assert.equal(workerFresh(180), false);
    assert.equal(workerFresh(null), false);
  } finally {
    delete process.env.HUGO_CLOUD;
  }
  for (const [sql, code] of [
    ['paused=true', 'bot_paused'],
    ['active=false', 'bot_disconnected'],
    ['interrupted=true', 'bot_disconnected'],
    ['enabled_at=NULL', 'bot_unlinked'],
    ['account_id=NULL', 'bot_unlinked'],
    ['all_chats=true', 'bot_unlinked'],
  ]) {
    await db().query(
      "UPDATE organizer SET worker_at=now(), account_id='private-account', active=true,paused=false,interrupted=false,enabled_at=now(), all_chats=false",
    );
    await db().query('UPDATE organizer SET ' + sql);
    assert.deepEqual((await monitorSnapshot()).alerts, [code]);
    await probe(503);
  }
  await db().query('UPDATE organizer SET all_chats=false');
  process.env.BOT_EXCLUDED_USER = 'private-self';
  assert.equal(await hugoReady(), false);
  delete process.env.BOT_EXCLUDED_USER;
  assert.equal(await hugoReady(), true);
  await db().query('ALTER TABLE bot_actions RENAME COLUMN slow_status TO obsolete_field');
  try {
    await probe(503);
    assert.deepEqual((await monitorSnapshot()).alerts, ['database_or_schema']);
  } finally {
    await db().query('ALTER TABLE bot_actions RENAME COLUMN obsolete_field TO slow_status');
  }
  await probe(200);
});

test('only current account limits, local-day estimates and eligible deliveries affect alerts', async () => {
  const key = mac('history-limit', 'private-account');
  await db().query(
    `INSERT INTO bot_history_usage(account_key,allowance,remaining,reset_at)
    VALUES ($1,100,9,now()+interval '1 hour'),('another',100,0,now()+interval '1 hour')`,
    [key],
  );
  await db().query(`
    INSERT INTO bot_history_limits(account_key,retry_at) VALUES ('another',now()+interval '1 hour');
    INSERT INTO bot_model_usage(day,model,purpose,estimated_usd,unpriced,calls,searches)
    VALUES ((now() at time zone 'America/Vancouver')::date,'private-model','chat',8,1,21,5),
      ((now() at time zone 'America/Vancouver')::date-1,'private-model','chat',100,99,90,30);
    INSERT INTO threads(id,name,is_group,selected,bot_approved,synced,started_at)
    VALUES ('private-chat','private',true,true,true,true,now()-interval '2 hours'),
      ('other','private',true,true,false,true,now()-interval '2 hours');
    INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,attempted_at,status,defer_until)
    SELECT 'private-chat',n::text,1,'reply',now()-interval '2 minutes',
      CASE WHEN n=6 THEN now()-interval '2 hours' ELSE now() END,s,
      CASE WHEN n=5 THEN now()+interval '10 minutes' END
    FROM unnest(ARRAY['sent','unavailable','unavailable','pending','pending','unavailable','cancelled']) WITH ORDINALITY AS items(s,n);
    INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,attempted_at,status)
    VALUES ('other','hidden',1,'reply',now(),now(),'unavailable');
    INSERT INTO bot_latency(stage,duration_ms) SELECT 'reply',9000 FROM generate_series(1,4);
    INSERT INTO bot_latency(stage,duration_ms,recorded_at) VALUES ('other',10000,now()),('reply',10000,now()-interval '20 minutes');
  `);
  assert.equal((await monitorSnapshot()).replyP95Ms, null);
  await db().query("INSERT INTO bot_latency(stage,duration_ms) VALUES ('reply',9000)");
  const s = await monitorSnapshot();
  assert.equal(s.ready, true);
  assert.equal(s.history?.remaining, 9);
  assert.equal(s.historyRetryAt, undefined);
  assert.equal(s.replyP95Ms, 9000);
  assert.equal(s.usdToday, 8);
  assert.equal(s.unknownPriceCalls, 1);
  assert.deepEqual(s.deliveries, { sent: 1, failed: 2, overdue: 1 });
  assert.deepEqual(s.alerts, [
    'history_low',
    'spend_incomplete',
    'spend_high',
    'delivery_failures',
    'delivery_backlog',
    'slow_replies',
  ]);
  assert.doesNotMatch(JSON.stringify(s), /private/);
  assert.equal((await status(null)).profile, undefined);
  const dashboard = (await status('test-operator')).profile!;
  assert.equal(dashboard.worker, true);
  assert.deepEqual(dashboard.monitor?.deliveries, s.deliveries);
  assert.equal(dashboard.monitor?.replyP95Ms, s.replyP95Ms);
  assert.equal(dashboard.monitor?.highSpend, true);
  assert.equal(dashboard.monitor?.incompleteSpend, true);
  assert.equal(dashboard.historyUsage?.remaining, 9);
  assert.equal(dashboard.usage?.usd, s.usdToday);
  assert.equal(dashboard.usage?.calls, 21);
  assert.equal(dashboard.usage?.searches, 5);
  assert.equal((await db().query('SELECT code FROM bot_monitor_alerts')).rowCount, 0);
  await db().query(
    "INSERT INTO bot_history_limits(account_key,retry_at) VALUES ($1,now()+interval '1 hour')",
    [key],
  );
  assert.equal((await monitorSnapshot()).alerts[0], 'history_blocked');
  await db().query(
    'UPDATE bot_history_limits SET retry_at=now();UPDATE bot_history_usage SET reset_at=now()',
  );
  const expired = await monitorSnapshot();
  assert.equal(expired.history, undefined);
  assert.equal(expired.historyRetryAt, undefined);
});

test('expiry alerts use one hour, separate from the 15-minute successful reply percentile', async () => {
  await db().query(`
    INSERT INTO bot_latency(stage,duration_ms) SELECT 'reply',1200 FROM generate_series(1,4);
    INSERT INTO bot_latency(stage,duration_ms,recorded_at) VALUES
      ('inbox_expired',310000,now()), ('inbox_expired',301000,now()-interval '40 minutes'),
      ('inference_expired',302000,now()-interval '61 minutes'), ('inference_expired',303000,now());
  `);
  const state = await monitorSnapshot();
  assert.deepEqual(state.expiredLastHour, { beforeProcessing: 2, duringInference: 1 });
  assert.deepEqual(state.alerts, ['inbox_expired', 'inference_expired']);
  assert.equal(state.replyP95Ms, null);
  assert.deepEqual(state.deliveries, { sent: 0, failed: 0, overdue: 0 });
  await db().query("INSERT INTO bot_latency(stage,duration_ms) VALUES ('reply',1200)");
  assert.equal((await monitorSnapshot()).replyP95Ms, 1200);
  await db().query("UPDATE bot_latency SET recorded_at=now()-interval '61 minutes'");
  const quiet = await monitorSnapshot();
  assert.deepEqual(quiet.expiredLastHour, { beforeProcessing: 0, duringInference: 0 });
  assert.deepEqual(quiet.alerts, []);
});

test('concurrent workers atomically deduplicate logs and an optional signed-in notification', async (t) => {
  const warnings: string[] = [];
  t.mock.method(console, 'warn', (text: string) => warnings.push(text));
  const token = 'private'.repeat(6);
  process.env.HUGO_ALERT_WEBHOOK_URL = 'https://notify.invalid/hugo';
  process.env.HUGO_ALERT_WEBHOOK_TOKEN = token;
  const requests: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    requests.push({ url: url.href, init });
    if (requests.length > 1) throw Error('private stack');
    return new Response(null, { status: 204 });
  });
  await db().query('UPDATE organizer SET paused=true,worker_at=NULL');
  await Promise.all([runMonitor(), runMonitor(), runMonitor()]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, process.env.HUGO_ALERT_WEBHOOK_URL);
  assert.equal(requests[0].init.method, 'POST');
  assert.equal(requests[0].init.redirect, 'error');
  assert.equal(new Headers(requests[0].init.headers).get('Authorization'), 'Bearer ' + token);
  assert.deepEqual(JSON.parse(String(requests[0].init.body)), {
    service: 'hugo',
    level: 'warn',
    codes: ['bot_paused', 'worker_stale'],
  });
  assert.equal(warnings.length, 2);
  assert.equal((await db().query('SELECT code FROM bot_monitor_alerts')).rowCount, 2);
  await db().query("UPDATE bot_monitor_alerts SET last_logged=now()-interval '2 hours'");
  await runMonitor();
  assert.equal(requests.length, 2);
  assert.equal(warnings.length, 5);
  assert.equal(JSON.parse(warnings.at(-1)!).code, 'notification_failed');
  process.env.HUGO_ALERT_WEBHOOK_URL = 'http://notify.invalid/hugo';
  await db().query("UPDATE bot_monitor_alerts SET last_logged=now()-interval '2 hours'");
  await runMonitor();
  assert.equal(requests.length, 2);
  assert.doesNotMatch(warnings.join(''), /private|notify\.invalid/);
});

test('cloud wakeups track inline nudges, newly due work, deferrals and cancellations', async () => {
  const { queuedWork } = await import('../src/server/cloud');
  await db().query(`INSERT INTO threads(id,name,is_group,selected) VALUES ('cue','cue',true,true);
    INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at) VALUES
      ('cue','plan',1,'remind',now()+interval '20 seconds'),
      ('cue','question',1,'nudge',now()+interval '45 seconds')`);
  // All scheduled reminders now share the 65-second wake window.
  // A nearer group reminder must interrupt a later conversation nudge.
  const group = await queuedWork();
  assert.equal(group.due, false);
  assert.ok(group.delay && group.delay > 15000 && group.delay <= 20000);
  await db().query("UPDATE deliveries SET due_at=now()+interval '75 seconds' WHERE kind='remind'");
  const cue = await queuedWork();
  assert.equal(cue.due, false);
  assert.ok(cue.delay && cue.delay > 40000 && cue.delay <= 45000);
  await db().query("UPDATE deliveries SET due_at=now() WHERE kind='remind'");
  assert.equal((await queuedWork()).due, true);
  await db().query("UPDATE deliveries SET defer_until=now()+interval '4 seconds' WHERE kind='remind'");
  const deferred = await queuedWork();
  assert.equal(deferred.due, false);
  assert.ok(deferred.delay && deferred.delay <= 4000);
  await db().query("UPDATE deliveries SET status='cancelled'");
  assert.deepEqual(await queuedWork(), { due: null, delay: null });
  await db().query(`INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at)
    VALUES ('cue','one-off',1,'chat_reminder',now()+interval '60 seconds')`);
  const personal = await queuedWork();
  assert.equal(personal.due, false);
  assert.ok(personal.delay && personal.delay > 55000 && personal.delay <= 60000);
  await db().query("UPDATE deliveries SET kind='second' WHERE kind='chat_reminder'");
  const followUp = await queuedWork();
  assert.ok(followUp.delay && followUp.delay > 55000 && followUp.delay <= 60000);
});

test('all workers share AI reserves, reconcile known costs and never retry an uncertain charge', async () => {
  const { guardedModelFetch } = await import('../src/server/model-capacity');
  const { controlDb } = await import('../src/server/db');
  try {
    const gate = Promise.withResolvers<void>();
    let sent = 0;
    const provider = async () => {
      sent++;
      await gate.promise;
      return Response.json({ usage: { cost: 0.0002 } });
    };
    const call = () =>
      guardedModelFetch('kimi', provider, 0.003)('https://openrouter.ai/api/v1/chat/completions');
    let rejected = 0;
    const timer = setTimeout(() => gate.resolve(), 3000);
    const batch = Array.from({ length: 30 }, async () => {
      const r = await call();
      if (!r.ok && ++rejected === 27) gate.resolve();
      return r;
    });
    const first = await Promise.race(batch);
    assert.equal(first.status, 429);
    const settled = await Promise.all(batch);
    clearTimeout(timer);
    assert.equal(settled.filter((r) => r.ok).length, 3);
    assert.equal(sent, 3);
    assert.equal((await call()).status, 200);
    const snapshot = async () =>
      (
        await db().query(
          'SELECT usd::float AS usd, blocked_until>now() AS blocked FROM bot_ai_capacity WHERE provider=$1',
          ['kimi'],
        )
      ).rows[0];
    assert.equal((await snapshot()).usd, 0.0008);
    const timeout = guardedModelFetch(
      'kimi',
      async () => {
        throw new Error('aborted');
      },
      0.003,
    );
    await assert.rejects(timeout('https://openrouter.ai/api/v1/chat/completions'), /aborted/);
    assert.equal((await snapshot()).usd, 0.0018);
    const limited = guardedModelFetch(
      'kimi',
      async () => new Response(null, { status: 429, headers: { 'retry-after': '120' } }),
      0.003,
    );
    assert.equal((await limited('https://openrouter.ai/api/v1/chat/completions')).status, 429);
    assert.equal((await snapshot()).blocked, true);
    assert.equal((await call()).status, 429);
    assert.equal(sent, 4);
    const openai = guardedModelFetch(
      'openai',
      async () =>
        Response.json({ model: 'gpt-6-luna', output: [], usage: { input_tokens: 100, output_tokens: 20 } }),
      1,
    );
    assert.equal((await openai('https://api.openai.com/v1/responses')).status, 200);
    assert.equal(
      (await db().query("select usd::float from bot_ai_capacity where provider='openai'")).rows[0].usd,
      0.00002,
    );
    assert((await monitorSnapshot()).alerts.includes('ai_cooldown'));
  } finally {
    await controlDb()
      .query('delete from bot_ai_capacity')
      .catch(() => {});
  }
});

test('cancelled requests, unknown charges, lower limits and sustained failures stay isolated', async () => {
  const { guardedModelFetch, modelFetch } = await import('../src/server/model-capacity');
  const cap = 0.003;
  const target = 'https://openrouter.ai/api/v1/chat/completions';
  const request = guardedModelFetch('kimi', async () => new Response('unpriced'), cap);
  await assert.rejects(request(target, { signal: AbortSignal.abort() }));
  assert.equal((await db().query('select * from bot_ai_capacity')).rowCount, 0);
  assert.equal(await (await request(target)).text(), 'unpriced');
  await db().query("UPDATE bot_ai_capacity SET ceiling=usd WHERE provider='kimi'");
  assert.equal((await request(target)).status, 429);
  assert((await monitorSnapshot()).alerts.includes('spend_high'));
  const down = guardedModelFetch('openai', async () => new Response(null, { status: 500 }), 2);
  const url = 'https://api.openai.com/v1/responses';
  for (let i = 0; i < 3; i++) assert.equal((await down(url)).status, 500);
  assert.equal((await down(url)).status, 429);
  await db().query('DELETE FROM bot_ai_capacity');
  process.env.HUGO_CLOUD = '1';
  try {
    for (const cap of ['0', 'malformed', '-1']) {
      process.env.HUGO_KIMI_MONTH_USD = cap;
      assert.throws(() => modelFetch('kimi'), /ceiling/);
    }
  } finally {
    delete process.env.HUGO_CLOUD;
    delete process.env.HUGO_KIMI_MONTH_USD;
  }
});
