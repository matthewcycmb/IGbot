import { AsyncLocalStorage } from 'node:async_hooks';
import { allowed, controlDb, owner, transaction, type Owner, type Thread } from './db';
import { channelOwner, isMetaChat } from './meta-config';
import { MetaError } from './meta-client';
import { metaRecipient } from './meta-routing';
import { graph, recordGraphFailure } from './meta-transport';

// Serverless runtimes can freeze a worker the instant its invocation
// settles. Never leave a typing action holding the shared send lock.
// Wait only on shutdown, so the actual reply can still finish first.
const pending = new AsyncLocalStorage<Set<Promise<void>>>();
export async function withTypingDrain(run: () => Promise<void>) {
  const tasks = new Set<Promise<void>>();
  try {
    await pending.run(tasks, run);
  } finally {
    await Promise.allSettled(tasks);
  }
}

// Native actions are optional. Skip instant replies, never hold the model or
// delivery open for animation, and never translate a failed action into a DM.
export function beginMetaTyping(o: Owner, t: Thread, claim?: string) {
  if (process.env.META_TYPING_ENABLED === '0' || !isMetaChat(t.id) || !allowed(o, t)) return;
  let done = false;
  let active = false;
  let busy = false;
  let pulses = 0;
  const tasks = pending.getStore();
  function launch() {
    const task = pulse();
    if (tasks) {
      tasks.add(task);
      void task.then(
        () => tasks.delete(task),
        () => tasks.delete(task),
      );
    }
  }
  let timer = setTimeout(launch, 180);
  timer.unref();

  async function pulse() {
    if (busy || (done && !active)) return;
    busy = true;
    try {
      // The processing transaction may already have finished when this
      // asynchronous operation resumes. Never borrow its pool client.
      const target = await transaction(async (c) => {
        const org = channelOwner(await owner(c), t.id);
        if (org.account_id !== o.account_id || org.meta_dm_key !== o.meta_dm_key || org.interrupted) return;
        const {
          rows: [current],
        } = await c.query<Thread>(
          `SELECT * FROM threads WHERE id=$1
           AND NOT EXISTS (SELECT 1 FROM events WHERE stop_candidate=$1 AND body IS NOT NULL)
           AND ($2::uuid IS NULL OR EXISTS (
             SELECT 1 FROM events WHERE chat_id=$1 AND ai_claim=$2
             AND run_at>clock_timestamp() AND body IS NOT NULL))`,
          [t.id, done ? null : (claim ?? null)],
        );
        if (!current || !allowed(org, current) || current.direct_peer !== t.direct_peer) return;
        return metaRecipient(c, org, current);
      }, controlDb());
      if (!target || (done && !active)) {
        active = false;
        return;
      }
      const on = !done;
      await graph(o).typing(target.id, target.last, on, () => on !== done);
      active = on;
      if (on && !done && ++pulses < 4) {
        timer = setTimeout(launch, 8000);
        timer.unref();
      }
    } catch (error) {
      // A permission denial for this optional action does not prove that
      // the messaging token is invalid. Still respect account restrictions.
      active = false;
      if (error instanceof MetaError && error.kind === 'restriction')
        await recordGraphFailure(o, error).catch(() => console.warn('Hugo restriction check failed'));
    } finally {
      busy = false;
      if (done && active) await pulse();
    }
  }

  return () => {
    done = true;
    clearTimeout(timer);
    if (active && !busy) launch();
  };
}
