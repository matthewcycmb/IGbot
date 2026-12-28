// The worker may ask about an existing pending order. It can never create,
// approve, retry or resubmit one. The normal receipt validation and chat
// delivery gates apply to both background and manual status checks.
import type { Unipile } from '../provider';
import { db } from './db';
import { ready, scope } from './config';
import { reviewAction } from './bot-actions';
import { pendingFor } from './reconcile';

export async function checkPendingAction(
  api: Pick<Unipile, 'account' | 'chat' | 'messages'>,
  review = reviewAction,
) {
  if (scope() !== 'bot' || !ready()) return false;
  // Claim at most once per interval across worker restarts. Only jobs that
  // first returned a verified, live pending result have status_due_at.
  const claimed = await db().query<{ id: string }>(`
   WITH candidate AS (
     SELECT d.id FROM bot_actions d JOIN threads t ON t.id=d.chat_id CROSS JOIN organizer o
     WHERE d.status_due_at<=now() AND d.status_checks<5 AND d.state IN ('pending','unknown')
       AND d.created_at>=now()-interval '24 hours' AND t.started_at<=d.created_at
       AND NOT EXISTS (SELECT 1 FROM bot_enforcement) AND o.active AND o.account_id IS NOT NULL AND NOT o.paused AND NOT o.interrupted AND NOT o.all_chats
       AND t.selected AND t.is_group AND t.bot_approved AND NOT t.stopped AND NOT t.muted
       AND cardinality(d.sources)>0 AND cardinality(d.sources)=(
         SELECT count(*) FROM message_marks m WHERE m.chat_id=d.chat_id
         AND m.message_id=ANY(d.sources) AND m.digest IS NOT NULL)
       AND NOT EXISTS (${pendingFor('d.chat_id')})
     ORDER BY d.status_due_at,d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
   )
   UPDATE bot_actions a SET status_checks=a.status_checks+1,
     status_due_at=CASE WHEN a.status_checks>=4 THEN NULL ELSE
      clock_timestamp()+make_interval(secs=>(CASE WHEN a.slow_status THEN ARRAY[1200,3600,14400,43200] ELSE ARRAY[30,60,120,240] END)[a.status_checks+1]) END
   FROM candidate c WHERE c.id=a.id RETURNING a.id`);
  if (!claimed.rowCount) return false;
  try {
    await review({ action: 'bot-action', op: 'check', id: claimed.rows[0].id }, api);
  } catch {
    // A manual check may have just completed. An unavailable provider can
    // only be checked again within the remaining read budget.
  }
  return true;
}
