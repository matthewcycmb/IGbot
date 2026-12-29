import type { PoolClient } from 'pg';
import { mac } from './config';

// Run in the caller's transaction. Different accounts cannot evade the
// cooldown on a destination. Never store cleartext email in this ledger.
export async function reserveReceiptMail(c: PoolClient, email: string, kind: 'code' | 'receipt') {
  const to = email
    .toLowerCase()
    .replace(/\+[^@]*@/, '@')
    .replace(/@googlemail\.com$/, '@gmail.com');
  const address = to.endsWith('@gmail.com') ? to.split('@')[0].replaceAll('.', '') + '@gmail.com' : to;
  const code = kind === 'code';
  for (const [bucket, limit, cooldown] of [
    [mac('mail-limit:' + kind, address), code ? 5 : 20, code ? 60 : 0],
    [kind, code ? 250 : 1000, 0],
  ] as const) {
    const result = await c.query(
      `INSERT INTO bot_receipt_mail_limits AS l(bucket,starts,last_sent,used)
       VALUES($1,clock_timestamp(),clock_timestamp(),1)
       ON CONFLICT(bucket) DO UPDATE SET
         used=CASE WHEN l.starts<=excluded.starts-interval '1 hour' THEN 1 ELSE l.used+1 END,
         starts=CASE WHEN l.starts<=excluded.starts-interval '1 hour' THEN excluded.starts ELSE l.starts END,
         last_sent=excluded.last_sent
       WHERE (l.used<$2 OR l.starts<=excluded.starts-interval '1 hour')
         AND l.last_sent<=excluded.last_sent-$3*interval '1 second'`,
      [bucket, limit, cooldown],
    );
    if (!result.rowCount) return false;
  }
  return true;
}
