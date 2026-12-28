// node --import tsx scripts/hugo-load.mjs [users] [concurrency] [AI ms] [Graph ms] [--restart|--storage|--peak|--simultaneous|--returning|--full|--overload|--sustained|--worker-loop|--worker-overload]
// This creates a private PostgreSQL instance, never opens TCP, and removes it on exit.
// No credential files, Instagram calls or AI provider access.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statfsSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
const n = Number(process.argv[2] ?? 100000);
const lanes = Number(process.argv[3] ?? 6);
const aiMs = Number(process.argv[4] ?? 5);
const graphMs = Number(process.argv[5] ?? 2);
const restart = process.argv[6] === '--restart';
const storage = process.argv[6] === '--storage';
const burst = process.argv[6] === '--peak';
const returning = process.argv[6] === '--returning';
const workerOverload = process.argv[6] === '--worker-overload';
const overload = process.argv[6] === '--overload' || workerOverload;
const workerLoop = process.argv[6] === '--worker-loop' || workerOverload;
const sustained = process.argv[6] === '--sustained' || workerLoop;
const full = process.argv[6] === '--full' || overload || sustained;
const perInstance = sustained ? Math.max(4, Math.ceil(lanes / 3)) : 4;
const simultaneous = process.argv[6] === '--simultaneous' || returning || full;
assert(!process.argv[6] || restart || storage || burst || simultaneous);
if (simultaneous) assert(n <= 10000 && lanes <= (sustained ? 128 : full ? 12 : 6) && aiMs + graphMs <= 5000);
if (full && !overload && !sustained)
  assert((n * (aiMs + graphMs)) / lanes < 275000, 'Provider waits alone exceed the test window');
if (overload) assert(aiMs + graphMs >= 1000, 'Overload simulation requires slow provider fixtures');
if (burst) assert(n <= 240, 'Peak traffic covers at most twenty seconds');
if (restart) assert(n <= 200, 'Keep crash recovery below the single-account rate limit');
if (storage) assert(n <= 1000, 'Measure a single batch before fixture cleanup');
assert([n, lanes, aiMs, graphMs].every(Number.isSafeInteger));
assert(n > 0 && n <= 100000 && lanes >= 1 && lanes <= (sustained ? 128 : 12) && aiMs >= 0 && graphMs >= 0);
const free = () => {
  const d = statfsSync('/tmp');
  return Math.floor((d.bavail * d.bsize) / 1048576);
};
// The low-concurrency overload probe writes slowly. Use smaller WAL
// segments and a 40 MiB smaller checkpoint target for its scratch cluster.
const compactWal = workerOverload && lanes <= 12;
const reserveMiB = simultaneous && n > 1000 ? (compactWal ? 265 : 305) : 255;
assert(free() > reserveMiB, 'Insufficient space for scratch database');
const out = (v) => console.log(JSON.stringify(v));
const tmp = mkdtempSync('/tmp/hugo-load-');
const data = tmp + '/pg';
const port = '55476';
const rand = () => randomBytes(32).toString('hex');
const run = (cmd, ...args) =>
  execFileSync(cmd, args, {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { PATH: process.env.PATH, LANG: 'C', LC_ALL: 'C' },
  });
const account = '17841400000000001',
  handle = 'hugothedog.co',
  secret = rand(),
  token = rand(),
  app = '199911';
const numbers = Array.from({ length: n }, (_, i) => String(9007199254740993n + BigInt(i)));
const queries = [
  ['what can we play?', 'try charades'],
  ['who invented basketball?', 'james naismith'],
  ['where do capybaras live?', 'south america'],
  ['what do red pandas eat?', 'bamboo'],
];
// Pace synthetic arrivals below the real 270 ordinary sends/s allowance.
// Do not disable the transport limiter or advance any clocks.
const arrivals = [];
async function pace() {
  for (;;) {
    const now = performance.now();
    while (arrivals.length && arrivals[0] + 1001 <= now) arrivals.shift();
    if (arrivals.length < 255) {
      arrivals.push(now);
      return;
    }
    await wait(Math.max(1, Math.ceil(arrivals[0] + 1001 - now)));
  }
}
const answered = new Set(),
  routed = new Set(),
  timings = [],
  seenAt = new Map();
let failures = [],
  started = false,
  db,
  control;
let start = 0,
  replays = 0,
  verified = 0,
  work = 0,
  sent = 0,
  stop = false,
  peak = 0,
  active = 0;
const pct = (a, p) => a[Math.ceil(p * a.length) - 1];
const metric = () => ({
  usersVerified: verified,
  elapsedSeconds: +((performance.now() - start) / 1000).toFixed(3),
  userRate: +((verified * 1000) / (performance.now() - start)).toFixed(1),
  freeMiB: free(),
});
const guarded = async (fn) => {
  try {
    return await fn();
  } catch (e) {
    failures.push(e);
    throw e;
  }
};
for (const sig of ['SIGINT', 'SIGTERM'])
  process.once(sig, () => {
    stop = true;
  });
scenario: try {
  run(
    'initdb',
    '-D',
    data,
    '--locale=C',
    '--encoding=UTF8',
    '--auth-local=trust',
    '--auth-host=reject',
    ...(compactWal ? ['--wal-segsize=4'] : []),
    '-U',
    'runner',
  );
  const startCluster = () =>
    run(
      'pg_ctl',
      '-D',
      data,
      '-l',
      tmp + '/pg.log',
      '-o',
      "-c listen_addresses='' -k " +
        tmp +
        ' -p ' +
        port +
        (compactWal
          ? ' -c max_wal_size=24MB -c min_wal_size=8MB'
          : ' -c max_wal_size=64MB -c min_wal_size=32MB') +
        ' -c shared_buffers=32MB -c max_connections=35',
      '-w',
      'start',
    );
  startCluster();
  started = true;
  run('createdb', '-h', tmp, '-p', port, '-U', 'runner', 'hugo_load_test');
  process.env = {
    PATH: process.env.PATH,
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://runner@localhost:' + port + '/hugo_load_test?host=' + encodeURIComponent(tmp),
    APP_SECRET: rand(),
    APP_ORIGIN: 'https://example.invalid',
    PILOT_INVITE: rand(),
    APPROVED_SCOPE: 'bot',
    IGBOT_DIRECT_MESSAGES: '1',
    BOT_HANDLE: handle,
    META_LOGIN: 'unified',
    META_DM_MODE: 'verify',
    META_IG_ACCOUNT_ID: account,
    META_IG_APP_ID: app,
    META_IG_ACCESS_TOKEN: token,
    META_APP_SECRET: secret,
    META_VERIFY_TOKEN: rand(),
    META_GRAPH_VERSION: 'v27.0',
    META_TYPING_ENABLED: sustained ? '1' : '0',
    HUGO_INSTANCE_WORKERS: String(perInstance),
    META_TEXT_SEND_RPS: burst || simultaneous ? '100' : '300',
    ...(full && { HUGO_MAX_WORKERS: String(lanes) }),
  };
  globalThis.fetch = (input, init) =>
    guarded(async () => {
      const uri = new URL(input);
      assert.equal(uri.origin, 'https://graph.facebook.com');
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + token);
      if (uri.pathname === '/v27.0/me/assigned_instagram_accounts')
        return Response.json({ data: [{ id: account, username: handle }] });
      if (uri.pathname === '/v27.0/' + account + '/subscribed_apps')
        return Response.json({
          data: [{ app_id: app, subscribed_fields: ['messages', 'message_reactions'] }],
        });
      assert.equal(init.method + ' ' + uri.pathname, 'POST /v27.0/' + account + '/messages');
      const request = JSON.parse(init.body);
      assert(!('reply_to' in request));
      const id = request.recipient.id;
      const i = Number(BigInt(id) - 9007199254740993n);
      assert.equal(id, numbers[i]);
      if (sustained && request.sender_action) {
        assert(['typing_on', 'typing_off'].includes(request.sender_action));
        if (graphMs) await wait(graphMs);
        return Response.json({ recipient_id: id });
      }
      assert.equal(request.message.text.toLowerCase().replace(/[.!]$/, ''), queries[i % queries.length][1]);
      assert(!answered.has(id), 'duplicate delivery');
      answered.add(id);
      if (graphMs) await wait(graphMs);
      timings.push(performance.now() - seenAt.get(i));
      return Response.json({ recipient_id: id, message_id: 'sent-' + i });
    });
  const { POST } = await import('../src/app/api/meta/route.ts');
  const store = await import('../src/server/db.ts');
  const { metaReady } = await import('../src/server/meta-config.ts');
  const { metaTextLimit } = await import('../src/server/meta-transport.ts');
  const { checkMetaRoute } = await import('../src/server/meta-routing.ts');
  const { processNext } = await import('../src/server/process.ts');
  const { deliverNext } = await import('../src/server/deliver.ts');
  db = store.db();
  control = store.controlDb();
  const query = async (sql, args) => (await db.query(sql, args)).rows[0];
  assert.deepEqual(
    await query(
      "select current_database() as db,inet_server_addr() is null as local,current_setting('data_directory') as fs",
    ),
    { db: 'hugo_load_test', local: true, fs: data },
  );
  await db.query(readFileSync('scripts/schema.sql', 'utf8'));
  await db.query(
    "update organizer set account_id='uni',self_id='bot',active=true,bot_handle=$1,enabled_at=now()-interval '5 seconds',bot_direct_since=now()-interval '5 seconds'",
    [handle],
  );
  const request = async (event) => {
    const body = JSON.stringify({ object: 'instagram', entry: [{ id: account, messaging: [event] }] });
    const sig = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
    const res = await POST(
      new Request('https://example.invalid/api/meta', {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
      }),
    );
    return res.status;
  };
  const post = async (event) => assert.equal(await request(event), 200);
  const item = (i) => ({
    sender: { id: numbers[i] },
    recipient: { id: account },
    timestamp: Date.now(),
    message: { mid: 'source-' + i, text: queries[i % queries.length][0] },
  });
  await post(item(0));
  process.env.META_DM_MODE = 'active';
  await checkMetaRoute();
  assert(metaReady(await store.owner()));
  const sizes = async () =>
    query(`SELECT pg_current_wal_insert_lsn()::text AS lsn,
      jsonb_object_agg(relname,pg_total_relation_size(relid)) AS bytes
      FROM pg_stat_user_tables WHERE relname IN
      ('events','threads','message_marks','deliveries','bot_meta_windows','bot_request_budget','bot_provider_calls')`);
  const empty = storage && (await sizes());
  const api = new Proxy({}, { get: () => assert.fail('Unexpected Unipile access') });
  const ai = {
    decide: (input) =>
      guarded(async () => {
        assert(input.direct && input.addressed);
        assert.equal(input.history.length, 1);
        const m = input.history[0],
          i = Number(m.id.slice(7));
        assert.equal(m.id, 'source-' + i);
        assert.equal(m.text, queries[i % queries.length][0]);
        assert(!routed.has(i), 'duplicate model call');
        routed.add(i);
        if (aiMs) await wait(aiMs);
        return { kind: 'answer', text: queries[i % queries.length][1] };
      }),
  };
  out({
    run: 'begin',
    n,
    lanes,
    aiMs,
    graphMs,
    ordinaryLimit: metaTextLimit(false),
    totalLimit: metaTextLimit(true),
    typingEnabled: sustained,
    perInstance,
    workerLoop,
    freeMiB: free(),
    transport: 'in-process signed POST, scratch PostgreSQL, injected AI and Graph',
  });
  start = performance.now();
  if (simultaneous) {
    const { simultaneousDMs } = await import('./hugo-simultaneous.mjs');
    await simultaneousDMs({
      db,
      returning,
      full,
      overload,
      sustained,
      workerLoop: workerLoop && { api, ai },
      account,
      numbers,
      lanes,
      item,
      request,
      seenAt,
      out,
      free,
      routed,
      answered,
      timings,
      processOne: () => processNext(api, ai),
      deliverOne: () => deliverNext(api),
      check: () => {
        if (failures.length) throw failures[0];
        assert(!stop && free() > 100);
      },
    });
    break scenario;
  }
  if (restart) {
    // Simulate a host failure after webhook acknowledgement, before any
    // worker or provider has started. Only this test's private cluster is stopped.
    const queued = async () =>
      (await query('select count(*)::int as c from events where body is not null')).c;
    for (let i = 0; i < n; i++) {
      seenAt.set(i, performance.now());
      await post(item(i));
    }
    assert.equal(await queued(), n);
    assert.equal((await query('show fsync')).fsync, 'on');
    assert.equal((await query('show synchronous_commit')).synchronous_commit, 'on');
    await Promise.all([db.end(), control.end()]);
    db = control = undefined;
    delete globalThis.igbotPool;
    delete globalThis.igbotControl;
    run('pg_ctl', '-D', data, '-w', '-m', 'immediate', 'stop');
    started = false;
    startCluster();
    started = true;
    db = store.db();
    control = store.controlDb();
    const recovered = await queued();
    assert.equal(recovered, n);
    assert(metaReady(await store.owner()));
    out({ restart: 'immediate PostgreSQL shutdown', acknowledged: n, recovered });
  }
  for (let first = 0; first < n; first += 1000) {
    const end = Math.min(first + 1000, n);
    let next = first;
    // Start twelve new conversations per second independently of the workers.
    // The real ingress rate is never slowed to wait for a model or a receipt.
    const ackMs = [];
    const producers = burst
      ? numbers.map((_, i) =>
          guarded(async () => {
            await wait(Math.max(0, start + (i * 1000) / 12 - performance.now()));
            const event = item(i);
            const at = performance.now();
            seenAt.set(i, at);
            await post(event);
            ackMs.push(performance.now() - at);
            if (i % 100 === 0) {
              await post(event);
              replays++;
            }
          }),
        )
      : [];
    const handled = await Promise.allSettled([
      ...producers,
      ...Array.from({ length: lanes }, async () => {
        while (next < end && !stop && !failures.length) {
          const i = next++;
          if (burst) {
            await producers[i];
            active++;
            peak = Math.max(peak, active);
            if (await processNext(api, ai)) work++;
            if (await deliverNext(api)) sent++;
            active--;
            continue;
          }
          await pace();
          const event = item(i);
          active++;
          peak = Math.max(peak, active);
          if (!restart) seenAt.set(i, performance.now());
          await post(event);
          if (restart) replays++;
          if (i % 100 === 0) {
            await post(event);
            replays++;
          }
          if (await processNext(api, ai)) work++;
          if (await deliverNext(api)) sent++;
          active--;
        }
      }),
    ]);
    if (burst && ackMs.length === n)
      out({
        arrivalsPerSecond: 12,
        lastArrivalMs: Math.round(Math.max(...seenAt.values()) - start),
        webhookP95Ms: Math.round(
          pct(
            ackMs.sort((a, b) => a - b),
            0.95,
          ),
        ),
        repliesOver10s: timings.filter((t) => t > 10000).length,
      });
    const err = handled.find((x) => x.status === 'rejected');
    if (err) throw err.reason;
    if (failures.length) throw failures[0];
    assert(!stop);
    while (work < end && (await processNext(api, ai))) work++;
    while (answered.size < end && (await deliverNext(api))) sent++;
    const summary = await query(
      "select count(*)::int as receipts,count(distinct chat_id)::int as users,count(*) filter(where provider_id='sent-'||substring(plan_id from 8) and status='sent' and reply_body is null)::int as matched from deliveries",
    );
    if (summary.matched !== end - first)
      out({
        summary,
        work,
        sent,
        ai: routed.size,
        delivered: answered.size,
        statuses: (await db.query('select status,count(*) from deliveries group by status')).rows,
      });
    assert.deepEqual(summary, { receipts: end - first, users: end - first, matched: end - first });
    assert.equal(work, end);
    assert.equal(routed.size, end);
    assert.equal(answered.size, end);
    if (restart) {
      for (let i = 0; i < n; i++) {
        await post(item(i));
        replays++;
      }
      assert.equal(await processNext(api, ai), false);
      assert.equal(await deliverNext(api), false);
    }
    assert.equal((await query('select count(*)::int as c from events where body is not null')).c, 0);
    verified = end;
    seenAt.clear();
    if (first === 0 || end % 2000 === 0) out(metric());
    assert(free() > 100, 'scratch database disk guard');
    if (storage) {
      const full = await sizes();
      const added = Object.fromEntries(
        Object.entries(full.bytes).map(([table, bytes]) => [table, bytes - empty.bytes[table]]),
      );
      const wal = await query('SELECT pg_wal_lsn_diff($1,$2)::bigint AS bytes', [full.lsn, empty.lsn]);
      out({
        relationGrowthBytes: added,
        totalBytes: Object.values(added).reduce((sum, v) => sum + v, 0),
        walBytes: Number(wal.bytes),
      });
    }
    // Clear only verified fixtures. Keep the global rate ledgers across batches.
    await db.query('TRUNCATE TABLE threads,events CASCADE');
  }
  const calls = await query(
    "select count(*)::int as c from bot_provider_calls where route like 'Meta POST%' and status=200",
  );
  assert.equal(calls.c, n);
  const ledger = await query(
    `SELECT count(*)::int AS admitted, count(distinct actor_key)::int AS actors,
     count(distinct chat_key)::int AS chats, count(distinct turn_key)::int AS turns FROM bot_request_budget`,
  );
  assert.deepEqual(ledger, { admitted: n, actors: n, chats: n, turns: n });
  timings.sort((a, b) => a - b);
  out({
    ...metric(),
    distinctPeers: answered.size,
    modelCalls: routed.size,
    providerReceipts: calls.c,
    ledger,
    replays,
    peak,
    latencyMs: {
      p50: pct(timings, 0.5),
      p95: pct(timings, 0.95),
      p99: pct(timings, 0.99),
      max: timings.at(-1),
    },
  });
} finally {
  try {
    await Promise.all([db?.end(), control?.end()]);
  } finally {
    if (started) run('pg_ctl', '-D', data, '-w', '-m', 'fast', 'stop');
    rmSync(tmp, { recursive: true, force: true });
    out({ cleanup: true, freeMiB: free() });
  }
}
