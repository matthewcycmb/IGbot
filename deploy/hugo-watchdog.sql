-- Apply as the operator in the dedicated Hugo project only. No app secret,
-- HTTP extension, network access or Instagram requests are needed.
BEGIN;
DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM hugo.bot_cloud_control WHERE enabled)
      OR NOT EXISTS (SELECT 1 FROM hugo.organizer WHERE singleton AND NOT all_chats AND bot_direct_since IS NOT NULL)
  THEN RAISE EXCEPTION 'Expected the active dedicated Hugo database';
  END IF;
END
$check$;
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE SCHEMA IF NOT EXISTS hugo_ops;
REVOKE ALL ON SCHEMA hugo_ops FROM PUBLIC, anon, authenticated, hugo_worker;
CREATE OR REPLACE FUNCTION hugo_ops.check_worker() RETURNS void
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM hugo.organizer o CROSS JOIN hugo.bot_cloud_control b
    WHERE b.enabled AND o.active AND NOT o.interrupted AND NOT o.paused
      AND o.account_id IS NOT NULL AND o.worker_at > now()-interval '180 seconds'
  ) THEN
    RAISE EXCEPTION 'Hugo disabled, disconnected or missing heartbeat';
  END IF;
  IF EXISTS (
    SELECT 1 FROM hugo.events
    WHERE body IS NOT NULL AND run_at<now()-interval '180 seconds'
  ) THEN RAISE EXCEPTION 'Hugo incoming queue overdue';
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION hugo_ops.check_worker() FROM PUBLIC, anon, authenticated, hugo_worker;
SELECT hugo_ops.check_worker();
SELECT cron.schedule('hugo-worker-health', '*/2 * * * *', 'SELECT hugo_ops.check_worker()');
SELECT cron.schedule('hugo-health-retention', '28 3 * * *',
  $job$DELETE FROM cron.job_run_details
    WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname IN ('hugo-worker-health','hugo-health-retention'))
    AND end_time<now()-interval '30 days'$job$);
COMMIT;
