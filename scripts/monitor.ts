// Run with the dedicated bot service's environment. No dotenv fallback.
import { db } from '../src/server/db';
import { runMonitor } from '../src/server/hugo-monitor';

try {
  const state = await runMonitor();
  console.log(JSON.stringify({ service: 'hugo', ready: state.ready, warningCount: state.alerts.length }));
  if (!state.ready) process.exitCode = 1;
} catch {
  console.error(JSON.stringify({ service: 'hugo', level: 'error', code: 'monitor_failed' }));
  process.exitCode = 1;
} finally {
  if (process.env.DATABASE_URL && process.env.APPROVED_SCOPE === 'bot') await db().end();
}
