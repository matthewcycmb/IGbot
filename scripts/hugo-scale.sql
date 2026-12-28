-- psql migration for the existing managed Hugo schema, using its owner role.
-- Other installs use schema.sql in their own schema.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = hugo;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
DO $$
BEGIN
  IF current_schema() IS DISTINCT FROM 'hugo'
     OR to_regclass('hugo.bot_cloud_control') IS NULL
     OR NOT EXISTS (SELECT 1 FROM hugo.organizer WHERE bot_handle='hugothedog.co')
  THEN RAISE EXCEPTION 'Expected the dedicated Hugo schema';
  END IF;
END;
$$;
\ir hugo-fair.sql
\ir hugo-queue.sql
\ir hugo-ai.sql
REVOKE ALL ON TABLE hugo.bot_worker_leases FROM public, anon, authenticated;
GRANT SELECT, UPDATE ON TABLE hugo.bot_worker_leases TO hugo_worker;
COMMIT;
