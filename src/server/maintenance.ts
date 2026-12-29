import { db } from './db';
import { scope } from './config';

export async function maintain() {
  if (scope() === 'bot')
    await db().query(`DELETE FROM bot_concierge_calls WHERE created_at<now()-interval '24 hours';
      DELETE FROM bot_setup_sessions WHERE expires_at<=now();
      DELETE FROM bot_live_handoffs WHERE expires_at<=now();
      DELETE FROM bot_receipt_mail_limits WHERE last_sent<=now()-interval '1 hour';
      DELETE FROM bot_booking_receipts WHERE created_at<=now()-interval '1 hour';
      UPDATE bot_booking_receipts SET image_key=NULL,image=NULL,image_until=NULL WHERE image_until<=now();
      UPDATE bot_booking_receipts SET
        photo=CASE WHEN photo IN ('pending','sending') THEN 'unavailable' ELSE photo END,
        mail=CASE WHEN mail IN ('pending','sending') THEN 'unavailable' ELSE mail END
        WHERE coalesce(mail_released_at, created_at)<=now()-interval '6 minutes' AND (photo IN ('pending','sending') OR mail IN ('pending','sending'));
      DELETE FROM bot_meta_grants WHERE expires_at<=now();
      DELETE FROM bot_provider_calls WHERE started_at<now()-interval '26 hours';
    DELETE FROM bot_latency WHERE recorded_at<now()-interval '7 days';
    DELETE FROM bot_monitor_alerts WHERE code LIKE 'task.v1.%' AND last_logged<now()-interval '7 days';
    DELETE FROM bot_support_requests WHERE resolved_at<now()-interval '7 days';
    DELETE FROM bot_history_limits WHERE retry_at<now()-interval '1 minute';
    DELETE FROM chat_tasks WHERE expires_at<=now();
    DELETE FROM bot_direct_probes WHERE occurred_at < now()-interval '5 minutes';
    DELETE FROM bot_booking_attempts b WHERE attempted_at<=now()-interval '24 hours'
      AND NOT (phase='submit' AND EXISTS (SELECT 1 FROM bot_actions a WHERE a.id=b.action_id AND a.state IN ('submitting','pending','unknown')));
    DELETE FROM bot_web_budget WHERE at<=now()-interval '1 hour';
    DELETE FROM bot_request_budget WHERE at<=now()-interval '1 hour';
    DELETE FROM bot_actions WHERE
    (requester LIKE 'form:%' AND state='draft' AND created_at < now()-interval '10 minutes')
    OR (state IN ('draft','ready','quoted') AND created_at < now()-interval '24 hours')
    OR updated_at < now()-interval '7 days'`);
  await db().query(`DELETE FROM auth_attempt WHERE expires_at<now();
    DELETE FROM google_auth WHERE expires_at<now();
    UPDATE threads SET history=NULL,history_until=NULL WHERE history_until<now();
    DELETE FROM events WHERE received_at<now()-interval '24 hours';
    DELETE FROM message_marks WHERE recorded_at<now()-interval '7 days';
    DELETE FROM chat_routes WHERE NOT verified AND created_at<now()-interval '24 hours';
    UPDATE deliveries SET status='unavailable',reply_body=NULL WHERE status='sending' AND attempted_at<now()-interval '1 minute';
    UPDATE deliveries SET reply_body=NULL WHERE reply_body IS NOT NULL AND (status<>'pending' AND status<>'sending' OR due_at<now()-interval '5 minutes');
    DELETE FROM deliveries WHERE due_at<now()-interval '30 days' AND status!='pending';
    UPDATE threads SET plans=coalesce((SELECT jsonb_agg(p) FROM jsonb_array_elements(plans) p WHERE
      (p->>'startsAt')::timestamptz>now()-interval '7 days'),'[]'::jsonb)
      WHERE plans<>'[]'::jsonb AND EXISTS(SELECT 1 FROM jsonb_array_elements(plans) p WHERE (p->>'startsAt')::timestamptz<=now()-interval '7 days')`);
}
