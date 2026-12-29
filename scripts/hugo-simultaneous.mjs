// Invoked by hugo-load.mjs after the temporary cluster and isolated providers are ready.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { mac, open, seal } from '../src/server/config.ts';
import { metaChatId } from '../src/server/meta-config.ts';
import { claimWorkers, releaseWorker, startWorkerHeartbeat } from '../src/server/worker-leases.ts';

function percentiles(values) {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const at = (fraction) => Number(sorted[Math.ceil(fraction * values.length) - 1].toFixed(2));
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}

// Count failures at their source. The route intentionally hides transient errors behind HTTP 503.
function observePool(pool) {
  const original = pool.connect;
  const counts = { maxWaiting: 0, timeouts: 0, otherErrors: 0 };
  function count(error) {
    if (/timeout/i.test(error.message)) counts.timeouts++;
    else counts.otherErrors++;
  }
  pool.connect = function (callback) {
    const result = original.call(
      this,
      callback &&
        ((error, ...args) => {
          if (error) count(error);
          callback(error, ...args);
        }),
    );
    counts.maxWaiting = Math.max(counts.maxWaiting, this.waitingCount);
    if (!callback)
      return result.catch((error) => {
        count(error);
        throw error;
      });
    return result;
  };
  return {
    counts,
    reset: () => {
      pool.connect = original;
    },
  };
}

export async function simultaneousDMs({
  db,
  returning,
  full,
  overload,
  sustained,
  workerLoop,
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
  processOne,
  deliverOne,
  check,
}) {
  if (returning) {
    // Existing approved DMs with a previous inbound window, but no retained history.
    for (let from = 0; from < numbers.length; from += 500) {
      const ids = numbers.slice(from, from + 500);
      const chats = ids.map((id) => metaChatId(account, id));
      await db.query(
        `
        WITH added AS (
          INSERT INTO threads(id,name,is_group,selected,bot_approved,direct_peer,started_at,synced,sync_after,meta_recipient)
          SELECT chat,'Direct message',false,true,true,peer,o.meta_dm_since,true,NULL,recipient
          FROM unnest($1::text[],$2::text[],$3::bytea[]) q(chat,peer,recipient) CROSS JOIN organizer o
          RETURNING id
        )
        INSERT INTO bot_meta_windows(chat_id,inbound_at) SELECT id,clock_timestamp() FROM added`,
        [
          chats,
          ids.map((id, i) => mac('participant', JSON.stringify([chats[i], id]))),
          ids.map((id, i) => seal(chats[i], id)),
        ],
      );
    }
    check();
  }
  const pool = observePool(db);
  const statuses = {},
    all = [],
    ack = [],
    refused = [],
    expected = new Map();
  const timestamp = Date.now(),
    start = performance.now();
  // All calls begin before yielding to any webhook or worker. Keep message timestamps identical.
  const submissions = numbers.map(async (id, i) => {
    const at = performance.now();
    seenAt.set(i, at);
    const status = await request({ ...item(i), timestamp });
    const elapsed = performance.now() - at;
    all.push(elapsed);
    statuses[status] = (statuses[status] ?? 0) + 1;
    if (status === 200) {
      ack.push(elapsed);
      expected.set(metaChatId(account, id), i);
    } else {
      refused.push(elapsed);
    }
  });
  const launchMs = performance.now() - start;
  assert.equal(all.length, 0);
  await Promise.all(submissions);
  const ingressMs = performance.now() - start;
  pool.reset();
  check();
  const query = async (sql) => (await db.query(sql)).rows[0];
  const backlog = async () =>
    query(`
    SELECT count(*) FILTER (WHERE body IS NOT NULL)::int AS pending,
      count(*) FILTER (WHERE retries>0)::int AS retried,
      (SELECT count(*)::int FROM deliveries) AS deliveries,
      (SELECT count(*)::int FROM deliveries WHERE status='sent' AND reply_body IS NULL
         AND provider_id='sent-'||substring(plan_id from 8)) AS matched,
      (SELECT count(distinct turn_key)::int FROM bot_request_budget) AS turns
    FROM events`);
  const initial = await backlog();
  out({
    phase: 'simultaneous signed ingress',
    existingThreads: returning,
    launched: submissions.length,
    launchMs,
    ingressMs,
    statuses,
    poolSize: db.options.max,
    poolTimeoutMs: db.options.connectionTimeoutMillis,
    ...pool.counts,
    responseMs: percentiles(all),
    acceptedMs: percentiles(ack),
    refusedMs: percentiles(refused),
    over5Seconds: all.filter((t) => t > 5000).length,
    initial,
    freeMiB: free(),
    peakRssMiB: Math.ceil(process.resourceUsage().maxRSS / 1024),
  });
  assert.equal(expected.size, ack.length);
  assert.deepEqual(initial, { pending: ack.length, retried: 0, deliveries: 0, matched: 0, turns: 0 });
  const queued = await db.query(`
    SELECT e.chat_id,e.body,t.meta_recipient
    FROM events e JOIN threads t ON t.id=e.chat_id JOIN bot_meta_windows w ON w.chat_id=e.chat_id
    WHERE e.body IS NOT NULL AND t.bot_approved AND NOT t.is_group`);
  for (const row of queued.rows) {
    const i = expected.get(row.chat_id);
    assert(expected.delete(row.chat_id), 'Unexpected queued chat or duplicate');
    const { message } = open(row.chat_id, row.body);
    assert.equal(open(row.chat_id, row.meta_recipient), numbers[i]);
    assert.equal(message.senderId, numbers[i]);
    assert.equal(message.chatId, row.chat_id);
    assert.equal(message.id, 'source-' + i);
    assert.equal(message.text, item(i).message.text);
    assert.equal(Date.parse(message.at), timestamp);
  }
  assert.equal(expected.size, 0, 'A successful webhook was lost');
  out({ phase: 'persisted payload audit', verified: queued.rowCount });
  if (full) {
    assert.equal(ack.length, numbers.length, 'Some simultaneous requests were refused');
    const { drainEveryMessage } = await import('./hugo-full-delivery.mjs');
    return drainEveryMessage({
      overload,
      sustained,
      workerLoop,
      db,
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
      replay: (i) => request({ ...item(i), timestamp }),
    });
  }
  if (!ack.length) return;

  // Drain at most six waves, with actual Postgres leases and the usual four-lane instance cap.
  const workers = Math.min(ack.length, lanes);
  const count = Math.min(ack.length, lanes * 6);
  const leases = (
    await Promise.all(
      Array.from({ length: Math.ceil(workers / 4) }, (_, i) => claimWorkers(Math.min(4, workers - i * 4))),
    )
  ).flat();
  assert.equal(leases.length, workers);
  const began = performance.now();
  let next = 0;
  const results = await Promise.allSettled(
    leases.map(async (lease) => {
      const heartbeat = startWorkerHeartbeat(lease);
      try {
        while (next++ < count) {
          check();
          assert(await heartbeat.keep(), 'Worker lease expired');
          assert(await processOne());
          assert(await deliverOne());
        }
      } finally {
        await heartbeat.stop();
        await releaseWorker(lease);
      }
    }),
  );
  const elapsed = performance.now() - began;
  check();
  for (const r of results) if (r.status === 'rejected') throw r.reason;
  const remaining = await backlog();
  assert.equal(routed.size, count);
  assert.equal(answered.size, count);
  assert.equal(timings.length, count);
  assert.deepEqual(remaining, {
    pending: ack.length - count,
    retried: 0,
    deliveries: count,
    matched: count,
    turns: count,
  });
  out({
    phase: 'bounded real-time service sample',
    activeLeases: leases.length,
    receipts: count,
    serviceMs: elapsed,
    repliesPerSecond: (count * 1000) / elapsed,
    arrivalToMockReceiptMs: percentiles(timings),
    remaining,
    projectedSecondsIfEveryTurnStayedEligible: (numbers.length * elapsed) / count / 1000,
    freeMiB: free(),
  });
  if (!remaining.pending) return;

  // Isolate this behavior check from all real-time measurements. Advance only the JS clock.
  mock.timers.enable({ apis: ['Date'], now: timestamp + 301000 });
  try {
    assert(await processOne());
  } finally {
    mock.timers.reset();
  }
  check();
  const late = await backlog();
  out({ phase: 'simulated age 301 seconds', additionalModelCalls: routed.size - count, late });
  assert.deepEqual(late, { ...remaining, pending: remaining.pending - 1 });
  assert.equal(routed.size, count);
}
