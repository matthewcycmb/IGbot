import { recoverConfirmations } from './booking-receipts';
import { checkFollowUp, followUpDelays, type FollowUpTarget } from './late-reply';
import { inspectWhileChoosing } from './waitlist-preview';
import { checkPendingAction } from './action-status';
import { phoneEnabled, processCall } from './concierge-jobs';
import { cloudActive, inCloud } from './cloud-control';
import { origin } from './config';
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
import { withTypingDrain } from './meta-typing';
import { recoverConnection } from './recover';
import {
  claimWorkers,
  instanceWorkerLimit,
  workerDemand,
  workerStartDelay,
  startWorkerHeartbeat,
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
        SELECT run_at AS due, CASE WHEN ai_claim IS NOT NULL THEN 65 ELSE 6 END AS horizon
          FROM events WHERE body IS NOT NULL AND run_at<now()+interval '65 seconds'
        UNION ALL SELECT due_at, 12 FROM bot_concierge_calls WHERE payload IS NOT NULL AND due_at<now()+interval '12 seconds'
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
export function drainCloud(...args: Parameters<typeof drainQueue>) {
  return withTypingDrain(() => drainQueue(...args));
}

// Slot one also owns timers. Give a due dial or receipt poll a turn even
// when every pass found a DM. Idle lanes still reconcile outstanding calls
// after a shutdown. Keep each pass within the same renewable worker lease.
export function callQueuePoller(
  timerLane: boolean,
  run: () => Promise<boolean> = processCall,
  enabled = () => phoneEnabled(),
) {
  let nextCheck = Date.now() + 2000;
  return (busy: boolean) => {
    if (busy && (!timerLane || Date.now() < nextCheck)) return false;
    nextCheck = Date.now() + 2000;
    if (busy && !enabled()) return false;
    return run();
  };
}

async function drainQueue(
  api: Client,
  deadline: number,
  onQuestion?: (target: FollowUpTarget) => void,
  wake = new CloudWake(),
  keepLease?: (waitMs?: number) => Promise<boolean>,
  waitForTimers = true,
  model?: BotAI,
) {
  let rechecked = false;
  const pollCalls = callQueuePoller(waitForTimers);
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
    const busy = processed || delivered || refilled;
    const called = await pollCalls(busy);
    if (busy || called || (await discoverNext(api))) {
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
  if (free <= 0 || Date.now() >= deadline || !(await canWork())) return [];
  const leases = await claimWorkers(free);
  return leases.map((lease) => runLane(deadline, lease));
}

async function startLanes(deadline: number) {
  if (lanes.size >= instanceWorkerLimit()) return [];
  return (allocating ??= allocate(deadline).finally(() => {
    allocating = undefined;
  }));
}
async function settleLanes(started: Promise<void>[]) {
  // Wait for every lane even if a sibling fails. An early callback return
  // lets the serverless runtime suspend unrelated in-flight work.
  const results = await Promise.allSettled(started);
  const interrupted = results.some((r) => r.status === 'rejected');
  if (interrupted) console.warn('Hugo worker interrupted, queue retained');
  return interrupted;
}

export async function wakeCloud(deadline = Date.now() + 100000) {
  for (const lane of lanes.keys()) lane.signal();
  if (await settleLanes(await startLanes(deadline))) {
    // A failed model finalization can leave its encrypted input reserved.
    // Give the queue one supervised restart within this invocation's budget.
    if (Date.now() < deadline && (await canWork())) await recoverWorkers(deadline);
  }
}

const production = 'hugo-instagram.vercel.app';
export function workerDeployment() {
  if (
    inCloud() &&
    process.env.NODE_ENV === 'production' &&
    process.env.VERCEL === '1' &&
    process.env.VERCEL_ENV === 'production' &&
    process.env.VERCEL_PROJECT_PRODUCTION_URL === production &&
    origin() === 'https://' + production
  )
    return process.env.VERCEL_DEPLOYMENT_ID;
}

// Only the authenticated minute tick can invite sibling invocations. A POST
// never runs maintenance, relays another request or carries conversation data.
async function requestWorker() {
  const deployment = workerDeployment();
  const secret = process.env.CRON_SECRET;
  if (!deployment || !secret || secret.length < 32) return;
  try {
    const response = await fetch('https://' + production + '/api/hugo-run', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'x-hugo-deployment': deployment },
      signal: AbortSignal.timeout(4000),
      redirect: 'error',
      cache: 'no-store',
    });
    if (response.status === 202) return;
  } catch {
    // A later tick can recover any remaining work. Never retry this request.
  }
  console.warn('Hugo worker wake unavailable');
}

// The cron runs every minute. A webhook worker can be near its deadline
// when the tick arrives. Recheck while work is queued so a released or
// expired lease can be replaced without waiting another minute.
export async function recoverWorkers(deadline: number, primary = false) {
  const running: Promise<unknown>[] = [];
  const width = instanceWorkerLimit();
  let remaining = primary ? Math.min(2, Math.ceil(workerLimit() / width) - 1) : 0;
  for (const lane of lanes.keys()) lane.signal();
  try {
    running.push(settleLanes(await startLanes(deadline)));
    while (Date.now() + 2000 < deadline && (await canWork())) {
      const demand = await workerDemand();
      if (!demand.ready) {
        // A crash can strand the timer slot and a future AI reservation
        // even when all other worker slots are free. Watch it from cron.
        if (!primary) break;
        const { delay } = await queuedWork();
        if (!delay || Date.now() + delay + 2000 >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, delay + 15));
        continue;
      }
      const spare = Math.max(0, demand.free - (width - lanes.size));
      const extra = Math.min(remaining, Math.ceil(spare / width), Math.ceil(demand.ready / width) - 1);
      for (let i = 0; i < extra; i++) running.push(requestWorker());
      remaining -= extra;
      if (demand.free && lanes.size < width) running.push(settleLanes(await startLanes(deadline)));
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  } finally {
    await Promise.all(running);
  }
}

async function runLane(deadline: number, lease: Lease) {
  const wake = new CloudWake();
  const api = new Instagram(process.env.UNIPILE_API_KEY!);
  const questions = new Map<string, FollowUpTarget>();
  const heartbeat = startWorkerHeartbeat(lease);
  const active = (async () => {
    const delay = workerStartDelay(lease.slot);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    do {
      wake.pending = false;
      await drainCloud(
        api,
        deadline,
        (q) => questions.set(q.chatId, q),
        wake,
        heartbeat.keep,
        lease.slot === 1,
      );
    } while (wake.pending && Date.now() < deadline && (await heartbeat.keep()) && (await canWork()));
  })().finally(async () => {
    await heartbeat.stop();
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
  // Reserve the remainder of the 180s route for settling in-flight work.
  const deadline = Date.now() + 100000;
  if (!(await cloudActive())) return false;
  const api = new Instagram(process.env.UNIPILE_API_KEY!);
  await runMonitor().catch(() => console.warn('Hugo monitoring unavailable'));
  await maintain();
  if (!(await enforcementActive())) {
    await recoverConnection(api);
    await checkMetaRoute().catch(() => console.warn('Meta route check unavailable'));
    await Promise.all([
      recoverWorkers(deadline, true),
      recoverConfirmations().catch(() => console.warn('Hugo confirmation recovery unavailable')),
      processCall().then(async (done) => {
        if (done) await wakeCloud(deadline);
      }),
      checkPendingAction(api).then(async (checked) => {
        if (checked) await wakeCloud(deadline);
      }),
    ]);
  }
  await db().query('UPDATE organizer SET worker_at=clock_timestamp() WHERE account_id=$1', [
    process.env.HUGO_ACCOUNT_ID,
  ]);
  return true;
}
