// Run via hugo-load.mjs --full after signed admission and the encrypted payload audit.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { drainCloud } from '../src/server/cloud.ts';
import { db, controlDb } from '../src/server/db.ts';
import { metaChatId } from '../src/server/meta-config.ts';
import { metaTextLimit } from '../src/server/meta-transport.ts';
import {
  claimWorkers,
  instanceWorkerLimit,
  workerStartDelay,
  refreshWorker,
  releaseWorker,
} from '../src/server/worker-leases.ts';

// Simulate separate warm instances in one process. Each gets the application's
// own six-connection data pool and three-connection independent control pool.
async function withPools(instances, work) {
  const local = new AsyncLocalStorage();
  const pairs = [{ igbotPool: db(), igbotControl: controlDb() }];
  const names = Object.keys(pairs[0]);
  try {
    while (pairs.length < instances) {
      for (const name of names) delete globalThis[name];
      pairs.push({ igbotPool: db(), igbotControl: controlDb() });
    }
    for (const name of names)
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get: () => (local.getStore() ?? pairs[0])[name],
      });
    await work((index, fn) => local.run(pairs[index], fn));
  } finally {
    for (const name of names) {
      delete globalThis[name];
      globalThis[name] = pairs[0][name];
    }
    await Promise.all(pairs.slice(1).flatMap((pair) => Object.values(pair).map((pool) => pool.end())));
    local.disable();
  }
}

// This benchmark only paces worker dispatches. All webhook calls launch together.
// Count outstanding reservations and the preceding second of completed calls
// so the fast synthetic provider cannot cause repeated admission holds.
function pacedDispatch(limit) {
  const finished = [];
  let active = 0;
  return async (dispatch) => {
    for (;;) {
      const now = performance.now();
      while (finished.length && finished[0] + 1001 <= now) finished.shift();
      if (active + finished.length < limit) break;
      await wait(Math.max(1, Math.ceil(finished[0] + 1001 - now)));
    }
    active++;
    try {
      await dispatch();
    } finally {
      finished.push(performance.now());
      active--;
    }
  };
}

export async function drainEveryMessage({
  overload,
  sustained,
  workerLoop,
  db: pool,
  numbers,
  account,
  lanes,
  out,
  free,
  check,
  start,
  backlog,
  query,
  processOne,
  deliverOne,
  routed,
  answered,
  timings,
  percentiles,
  replay,
}) {
  assert.equal(metaTextLimit(false), 90);
  assert.equal(metaTextLimit(true), 100);
  const n = numbers.length;
  const repeat = Array.from({ length: Math.ceil(n / 100) }, (_, i) => i * 100);
  const replaySample = async () => {
    const statuses = await Promise.all(repeat.map(replay));
    assert(statuses.every((status) => status === 200));
  };
  await replaySample();
  assert.equal((await backlog()).pending, n);
  const workers = Math.min(n, lanes);
  const width = instanceWorkerLimit();
  const instances = Math.ceil(workers / width);
  const dispatch = pacedDispatch(metaTextLimit(false));
  const scans = () =>
    query(`
    SELECT seq_scan::int,seq_tup_read::bigint,idx_scan::int,autoanalyze_count::int
    FROM pg_stat_user_tables WHERE relname='events'`);
  const began = performance.now();
  // During an overload measure live eligibility without advancing either clock.
  // Stop making new claims early enough to let any in-flight dispatch settle.
  const deadline = overload ? start + 344000 : Infinity;
  let nextReport = start + 30000;
  const ageBreakdown = () =>
    query(`
    SELECT count(*) FILTER (WHERE e.body IS NOT NULL)::int AS pending,
      count(*) FILTER (WHERE e.body IS NOT NULL AND e.occurred_at<clock_timestamp()-interval '5 minutes')::int AS pending_past_cutoff,
      count(*) FILTER (WHERE e.body IS NULL AND d.status='sent')::int AS sent,
      count(*) FILTER (WHERE e.body IS NULL AND d.status IS NOT NULL AND d.status<>'sent')::int AS other_delivery,
      count(*) FILTER (WHERE e.body IS NULL AND d.status IS NULL
        AND m.recorded_at>e.occurred_at+interval '5 minutes')::int AS expired_consumed,
      count(*) FILTER (WHERE e.body IS NULL AND d.status IS NULL
        AND (m.recorded_at IS NULL OR m.recorded_at<=e.occurred_at+interval '5 minutes'))::int AS other_consumed
    FROM events e LEFT JOIN deliveries d ON d.chat_id=e.chat_id
    LEFT JOIN message_marks m ON m.chat_id=e.chat_id AND m.message_id LIKE 'source-%'`);
  let next = 0,
    completed = 0,
    idleClaims = 0,
    renewed = 0,
    leased = 0,
    aborted;
  const claimOne = async (run) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await run()) return;
      idleClaims++;
      await wait(10);
    }
    assert.fail('A worker could not claim a job');
  };
  out({
    phase: overload ? 'bounded overload' : 'draining full queue',
    workers,
    instances,
    replayedBefore: repeat.length,
    freeMiB: free(),
  });
  await withPools(instances, async (inInstance) => {
    // Pools are already bound to the scratch cluster. Use only fake flags
    // during the drain to exercise the real periodic cloud readiness check.
    const before = process.env;
    if (workerLoop) {
      await pool.query('UPDATE bot_cloud_control SET enabled=true');
      process.env = {
        ...before,
        HUGO_CLOUD: '1',
        HUGO_ACCOUNT_ID: 'uni',
        BOT_EXCLUDED_USER: 'excluded',
        OPENAI_API_KEY: 'fake',
        UNIPILE_API_KEY: 'fake',
        UNIPILE_WEBHOOK_SECRET: 'fake',
      };
    }
    try {
      const groups = await Promise.all(
        Array.from({ length: instances }, (_, i) =>
          inInstance(i, () => claimWorkers(Math.min(width, workers - width * i))),
        ),
      );
      assert.equal(new Set(groups.flat().map((lease) => lease.slot)).size, workers);
      const jobs = groups.flatMap((leases, i) =>
        leases.map((lease) =>
          inInstance(i, async () => {
            leased++;
            let heartbeat = performance.now();
            try {
              const delay = workerStartDelay(lease.slot);
              if (delay) await wait(delay);
              if (workerLoop) {
                // Give the overload measurement extra time to account for
                // expired messages without changing the five-minute cutoff.
                const keep = async () => {
                  if (aborted) return false;
                  check();
                  if (performance.now() - heartbeat >= 30000) {
                    assert(await refreshWorker(lease), 'Worker lease expired');
                    heartbeat = performance.now();
                    renewed++;
                  }
                  if (performance.now() >= nextReport) {
                    nextReport += 30000;
                    out({
                      phase: 'worker sample',
                      elapsedMs: Math.round(performance.now() - start),
                      modelCalls: routed.size,
                      providerCalls: answered.size,
                      freeMiB: free(),
                      counts: await ageBreakdown(),
                    });
                  }
                  return true;
                };
                await drainCloud(
                  workerLoop.api,
                  Date.now() + (overload ? Math.max(0, deadline - performance.now()) : 305000),
                  undefined,
                  undefined,
                  keep,
                  false,
                  workerLoop.ai,
                );
                return;
              }
              while (!aborted && performance.now() < deadline && next++ < n) {
                check();
                if (performance.now() - heartbeat >= 30000) {
                  assert(await refreshWorker(lease), 'Worker lease expired');
                  heartbeat = performance.now();
                  renewed++;
                }
                await claimOne(processOne);
                if (overload) {
                  // Late questions produce no delivery. Keep servicing other queued work.
                  if (!(await deliverOne())) idleClaims++;
                  if (performance.now() >= nextReport) {
                    nextReport += 30000;
                    out({
                      phase: 'overload sample',
                      elapsedMs: Math.round(performance.now() - start),
                      modelCalls: routed.size,
                      providerCalls: answered.size,
                      freeMiB: free(),
                      counts: await ageBreakdown(),
                    });
                  }
                } else if (sustained) await claimOne(deliverOne);
                else await dispatch(() => claimOne(deliverOne));
                completed++;
                if (!overload && completed % 1000 === 0)
                  out({
                    completed,
                    elapsedMs: Math.round(performance.now() - start),
                    modelCalls: routed.size,
                    providerCalls: answered.size,
                    freeMiB: free(),
                    eventScans: await scans(),
                  });
              }
            } catch (error) {
              aborted ??= error;
            } finally {
              await releaseWorker(lease);
            }
          }),
        ),
      );
      const outcomes = await Promise.allSettled(jobs);
      if (aborted) throw aborted;
      for (const result of outcomes) if (result.status === 'rejected') throw result.reason;
    } finally {
      process.env = before;
    }
  });
  const end = performance.now();
  check();
  if (!overload) await replaySample();
  const remaining = await backlog();
  const leases = await query(`
    SELECT (SELECT count(*) FROM events WHERE ai_claim IS NOT NULL)::int AS active_ai,
      (SELECT count(*) FROM bot_worker_leases WHERE expires_at>now())::int AS active_workers`);
  const ledger = await query(`
    SELECT count(*)::int AS admitted,count(distinct actor_key)::int AS actors,
      count(distinct chat_key)::int AS chats,count(distinct turn_key)::int AS turns
    FROM bot_request_budget`);
  const rate = await query(`
    WITH requests AS (
      SELECT started_at,status,held,reminder,completed_at,route LIKE '%(typing)' AS typing
      FROM bot_provider_calls WHERE route LIKE 'Meta POST%'
    ), windows AS (
      SELECT count(*) OVER (ORDER BY started_at RANGE BETWEEN INTERVAL '999999 microseconds' PRECEDING AND CURRENT ROW) AS used
      FROM requests WHERE NOT held
    )
    SELECT count(*) FILTER(WHERE held AND NOT typing)::int AS holds,
           count(*) FILTER(WHERE typing AND held)::int AS typingShed,
           count(*) FILTER(WHERE typing AND NOT held)::int AS typingSent,
           count(*) FILTER(WHERE NOT held AND status=200 AND completed_at IS NOT NULL AND NOT reminder AND NOT typing)::int AS successes,
           count(*) FILTER(WHERE NOT held AND status IS DISTINCT FROM 200)::int AS failures,
           (SELECT max(used)::int FROM windows) AS peak
    FROM requests`);
  const receipts = (
    await pool.query("SELECT chat_id,plan_id,provider_id FROM deliveries WHERE status='sent'")
  ).rows;
  const recipients = new Set();
  for (const row of receipts) {
    const i = Number(row.plan_id.slice(7));
    assert.equal(row.plan_id, 'source-' + i);
    assert.equal(row.provider_id, 'sent-' + i);
    assert.equal(row.chat_id, metaChatId(account, numbers[i]));
    assert(!recipients.has(i), 'Duplicate receipt');
    recipients.add(i);
  }
  const counts = overload ? await ageBreakdown() : undefined;
  const expiry =
    overload && workerLoop
      ? await query(`SELECT count(*) FILTER (WHERE stage='inbox_expired')::int AS inbox,
      count(*) FILTER (WHERE stage='inference_expired')::int AS inference FROM bot_latency`)
      : undefined;
  out({
    phase: overload ? 'overload outcomes' : 'full delivery audit',
    counts,
    unanswered: n - recipients.size,
    ...(overload && {
      processed: workerLoop ? n - remaining.pending : completed,
      expiry,
      reachedDeadline: end >= deadline,
    }),
    users: n,
    leased,
    renewed,
    idleClaims,
    replayedBefore: repeat.length,
    replayedAfter: overload ? 0 : repeat.length,
    distinctMatchingReceipts: recipients.size,
    modelCalls: routed.size,
    graphCalls: answered.size,
    remaining,
    leases,
    ledger,
    rate,
    arrivalToMockReceiptMs: percentiles(timings),
    serviceMs: end - began,
    elapsedMs: end - start,
    repliesPerSecond: (recipients.size * 1000) / (end - began),
    peakRssMiB: Math.ceil(process.resourceUsage().maxRSS / 1024),
    freeMiB: free(),
  });
  if (overload) {
    // Successful measurement is different from answering all users.
    assert.equal(
      counts.sent + counts.expired_consumed + counts.pending + counts.other_delivery + counts.other_consumed,
      n,
    );
    assert.equal(counts.sent, recipients.size);
    assert.equal(counts.sent, remaining.matched);
    assert.equal(counts.sent, rate.successes);
    assert.equal(counts.sent, timings.length);
    assert.equal(counts.pending, remaining.pending);
    if (workerLoop) {
      assert.equal(leased, workers);
      assert.equal(answered.size, recipients.size);
      assert.equal(rate.failures, 0);
      assert.equal(leases.active_ai, 0);
    }
    assert.equal(leases.active_workers, 0);
    assert.equal(ledger.turns, ledger.admitted);
    assert.equal(ledger.actors, ledger.admitted);
    assert(rate.peak <= 90);
    return;
  }
  if (!workerLoop) assert.equal(completed, n);
  assert.equal(leased, workers);
  assert.equal(recipients.size, n);
  assert.equal(routed.size, n);
  assert.equal(answered.size, n);
  assert.equal(timings.length, n);
  assert.deepEqual(leases, { active_ai: 0, active_workers: 0 });
  assert.deepEqual(remaining, { pending: 0, retried: 0, deliveries: n, matched: n, turns: n });
  assert.deepEqual(ledger, { admitted: n, actors: n, chats: n, turns: n });
  if (!sustained) assert.equal(rate.holds, 0);
  assert.equal(rate.failures, 0);
  assert.equal(rate.successes, n);
  assert(rate.peak <= 90);
}
