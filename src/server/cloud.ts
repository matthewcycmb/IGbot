import { checkFollowUp, followUpDelays, type FollowUpTarget } from './late-reply';
import { inspectWhileChoosing } from './waitlist-preview';
import { checkPendingAction } from './action-status';
import { cloudActive } from './cloud-control';
import { enforcementActive } from './enforcement';
import { db } from './db';
import { deliverNext } from './deliver';
import { Instagram } from './instagram';
import {
  checkChatUpdate,
  directoryAvailable,
  scanDelays,
  scanInbox,
  startReadWatch,
  startWatch,
} from './inbox-recovery';
import type { parseChatUpdate, parseReadHint } from '../provider';
import { maintain } from './maintenance';
import { runMonitor } from './hugo-monitor';
import type { BotAI } from './bot-ai';
import { discoverNext, processNext, type Client } from './process';
import { checkMetaRoute } from './meta-routing';
import { recoverConnection } from './recover';
import {
  claimWorkers,
  instanceWorkerLimit,
  workerStartDelay,
  refreshWorker,
  releaseWorker,
  workerLimit,
  type Lease,
} from './worker-leases';

// One interruptible wait per queue worker. A new webhook can arrive
// before the timer starts, while it is sleeping, or on a different instance.
export class CloudWake {
  pending = false;
  private resume?: () => void;
  signal() {
    this.pending = true;
    this.resume?.();
  }
  async sleep(ms: number) {
    if (this.pending) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.resume = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    this.resume = undefined;
  }
}
const lanes = new Map<CloudWake, Promise<void>>();
const canWork = async () => (await cloudActive()) && !(await enforcementActive());

export async function queuedWork() {
  return (
    await db().query<{ due: boolean | null; delay: number | null }>(`
      SELECT bool_or(due<=now()) AS due,
        ceil(extract(epoch FROM (min(due) FILTER (WHERE due>now())-now()))*1000)::int AS delay
      FROM (
        SELECT run_at AS due, 6 AS horizon FROM events WHERE body IS NOT NULL AND run_at<now()+interval '6 seconds'
        UNION ALL SELECT run_at, 6 FROM bot_direct_probes WHERE run_at<now()+interval '6 seconds'
        UNION ALL SELECT run_at, 6 FROM chat_routes WHERE NOT verified AND proof IS NOT NULL AND run_at<now()+interval '6 seconds'
        -- The previous minute's cron can wake at the requested instant instead
        -- of waiting for a slightly late invocation at the top of the minute.
        UNION ALL SELECT greatest(due_at,defer_until),
          CASE WHEN kind IN ('chat_reminder','remind','second') THEN 65 WHEN kind='nudge' THEN 46 ELSE 6 END
          FROM deliveries WHERE status='pending' AND greatest(due_at,defer_until)<now()+interval '65 seconds'
      ) pending WHERE due<now()+horizon*interval '1 second'`)
  ).rows[0];
}

// The same persisted queue powers both post-response work and scheduled
// recovery. Existing row locks and committed send claims enforce exclusivity.
export async function drainCloud(
  api: Client,
  deadline: number,
  onQuestion?: (target: FollowUpTarget) => void,
  wake = new CloudWake(),
  keepLease?: (waitMs?: number) => Promise<boolean>,
  waitForTimers = true,
  model?: BotAI,
) {
  let rechecked = false;
  for (let n = 0; Date.now() < deadline; n++) {
    if (keepLease && !(await keepLease())) return;
    if (n && n % 40 === 0 && !(await canWork())) return;
    // Only overlap a send after it has released its DB client. Forms,
    // group checks and other long transactions remain serial per lease.
    const released = Promise.withResolvers<void>();
    let refilled = false;
    const send = deliverNext(api, undefined, undefined, onQuestion, {
      waitingForReceipt: released.resolve,
      waitedForCapacity: () => {
        refilled = true;
      },
    });
    const prepare = async () => {
      await Promise.race([send, released.promise]);
      if (Date.now() >= deadline || (keepLease && !(await keepLease()))) return false;
      return processNext(api, model);
    };
    // Always settle both before releasing the lease, even on a failure.
    const [outgoing, incoming] = await Promise.allSettled([send, prepare()]);
    if (outgoing.status === 'rejected') throw outgoing.reason;
    if (incoming.status === 'rejected') throw incoming.reason;
    const delivered = outgoing.value;
    const processed = incoming.value;
    if (Date.now() >= deadline || (keepLease && !(await keepLease()))) return;
    if (processed || delivered || refilled || (await discoverNext(api))) {
      rechecked = false;
      continue;
    }
    const next = await queuedWork();
    // A task can mature between the last claim and this query. Recheck
    // once, without spinning on a blocked chat or a row claimed elsewhere.
    if (next.due && !rechecked) {
      rechecked = true;
      continue;
    }
    if (!waitForTimers || wake.pending || !next.delay || Date.now() + next.delay >= deadline) break;
    // A second instance cannot interrupt this timer. Only global slot one
    // waits. On a single-slot deployment recheck the inbox at least once a second.
    const waitMs = Math.min(next.delay + 15, workerLimit() === 1 ? 1000 : Infinity);
    if (keepLease && !(await keepLease(waitMs))) return;
    await wake.sleep(waitMs);
    if (wake.pending || !(await canWork())) break;
    rechecked = false;
  }
}

// Follow-up reads run outside the shared worker promise. The live webhook
// can wake a new worker immediately, even while an inbox read is in flight.
async function followQuestion(api: Instagram, target: FollowUpTarget, deadline: number) {
  for (const delay of followUpDelays) {
    const at = target.since + delay;
    if (at + 12000 > deadline) break;
    if (at > Date.now()) await new Promise((resolve) => setTimeout(resolve, at - Date.now()));
    if (!(await canWork())) break;
    const result = await checkFollowUp(api, target);
    if (result === 'received') {
      await wakeCloud(deadline);
      break;
    }
    if (result !== 'waiting') break;
  }
}

// Coalesce simultaneous calls on one instance. Across instances, durable SQL
// leases cap the aggregate number of lanes, including cron recovery work.
let allocating: Promise<Promise<void>[]> | undefined;
async function allocate(deadline: number) {
  const free = instanceWorkerLimit() - lanes.size;
  if (!free || Date.now() >= deadline || !(await canWork())) return [];
  const leases = await claimWorkers(free);
  return leases.map((lease) => runLane(deadline, lease));
}

export async function wakeCloud(deadline = Date.now() + 100000) {
  for (const lane of lanes.keys()) lane.signal();
  if (lanes.size >= instanceWorkerLimit()) return;
  const started = await (allocating ??= allocate(deadline).finally(() => {
    allocating = undefined;
  }));
  // Wait for every lane even if a sibling fails. An early callback return
  // lets the serverless runtime suspend unrelated in-flight work.
  const results = await Promise.allSettled(started);
  if (results.some((r) => r.status === 'rejected')) console.warn('Hugo worker interrupted, queue retained');
}

async function runLane(deadline: number, lease: Lease) {
  const wake = new CloudWake();
  const api = new Instagram(process.env.UNIPILE_API_KEY!);
  const questions = new Map<string, FollowUpTarget>();
  let refreshed = Date.now();
  let owned = true;
  async function keepLease(waitMs = 0) {
    if (Date.now() - refreshed < Math.min(30000, 70000 - waitMs)) return owned;
    refreshed = Date.now();
    owned = await refreshWorker(lease);
    return owned;
  }
  const active = (async () => {
    const delay = workerStartDelay(lease.slot);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    do {
      wake.pending = false;
      await drainCloud(api, deadline, (q) => questions.set(q.chatId, q), wake, keepLease, lease.slot === 1);
    } while (owned && wake.pending && Date.now() < deadline && (await canWork()));
  })().finally(async () => {
    lanes.delete(wake);
    await releaseWorker(lease);
  });
  lanes.set(wake, active);
  await active;
  if (!questions.size || !(await canWork())) return;
  await Promise.allSettled(
    [...questions.values()].flatMap((q) => [
      followQuestion(api, q, deadline),
      q.previewUrl && Date.now() + 15000 < deadline
        ? inspectWhileChoosing(q.chatId, q.promptId, q.previewUrl)
        : undefined,
    ]),
  );
}

// Keep provider reads outside the shared wake promise. Live messages and
// scheduled reminders must never wait for a speculative directory request.
export async function watchInbox(
  accountId: string,
  signal: string | NonNullable<ReturnType<typeof parseReadHint>>,
) {
  if (process.env.HUGO_ACCOUNT_ID !== accountId || !(await canWork())) return;
  if (typeof signal === 'string') {
    if (!(await startWatch(accountId, signal))) return;
  } else if (
    signal.accountId !== accountId ||
    !(await cloudActive()) ||
    !(await startReadWatch(accountId, signal.chatId, signal.messageId, signal.at))
  )
    return;
  const start = Date.now();
  const api = new Instagram(process.env.UNIPILE_API_KEY!);
  for (const delay of scanDelays) {
    const remaining = start + delay - Date.now();
    if (remaining < -3000) continue;
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
    if (!(await canWork()) || !(await directoryAvailable(accountId))) return;
    if (await scanInbox(api, accountId)) {
      await wakeCloud(start + 135000);
    }
  }
}

export async function chatUpdated(hint: NonNullable<ReturnType<typeof parseChatUpdate>>) {
  if (process.env.HUGO_ACCOUNT_ID !== hint.accountId) return;
  // Let a simultaneous signed message land first so it costs no extra read.
  await new Promise((resolve) => setTimeout(resolve, 75));
  if (!(await canWork())) return;
  const api = new Instagram(process.env.UNIPILE_API_KEY!);
  if (await checkChatUpdate(api, hint.accountId, hint)) await wakeCloud();
}

export async function cloudTick() {
  if (!(await cloudActive())) return false;
  const api = new Instagram(process.env.UNIPILE_API_KEY!);
  await runMonitor().catch(() => console.warn('Hugo monitoring unavailable'));
  await maintain();
  if (!(await enforcementActive())) {
    await recoverConnection(api);
    await checkMetaRoute().catch(() => console.warn('Meta route check unavailable'));
    await Promise.all([
      wakeCloud(),
      checkPendingAction(api).then(async (checked) => {
        if (checked) await wakeCloud();
      }),
    ]);
  }
  await db().query('UPDATE organizer SET worker_at=clock_timestamp() WHERE account_id=$1', [
    process.env.HUGO_ACCOUNT_ID,
  ]);
  return true;
}
