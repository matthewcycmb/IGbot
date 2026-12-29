import { randomUUID } from 'node:crypto';
import { controlDb } from './db';

// A lane can hold a job transaction while making a short independent
// admission/receipt transaction. Leave headroom for webhooks and cron.
export function workerLimit() {
  const n = Number(process.env.HUGO_MAX_WORKERS);
  return Number.isInteger(n) && n >= 1 && n <= 128 ? n : 6;
}

export type Lease = { slot: number; claim: string };
// Recovery delay is independent of the slowest model or provider operation.
// Healthy owners renew while waiting for I/O, without holding a connection.
export const leaseMs = 8000;
const renewalMs = 2000;

function heartbeat(renew: () => Promise<boolean>, onRenew?: () => void) {
  let owned = true;
  let validUntil = performance.now() + leaseMs;
  let active: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (active) return;
    const started = performance.now();
    active = renew()
      .then((renewed) => {
        if (!renewed) {
          owned = false;
          clearInterval(timer);
          return;
        }
        validUntil = started + leaseMs;
        onRenew?.();
      })
      .catch(() => {
        // A transient pool failure can recover on the next beat, but never
        // rely on an unconfirmed extension to claim additional work.
        if (performance.now() >= validUntil) {
          owned = false;
          clearInterval(timer);
        }
      })
      .finally(() => {
        active = undefined;
      });
  }, renewalMs);
  timer.unref();
  return {
    keep: async () => {
      if (active && performance.now() >= validUntil) await active;
      return owned && performance.now() < validUntil;
    },
    stop: async () => {
      clearInterval(timer);
      await active;
    },
  };
}

export function startWorkerHeartbeat(lease: Lease, onRenew?: () => void) {
  return heartbeat(() => refreshWorker(lease), onRenew);
}

// Only renewable, side-effect-free model reservations use this timer.
// Delivery and external-action claims must never be requeued on a timeout.
export function startTurnHeartbeat(id: string, claim: string) {
  return heartbeat(async () => {
    const r = await controlDb().query(
      `UPDATE events SET run_at=clock_timestamp()+$3*interval '1 millisecond'
       WHERE id=$1 AND ai_claim=$2 AND body IS NOT NULL AND run_at>clock_timestamp()`,
      [id, claim, leaseMs],
    );
    return r.rowCount === 1;
  });
}

const backlog = `(SELECT chat_id FROM events WHERE body IS NOT NULL AND run_at<=now()
       ORDER BY run_at,occurred_at LIMIT 128)
      UNION ALL
      (SELECT chat_id FROM deliveries WHERE status='pending' AND greatest(due_at,defer_until)<=now()
       ORDER BY greatest(due_at,defer_until) LIMIT 128)
      UNION ALL
      (SELECT chat_id FROM bot_direct_probes WHERE run_at<=now() LIMIT 128)`;

// A bounded sample only decides whether to keep the cron awake. Actual
// capacity is always claimed under row locks, never from this snapshot.
export async function workerDemand() {
  return (
    await controlDb().query<{ ready: number; free: number }>(
      `WITH backlog AS (${backlog})
       SELECT count(DISTINCT chat_id)::int AS ready,
         (SELECT count(*)::int FROM bot_worker_leases WHERE slot<=$1 AND expires_at<=now()) AS free
       FROM backlog`,
      [workerLimit()],
    )
  ).rows[0];
}

export async function claimWorkers(free: number): Promise<Lease[]> {
  if (!Number.isInteger(free) || free <= 0) return [];
  const limit = workerLimit();
  // Sample ready work only. A single busy chat never needs parallel model calls.
  // One lane can also check discovery jobs and wait for a near-term reminder.
  // Row claims are atomic across cold starts, webhook functions and cron.
  return (
    await controlDb().query<Lease>(
      `WITH backlog AS (${backlog}), available AS (
      SELECT slot FROM bot_worker_leases WHERE slot <= $1 AND expires_at<=now()
        ORDER BY slot LIMIT (SELECT least($2::int,greatest(1,count(DISTINCT chat_id))) FROM backlog)
        FOR UPDATE SKIP LOCKED
    )
    UPDATE bot_worker_leases l SET claim=$3, expires_at=clock_timestamp()+$4*interval '1 millisecond'
    FROM available a WHERE l.slot=a.slot RETURNING l.slot,l.claim`,
      [limit, Math.min(limit, free), randomUUID(), leaseMs],
    )
  ).rows;
}

// Expiry recovers a terminated function. A stale worker cannot extend or
// release another invocation's slot. Thread locks still protect in-flight work.
export async function refreshWorker(lease: Lease) {
  return (
    (
      await controlDb().query(
        "UPDATE bot_worker_leases SET expires_at=clock_timestamp()+$3*interval '1 millisecond' WHERE slot=$1 AND claim=$2 AND expires_at>clock_timestamp()",
        [lease.slot, lease.claim, leaseMs],
      )
    ).rowCount === 1
  );
}
export async function releaseWorker(lease: Lease) {
  await controlDb().query("UPDATE bot_worker_leases SET expires_at='-infinity' WHERE slot=$1 AND claim=$2", [
    lease.slot,
    lease.claim,
  ]);
}

// Four lanes leave headroom for ingress even if every task holds a client.
// Higher density is opt-in for a provisioned, predominantly private-DM
// workload. It does not increase pool sizes or the shared lease ceiling.
export function instanceWorkerLimit() {
  const value = Number(process.env.HUGO_INSTANCE_WORKERS);
  return Number.isInteger(value) && value >= 1 && value <= 48 ? value : 4;
}

// Phase in extra cold-start slots instead of firing a full wave of model
// and Graph requests together. Existing small deployments start immediately.
export function workerStartDelay(slot: number) {
  return instanceWorkerLimit() > 4 ? Math.max(0, slot - 4) * 24 : 0;
}
