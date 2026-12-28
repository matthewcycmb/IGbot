import { enforcementActive } from '../src/server/enforcement';
import { maintain } from '../src/server/maintenance';
import { runMonitor } from '../src/server/hugo-monitor';
import { checkPendingAction } from '../src/server/action-status';
import { closeWebPool } from '../src/server/computer-chrome';
import { warmWalkingMap } from '../src/server/hugo-routes';
import { setTimeout as wait } from 'node:timers/promises';
import { Instagram } from '../src/server/instagram';
import { ready, scope } from '../src/server/config';
import { configureDirectMessages, db, transaction } from '../src/server/db';
import { discoverNext, processNext, syncNext } from '../src/server/process';
import { deliverNext } from '../src/server/deliver';
import { syncGoogleNext } from '../src/server/google';
import { checkMetaRoute } from '../src/server/meta-routing';
import { recoverConnection } from '../src/server/recover';

let stopping = false;
let checking: Promise<void> | undefined;
process.on('SIGTERM', () => {
  stopping = true;
});
process.on('SIGINT', () => {
  stopping = true;
});

async function run() {
  if (!ready()) {
    console.log(
      'Live worker disabled. Check the approved scope, HTTPS origin, database and provider configuration.',
    );
    process.exitCode = 1;
    return;
  }
  if (scope() === 'bot') {
    await transaction(configureDirectMessages);
    // Warm public street geometry only. No messages, neighbourhoods or users.
    void warmWalkingMap().catch(() => {});
  }
  const api = new Instagram(process.env.UNIPILE_API_KEY!);
  console.log(scope() === 'bot' ? 'Hugo worker started.' : 'Organizer worker started.');
  let lastHealth = 0,
    lastMaintenance = 0,
    lastSync = 0,
    lastCalendar = 0,
    lastStatus = 0;
  async function consume(primary: boolean) {
    while (!stopping) {
      try {
        if (primary && Date.now() - lastMaintenance > 60000) {
          await maintain();
          if (scope() === 'bot') await runMonitor().catch(() => console.warn('Hugo health check failed.'));
          lastMaintenance = Date.now();
        }
        if (primary && Date.now() - lastHealth > 10000) {
          await db().query('UPDATE organizer SET worker_at=now()');
          lastHealth = Date.now();
          await recoverConnection(api);
          await checkMetaRoute().catch(() => console.warn('Meta route check unavailable'));
        }
        if (scope() === 'bot' && (await enforcementActive())) {
          await wait(1000);
          continue;
        }
        // Keep a slow supplier lookup off the Instagram reply path.
        if (primary && scope() === 'bot' && !checking && Date.now() - lastStatus > 5000) {
          lastStatus = Date.now();
          checking = checkPendingAction(api)
            .then(
              () => {},
              () => console.warn('Status lookup unavailable.'),
            )
            .finally(() => {
              checking = undefined;
            });
        }
        const processed = await processNext(api);
        const delivered = await deliverNext(api);
        if (scope() !== 'bot' && Date.now() - lastCalendar > 5000) {
          lastCalendar = Date.now();
          await syncGoogleNext();
        }
        if (processed || delivered) continue;
        if (primary && Date.now() - lastSync > 1500) {
          await discoverNext(api);
          await syncNext(api);
          lastSync = Date.now();
        }
        await wait(scope() === 'bot' ? 100 : 450);
      } catch {
        console.error('Worker task failed. Retrying queued work in 5 seconds.');
        await wait(5000);
      }
    }
  }
  await Promise.all(Array.from({ length: scope() === 'bot' ? 3 : 1 }, (_, i) => consume(i === 0)));
}
try {
  await run();
} finally {
  await checking;
  await closeWebPool();
  await db().end();
}
