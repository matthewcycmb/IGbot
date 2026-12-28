import { ProviderError, type Unipile } from '../provider';
import { enforcementActive } from './enforcement';
import { resetAfterGap } from './account';
import { scope } from './config';
import { db, transaction } from './db';

type Check = { account_id: string; self_id: string; deadline: string };
const pending = `WHERE interrupted AND NOT active AND account_id=$1 AND self_id=$2
  AND recovery_after=$3::timestamptz`;

export async function recoverConnection(api: Pick<Unipile, 'account'>): Promise<boolean> {
  if (scope() === 'off' || (scope() === 'bot' && (await enforcementActive()))) return false;
  // Reserve one check across workers, then release the lock before calling
  // Unipile. Keep PostgreSQL's full timestamp precision for the final check.
  const check = (
    await db().query<Check>(`UPDATE organizer
    SET recovery_after=clock_timestamp()+interval '60 seconds'
    WHERE interrupted AND NOT active AND account_id IS NOT NULL AND self_id IS NOT NULL
    AND (recovery_after IS NULL OR recovery_after<=now())
    RETURNING account_id,self_id,recovery_after::text AS deadline`)
  ).rows[0];
  if (!check) return false;
  const identity = [check.account_id, check.self_id, check.deadline];
  let account;
  try {
    account = await api.account(check.account_id);
  } catch (e) {
    if (e instanceof ProviderError && e.status === 404) {
      // A missing account requires an explicit link. Only a signed removal
      // notification or the organizer can authorize erasing their data.
      await db().query(`UPDATE organizer SET interrupted=false ${pending}`, identity);
    } else if (e instanceof ProviderError && e.retryAfter && e.retryAfter > 60) {
      await db().query(`UPDATE organizer SET recovery_after=now()+$4*interval '1 second' ${pending}`, [
        ...identity,
        e.retryAfter,
      ]);
    }
    return false;
  }
  if (account.restriction) return false;
  if (account.requiresAuth || account.id !== check.account_id || account.userId !== check.self_id) {
    await db().query(`UPDATE organizer SET interrupted=false ${pending}`, identity);
    return false;
  }
  if (!account.active || scope() === 'off') return false;
  return transaction(async (c) => {
    const resumed = await c.query(`UPDATE organizer SET interrupted=false,active=true ${pending}`, identity);
    if (!resumed.rowCount) return false;
    // The missing interval could contain a cancellation. Drop pending sends
    // and require private review before reactivating an existing plan.
    await resetAfterGap(c, true);
    return true;
  });
}
