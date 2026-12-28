// Stay in the foreground. Restart the pair only after both child processes
// have closed. A normal signal to the launcher always ends supervision.
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const sleep = (ms, signal) =>
  delay(ms, undefined, { signal }).catch((error) => {
    if (!signal.aborted) throw error;
  });

export async function superviseBot({
  start,
  listener,
  signal,
  wait = sleep,
  now = Date.now,
  warn = console.warn,
}) {
  let failures = 0;
  while (!signal.aborted) {
    if (listener() !== undefined) {
      warn('Hugo dashboard port is already in use. No new worker started.');
      return 1;
    }
    const ended = new AbortController();
    const stop = () => ended.abort();
    const done = AbortSignal.any([signal, ended.signal]);
    const children = [];
    const launch = (name) => {
      const child = start(name);
      child.on('error', stop);
      child.once('exit', stop);
      // A failed spawn may emit error and close without an exit event.
      const closed = new Promise((resolve) => child.once('close', resolve));
      children.push({ child, closed });
      return child;
    };
    let runningSince;
    try {
      const web = launch('web');
      // A successful preflight alone cannot exclude two competing launchers.
      // Only the child that actually bound 3375 gets its own worker.
      for (let i = 0; i < 60 && !done.aborted; i++) {
        const owner = listener();
        if (owner !== undefined) {
          if (web.pid !== owner) break;
          launch('worker');
          runningSince = now();
          if (!done.aborted) await once(done, 'abort');
          break;
        }
        await wait(250, done);
      }
    } catch {
      // Neither startup errors nor command arguments belong in the log.
    } finally {
      if (runningSince !== undefined && now() - runningSince >= 60_000) failures = 0;
      stop();
      for (const { child } of children) {
        if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      }
      await Promise.all(children.map(({ closed }) => closed));
    }
    if (signal.aborted) break;
    if (failures >= 5) {
      warn('Hugo stopped after repeated failures. Check the pilot before starting it again.');
      return 1;
    }
    const seconds = 2 ** failures++;
    warn('Hugo stopped unexpectedly. Restarting in ' + seconds + 's.');
    await wait(seconds * 1000, signal);
  }
  return 0;
}
