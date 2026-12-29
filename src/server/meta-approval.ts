import { controlDb } from './db';
import { mac, open, seal } from './config';

// A worker that delivers the offer and a worker that receives the approval
// need not share memory. A hint contains only the directory ID, scoped to
// the exact app, credential, account, peer and encrypted form identifier.
// It never contains or replaces message history.
function keyFor(peerKey: string, form: string) {
  return mac('meta-approval', JSON.stringify([peerKey, form]));
}
export async function storeDirectoryHint(peerKey: string, form: string, id: string, until: number) {
  const key = keyFor(peerKey, form);
  await controlDb().query(
    `INSERT INTO bot_live_handoffs(token_key,payload,expires_at) VALUES ($1,$2,$3)
     ON CONFLICT DO NOTHING`,
    [key, seal('directory:' + key, id), new Date(until)],
  );
}
export async function readDirectoryHint(peerKey: string, form: string) {
  const key = keyFor(peerKey, form);
  const row = (
    await controlDb().query<{ payload: Buffer }>(
      `DELETE FROM bot_live_handoffs WHERE token_key=$1 AND expires_at>clock_timestamp() RETURNING payload`,
      [key],
    )
  ).rows[0];
  if (row) return open<string>('directory:' + key, row.payload);
}
