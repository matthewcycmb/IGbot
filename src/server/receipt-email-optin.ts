import { randomInt } from 'node:crypto';
import type { PoolClient } from 'pg';
import { equal, mac, open, seal, token } from './config';
import { verifiedReceiptEmail, type Preferences } from './personal-setup';
import { reserveReceiptMail } from './receipt-mail-limits';

// These calls run while the signed-in actor's setup session is locked.
// Only the short-lived, sealed verification record crosses transactions.
// Email delivery runs outside the lock. Existing expiry cleanup reaps records.
type Challenge = { nonce: string; proof?: string; failures: number };
type Ticket = { nonce: string; code: string };
const challengeKey = (browser: string, profile: Preferences) =>
  mac('receipt-email-check', JSON.stringify([browser, profile.revision, profile.email]));

async function read<T>(c: PoolClient, key: string): Promise<T | undefined> {
  const { rows } = await c.query<{ payload: Buffer }>(
    'SELECT payload FROM bot_live_handoffs WHERE token_key=$1 AND expires_at>clock_timestamp() FOR UPDATE',
    [key],
  );
  if (rows[0]) return open<T>('receipt-email:' + key, rows[0].payload);
}

async function create(c: PoolClient, key: string, value: unknown, minutes: number) {
  await c.query(
    `INSERT INTO bot_live_handoffs(token_key,payload,expires_at)
      VALUES($1,$2,clock_timestamp()+$3*interval '1 minute')
      ON CONFLICT(token_key) DO UPDATE SET payload=excluded.payload,expires_at=excluded.expires_at`,
    [key, seal('receipt-email:' + key, value), minutes],
  );
}

async function update(c: PoolClient, key: string, challenge: Challenge) {
  // Never extend the verification deadline after a bad guess.
  const result = await c.query(
    'UPDATE bot_live_handoffs SET payload=$2 WHERE token_key=$1 AND expires_at>clock_timestamp()',
    [key, seal('receipt-email:' + key, challenge)],
  );
  return result.rowCount === 1;
}

export async function pendingReceiptCode(c: PoolClient, browser: string, profile: Preferences) {
  return !!(await read<Challenge>(c, challengeKey(browser, profile)))?.proof;
}

export async function beginReceiptCode(
  c: PoolClient,
  actor: string,
  browser: string,
  profile: Preferences,
): Promise<Ticket | undefined> {
  if (!profile.email || verifiedReceiptEmail(profile)) return;
  // The actor budget survives closing setup, changing the email and deleting
  // the profile. The outbound transport enforces separate recipient limits.
  const quota = mac('receipt-email-budget', actor);
  const now = Date.now();
  const history = ((await read<number[]>(c, quota)) ?? []).filter((at) => now - at < 3_600_000);
  if (history.length >= 5 || history.some((at) => now - at < 60_000)) return;
  if (!(await reserveReceiptMail(c, profile.email, 'code'))) return;
  await create(c, quota, [...history, now], 60);
  const nonce = token();
  await create(c, challengeKey(browser, profile), { nonce, failures: 0 }, 10);
  return { nonce, code: randomInt(1_000_000).toString().padStart(6, '0') };
}

export async function deliveredReceiptCode(
  c: PoolClient,
  browser: string,
  profile: Preferences,
  ticket: Ticket,
) {
  const key = challengeKey(browser, profile);
  const current = await read<Challenge>(c, key);
  if (!current || current.proof || current.nonce !== ticket.nonce) return false;
  const proof = mac('receipt-email-proof', JSON.stringify([key, current.nonce, ticket.code]));
  return update(c, key, { ...current, proof });
}

export async function consumeReceiptCode(c: PoolClient, browser: string, profile: Preferences, code: string) {
  const key = challengeKey(browser, profile);
  const current = await read<Challenge>(c, key);
  if (!current?.proof || current.failures >= 5) return false;
  const ok = equal(current.proof, mac('receipt-email-proof', JSON.stringify([key, current.nonce, code])));
  if (!ok && ++current.failures < 5) {
    await update(c, key, current);
    return false;
  }
  const result = await c.query(
    'DELETE FROM bot_live_handoffs WHERE token_key=$1 AND expires_at>clock_timestamp()',
    [key],
  );
  return ok && result.rowCount === 1;
}
