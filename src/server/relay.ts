import { Pool } from 'pg';
import type { ProviderEvent } from '../provider';
import { owner } from './db';

// Optional Mac setup. Keep one public webhook while the group dashboard
// and worker run on loopback using their own database and credentials.
// Call only after signature verification. Never relay an organizer event.
let groups: Pool | undefined;
export async function relayToBot(event: ProviderEvent, body: string, signature: string) {
  const connectionString = process.env.GROUP_DATABASE_URL;
  if (!connectionString || process.env.APPROVED_SCOPE === 'bot') return false;
  const current = await owner();
  if (!current.account_id || current.account_id === event.accountId) return false;
  groups ??= new Pool({ connectionString, max: 2, connectionTimeoutMillis: 1000, query_timeout: 1000 });
  const state = event.kind === 'connected' ? event.state : null;
  // Only query the account binding and outstanding pairing state. Never
  // transfer either service's login cookies, pilot credentials or chat history.
  const match = await groups.query(
    `SELECT 1 FROM organizer WHERE account_id=$1 OR EXISTS
      (SELECT 1 FROM auth_attempt WHERE state=$2 AND expires_at>now()
        AND (expected_id IS NULL OR expected_id=$1))`,
    [event.accountId, state],
  );
  if (!match.rowCount) return false;
  const response = await fetch('http://127.0.0.1:3375/api/webhook', {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'unipile-signature': signature },
    body,
    signal: AbortSignal.timeout(2500),
  });
  if (!response.ok) throw Error('Group webhook unavailable');
  return true;
}
