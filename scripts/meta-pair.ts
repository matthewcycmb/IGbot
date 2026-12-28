// Operator-only helpers. The server never exposes a pairing creation endpoint.
// Inject the dedicated Hugo worker pool and load its matching APP_SECRET.
import type { Pool } from 'pg';
import { mac, open, token } from '../src/server/config';
import { MetaClient } from '../src/server/meta-client';

export async function beginMetaPairing(pool: Pool) {
  if (process.env.META_DM_MODE !== 'verify' || process.env.META_LOGIN !== 'unified')
    throw Error('Expected Unified Login verification mode');
  const start = token();
  const result = await pool.query(
    `INSERT INTO bot_meta_grants(start_key,expires_at)
    SELECT $1,clock_timestamp()+interval '10 minutes' FROM organizer
    WHERE active AND NOT paused AND NOT all_chats AND bot_direct_since IS NOT NULL
      AND meta_dm_key IS NULL AND lower(bot_handle)='hugothedog.co'
      AND NOT EXISTS (SELECT 1 FROM bot_enforcement)`,
    [mac('meta-start', start)],
  );
  if (result.rowCount !== 1) throw Error('Expected the active Hugo operator');
  return 'https://hugo-instagram.vercel.app/api/meta/login?start=' + start;
}

// Deliver only to a local server secret store. Keep the encrypted result
// available until the operator has actually saved the verified credential.
export async function finishMetaPairing(pool: Pool, link: string, save: (value: string) => Promise<void>) {
  const start = new URL(link).searchParams.get('start');
  if (
    !start ||
    !/^[A-Za-z0-9_-]{43}$/.test(start) ||
    process.env.META_LOGIN !== 'unified' ||
    process.env.META_DM_MODE !== 'verify'
  )
    throw Error('Invalid pairing');
  const key = mac('meta-start', start);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const {
      rows: [row],
    } = await client.query<{ credential: Buffer | null }>(
      `SELECT credential FROM bot_meta_grants
      WHERE start_key=$1 AND expires_at>clock_timestamp() FOR UPDATE`,
      [key],
    );
    if (!row?.credential) throw Error('No active grant');
    const value = open<string>('meta-grant:' + key, row.credential);
    const assigned = await new MetaClient(undefined, value).identity();
    if (assigned.username.toLowerCase() !== 'hugothedog.co' || assigned.id !== process.env.META_IG_ACCOUNT_ID)
      throw Error('Unexpected assignment');
    await save(value);
    await client.query('DELETE FROM bot_meta_grants WHERE start_key=$1', [key]);
    await client.query('COMMIT');
  } catch {
    await client.query('ROLLBACK');
    throw Error('Unable to collect a verified Hugo grant');
  } finally {
    client.release();
  }
}
