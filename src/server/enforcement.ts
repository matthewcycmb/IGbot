import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { scope } from './config';
import { controlDb } from './db';

type Reason = 'provider_limit' | 'restriction' | 'challenge' | 'warning' | 'account_locked';

// Commit independently of the worker that observed the restriction. That worker
// may still hold the organizer or roll back after a failed provider request.
export async function enforcePause(accountId: string, reason: Reason, pool: Pool = controlDb()) {
  if (scope() !== 'bot' || !accountId) return;
  await pool.query(
    `INSERT INTO bot_enforcement (incident,reason)
      SELECT $1,$2 FROM organizer WHERE account_id=$3
      ON CONFLICT (singleton) DO UPDATE SET incident=excluded.incident,
        reason=excluded.reason,detected_at=clock_timestamp()`,
    [randomUUID(), reason, accountId],
  );
}
export async function enforcementActive(pool: Pool = controlDb()): Promise<boolean> {
  return scope() === 'bot' && !!(await pool.query('SELECT 1 FROM bot_enforcement')).rowCount;
}
export async function enforcementStatus() {
  const row = (
    await controlDb().query<{ incident: string; reason: Reason; detected_at: Date }>(
      'SELECT incident,reason,detected_at FROM bot_enforcement',
    )
  ).rows[0];
  if (row) return { incident: row.incident, reason: row.reason, detectedAt: row.detected_at.toISOString() };
}
