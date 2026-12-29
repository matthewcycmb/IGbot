-- One deployment per pilot organizer. No public account registration.
CREATE TABLE IF NOT EXISTS organizer (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  account_id text UNIQUE, account_name text, self_id text,
  active boolean NOT NULL DEFAULT false, paused boolean NOT NULL DEFAULT false,
  organizer_name text NOT NULL DEFAULT 'Matt', timezone text NOT NULL DEFAULT 'America/Vancouver',
  all_chats boolean NOT NULL DEFAULT false, enabled_at timestamptz,
  calendar_key text, worker_at timestamptz
);
INSERT INTO organizer(singleton) VALUES(true) ON CONFLICT DO NOTHING;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS calendar_read_at timestamptz;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS bot_handle text;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS bot_direct_since timestamptz;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS interrupted boolean NOT NULL DEFAULT false;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS recovery_after timestamptz;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS prompt_style smallint NOT NULL DEFAULT 1 CHECK (prompt_style BETWEEN 1 AND 5);
CREATE TABLE IF NOT EXISTS auth_attempt (
  state text PRIMARY KEY, session_id text NOT NULL, expires_at timestamptz NOT NULL,
  expected_id text, callback_id text, signed_id text
);
ALTER TABLE auth_attempt ADD COLUMN IF NOT EXISTS handoff boolean NOT NULL DEFAULT false;
ALTER TABLE auth_attempt ADD COLUMN IF NOT EXISTS inbox boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS threads (
  id text PRIMARY KEY, name text NOT NULL, is_group boolean NOT NULL, selected boolean NOT NULL,
  muted boolean NOT NULL DEFAULT false, started_at timestamptz NOT NULL DEFAULT now(),
  plans jsonb NOT NULL DEFAULT '[]'::jsonb, history bytea, history_until timestamptz,
  synced boolean NOT NULL DEFAULT false, sync_attempts int NOT NULL DEFAULT 0, sync_after timestamptz DEFAULT now(),
  changed_at timestamptz NOT NULL DEFAULT now()
);
-- Treat pre-migration mutes as participant opt-outs. The website must
-- never reverse a "stop" from someone else in the conversation.
ALTER TABLE threads ADD COLUMN IF NOT EXISTS stopped boolean;
-- An organizer's previously selected conversations never count as bot consent.
ALTER TABLE threads ADD COLUMN IF NOT EXISTS bot_approved boolean NOT NULL DEFAULT false;
ALTER TABLE threads ADD COLUMN IF NOT EXISTS direct_peer text;
-- A webhook can use an alternate thread identifier. Keep no conversation
-- text while confirming this exact message belongs to a new one-to-one DM.
CREATE TABLE IF NOT EXISTS bot_direct_probes (
  event_id text PRIMARY KEY, account_id text NOT NULL REFERENCES organizer(account_id) ON DELETE CASCADE,
  chat_id text NOT NULL, message_id text NOT NULL, proof text NOT NULL,
  occurred_at timestamptz NOT NULL, run_at timestamptz DEFAULT now(), attempts int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS bot_direct_next ON bot_direct_probes(run_at);
UPDATE threads SET stopped=muted WHERE stopped IS NULL;
ALTER TABLE threads ALTER COLUMN stopped SET DEFAULT false, ALTER COLUMN stopped SET NOT NULL;
-- Some Instagram notifications use a thread ID while the inbox uses the
-- peer's messaging ID. Only verified mappings may route an event.
CREATE TABLE IF NOT EXISTS chat_routes (
  chat_id text PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  webhook_key text NOT NULL UNIQUE,
  proof text, verified boolean NOT NULL DEFAULT false,
  run_at timestamptz DEFAULT now(), attempts int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS events (
  id text PRIMARY KEY, account_id text NOT NULL, chat_id text NOT NULL,
  occurred_at timestamptz NOT NULL, body bytea, received_at timestamptz NOT NULL DEFAULT now(),
  run_at timestamptz NOT NULL, retries int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS pending_events ON events(run_at,occurred_at) WHERE body IS NOT NULL;
ALTER TABLE events ADD COLUMN IF NOT EXISTS stop_candidate text;
CREATE INDEX IF NOT EXISTS pending_chat_events ON events(chat_id,occurred_at) WHERE body IS NOT NULL;
-- Only the dedicated group pilot uses this table. Customer details, requests,
-- quotes and merchant references are never stored as plaintext.
CREATE TABLE IF NOT EXISTS bot_actions (
  id uuid PRIMARY KEY, chat_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  requester text NOT NULL, sources text[] NOT NULL, payload bytea NOT NULL,
  state text NOT NULL CHECK(state IN ('draft','ready','quoted','submitting','pending','confirmed','failed','unknown')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
-- Only a verified pending result starts a bounded status lookup schedule.
ALTER TABLE bot_actions ADD COLUMN IF NOT EXISTS status_due_at timestamptz;
ALTER TABLE bot_actions ADD COLUMN IF NOT EXISTS slow_status boolean NOT NULL DEFAULT false;
ALTER TABLE bot_actions ADD COLUMN IF NOT EXISTS status_checks smallint NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS actions_by_status_time ON bot_actions(status_due_at) WHERE status_due_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS actions_by_group ON bot_actions(chat_id,requester,created_at DESC);
-- Count attempts separately from cancelable cards. Disconnecting clears
-- the operator's ledger. Actor, chat and source are domain-separated HMACs.
CREATE TABLE IF NOT EXISTS bot_booking_attempts (
  operator boolean NOT NULL DEFAULT true REFERENCES organizer(singleton) ON DELETE CASCADE,
  action_id uuid NOT NULL,
  phase text NOT NULL CHECK (phase IN ('request','quote','submit')),
  actor_key text NOT NULL, chat_key text NOT NULL, source_key text NOT NULL,
  manual boolean NOT NULL DEFAULT false,
  slot bytea, attempted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((phase='submit') = (slot IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS booking_attempt_expiry ON bot_booking_attempts(attempted_at);
CREATE UNIQUE INDEX IF NOT EXISTS booking_action_once ON bot_booking_attempts(action_id,phase)
  WHERE phase IN ('request','submit');
CREATE UNIQUE INDEX IF NOT EXISTS booking_source_once ON bot_booking_attempts(source_key)
  WHERE phase='request';
-- Retain no plaintext. A null digest permanently invalidates an edited or
-- removed message for the duration of the replay window.
CREATE TABLE IF NOT EXISTS message_marks (
  chat_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  message_id text NOT NULL, digest text, recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(chat_id,message_id)
);
CREATE TABLE IF NOT EXISTS deliveries (
  chat_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE, plan_id text NOT NULL,
  revision int NOT NULL, kind text NOT NULL,
  due_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','sending','sent','unavailable','cancelled')),
  provider_id text, digest text, attempted_at timestamptz,
  PRIMARY KEY (chat_id,plan_id,revision,kind)
);
CREATE INDEX IF NOT EXISTS pending_deliveries ON deliveries(due_at) WHERE status='pending';
CREATE INDEX IF NOT EXISTS delivery_echo ON deliveries(chat_id,provider_id);
-- Shared by the bot worker and dashboard. Honours Retry-After even when an
-- approval transaction rolls back or Hugo restarts.
CREATE TABLE IF NOT EXISTS bot_history_limits (
  account_key text PRIMARY KEY, retry_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_monitor_alerts (
  code text PRIMARY KEY, last_logged timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bot_latency (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  stage text NOT NULL, duration_ms integer NOT NULL CHECK (duration_ms>=0)
);
CREATE INDEX IF NOT EXISTS bot_latency_time ON bot_latency(recorded_at);
-- The cloud runtime has SELECT only on this switch. The migration operator
-- enables it in the same transaction as the isolated bot state transfer.
CREATE TABLE IF NOT EXISTS bot_cloud_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO bot_cloud_control(singleton) VALUES(true) ON CONFLICT DO NOTHING;
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS reply_body bytea;
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS defer_until timestamptz;
-- Only provider-reported counters, never chat IDs or message data.
CREATE TABLE IF NOT EXISTS bot_history_usage (
  account_key text PRIMARY KEY,
  allowance integer NOT NULL, remaining integer NOT NULL, reset_at timestamptz NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE deliveries DROP CONSTRAINT IF EXISTS deliveries_kind_check,
  ADD CONSTRAINT deliveries_kind_check CHECK (kind IN ('confirm','remind','locked','rechecked','followup','reply','second','nudge','welcome','chat_reminder'));
CREATE INDEX IF NOT EXISTS group_nudges ON deliveries(chat_id,attempted_at)
  WHERE kind='nudge' AND status IN ('pending','sending','sent');
CREATE TABLE IF NOT EXISTS sync_cursor (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), cursor_value text,
  started_at timestamptz NOT NULL DEFAULT now(), run_at timestamptz DEFAULT now()
);

-- Local checklists use stable numbers per chat. Never let a delayed "done #1"
-- close a different task after the original was removed or expired.
ALTER TABLE threads ADD COLUMN IF NOT EXISTS task_seq integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS chat_tasks (
  chat_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  task_no integer NOT NULL CHECK (task_no > 0),
  requester text NOT NULL,
  source_id text NOT NULL,
  payload bytea NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (chat_id, task_no),
  UNIQUE (chat_id, source_id)
);
CREATE INDEX IF NOT EXISTS chat_tasks_expiry ON chat_tasks(expires_at);

-- Aggregates only, never identity, prompt, content or model response.
CREATE TABLE IF NOT EXISTS bot_model_usage (
  day date NOT NULL, model text NOT NULL, purpose text NOT NULL,
  calls bigint NOT NULL DEFAULT 0, input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0, searches bigint NOT NULL DEFAULT 0,
  estimated_usd numeric(20,10) NOT NULL DEFAULT 0, unpriced bigint NOT NULL DEFAULT 0,
  PRIMARY KEY(day,model,purpose)
);

-- Anonymous, short-lived admission ledger. A short advisory lock guards
-- cross-chat admission. No chat text or provider IDs here.
CREATE TABLE IF NOT EXISTS bot_request_budget (
  actor_key text NOT NULL, chat_key text NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS bot_request_budget_at ON bot_request_budget(at);

-- One-hour spend and concurrency guard for public browser requests.
CREATE TABLE IF NOT EXISTS bot_web_budget (
  actor_key text NOT NULL, chat_key text NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS bot_web_budget_at ON bot_web_budget(at);

-- Hugo operator controls v1
-- Install defaults separately so existing messages need no table rewrite.
CREATE SEQUENCE IF NOT EXISTS bot_queue_order;
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS queue_order bigint;
ALTER TABLE deliveries ALTER COLUMN queue_order SET DEFAULT nextval('bot_queue_order');
ALTER TABLE events ADD COLUMN IF NOT EXISTS queue_order bigint;
ALTER TABLE events ALTER COLUMN queue_order SET DEFAULT nextval('bot_queue_order');
CREATE TABLE IF NOT EXISTS bot_enforcement (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  incident uuid NOT NULL,
  detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reason text NOT NULL CHECK(reason IN ('provider_limit','restriction','challenge','warning','account_locked'))
);
CREATE INDEX IF NOT EXISTS pending_by_conversation ON events(chat_id,occurred_at,received_at,id) WHERE body IS NOT NULL;
CREATE INDEX IF NOT EXISTS active_deliveries_by_conversation ON deliveries(chat_id,due_at) WHERE status IN ('sending','pending');
-- Per-method request ledger for the dedicated Hugo integration. Route
-- templates only. Flags and status codes never include user or chat fields.
CREATE TABLE IF NOT EXISTS bot_provider_calls (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  route text NOT NULL,
  account_key text,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  status integer,
  cached boolean NOT NULL DEFAULT false,
  held boolean NOT NULL DEFAULT false,
  reminder boolean NOT NULL DEFAULT false,
  allowance integer, remaining integer, reset_at timestamptz, retry_at timestamptz
);
CREATE INDEX IF NOT EXISTS bot_provider_route_at ON bot_provider_calls(route,started_at DESC);
CREATE INDEX IF NOT EXISTS bot_provider_started ON bot_provider_calls(started_at);

-- Hugo official Instagram DM transport v1
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS meta_probe_key text;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS meta_probe_at timestamptz;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS meta_dm_key text;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS meta_dm_since timestamptz;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS meta_checked_at timestamptz;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS meta_credential text;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS meta_issue text;
ALTER TABLE threads ADD COLUMN IF NOT EXISTS meta_recipient bytea;
-- Independent of the thread's send lock so the signed ingress can queue
-- cancellations while an earlier turn is being processed.
CREATE TABLE IF NOT EXISTS bot_meta_windows (
  chat_id text PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  inbound_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_provider_bucket ON bot_provider_calls(account_key,started_at DESC);
CREATE INDEX IF NOT EXISTS bot_provider_wait ON bot_provider_calls(account_key,retry_at DESC) WHERE retry_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS bot_meta_invalid (
  credential text PRIMARY KEY, invalid_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Hugo Unified Login grant handoff v1
CREATE TABLE IF NOT EXISTS bot_meta_grants (
  start_key text PRIMARY KEY,
  state_key text UNIQUE,
  browser_key text,
  consumed_at timestamptz,
  credential bytea,
  expires_at timestamptz NOT NULL,
  CHECK (credential IS NULL OR consumed_at IS NOT NULL)
);
-- Existing anonymous request records keep their original expiry. Scope each
-- rolling count to one actor or one chat; the at-only index serves cleanup.
CREATE INDEX IF NOT EXISTS bot_request_budget_actor_at ON bot_request_budget(actor_key, at);
CREATE INDEX IF NOT EXISTS bot_request_budget_chat_at ON bot_request_budget(chat_key, at);
ALTER TABLE bot_request_budget ADD COLUMN IF NOT EXISTS turn_key text;
CREATE UNIQUE INDEX IF NOT EXISTS bot_request_budget_turn ON bot_request_budget(turn_key) WHERE turn_key IS NOT NULL;
-- Fast queue heads and bounded worker leases. No message data in worker leases.
CREATE INDEX IF NOT EXISTS hugo_ready_events ON events(occurred_at, coalesce(queue_order,0), received_at, id) WHERE body IS NOT NULL;
CREATE INDEX IF NOT EXISTS hugo_due_deliveries ON deliveries(greatest(due_at,defer_until),chat_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS hugo_ready_sends ON deliveries((CASE WHEN kind IN ('chat_reminder','remind','second') THEN 0 ELSE 1 END),due_at,coalesce(queue_order,0),plan_id,revision,kind) WHERE status='pending';
CREATE INDEX IF NOT EXISTS hugo_event_cleanup ON events(received_at);
CREATE INDEX IF NOT EXISTS hugo_mark_cleanup ON message_marks(recorded_at);
CREATE INDEX IF NOT EXISTS hugo_delivery_cleanup ON deliveries(due_at) WHERE status!='pending';
CREATE INDEX IF NOT EXISTS hugo_history_cleanup ON threads(history_until) WHERE history IS NOT NULL;
CREATE TABLE IF NOT EXISTS bot_worker_leases (
  slot smallint PRIMARY KEY CHECK(slot BETWEEN 1 AND 128),
  claim uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
INSERT INTO bot_worker_leases(slot,claim,expires_at)
  SELECT n,'00000000-0000-0000-0000-000000000000'::uuid,'-infinity'::timestamptz
  FROM generate_series(1,128) AS n ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS hugo_stop_events ON events(stop_candidate,received_at) WHERE body IS NOT NULL AND stop_candidate IS NOT NULL;
CREATE INDEX IF NOT EXISTS hugo_failed_events ON events(received_at) WHERE retries>=4 AND body IS NULL;
CREATE INDEX IF NOT EXISTS hugo_live_plans ON threads(id) WHERE plans<>'[]'::jsonb;
-- A Meta AI turn leaves its encrypted event pending during inference.
-- run_at is the lease deadline. A reclaimed turn replaces the UUID fence.
ALTER TABLE events ADD COLUMN IF NOT EXISTS ai_claim uuid;
CREATE INDEX IF NOT EXISTS hugo_active_ai_claims ON events(chat_id,run_at)
  WHERE ai_claim IS NOT NULL AND body IS NOT NULL;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS unipile_offline boolean NOT NULL DEFAULT false;

-- Shared, anonymous monthly model admission. Includes outstanding estimates
-- so a worker that disappears cannot silently refund a possibly paid request.
CREATE TABLE IF NOT EXISTS bot_ai_capacity (
  provider text NOT NULL CHECK(provider IN ('kimi','openai')),
  month date NOT NULL,
  usd numeric(20,10) NOT NULL DEFAULT 0 CHECK (usd >= 0),
  ceiling numeric(20,10) NOT NULL CHECK (ceiling>0),
  blocked_until timestamptz NOT NULL DEFAULT '-infinity',
  last_failure timestamptz NOT NULL DEFAULT '-infinity',
  failures integer NOT NULL DEFAULT 0,
  PRIMARY KEY(provider,month)
);

-- Hugo private setup v1. Do not store the raw link, code, Instagram ID or browser cookie.
ALTER TABLE threads ADD COLUMN IF NOT EXISTS setup_offered boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS bot_customer_profiles (
  actor_key text PRIMARY KEY, preferences bytea NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bot_setup_sessions (
  actor_key text PRIMARY KEY, chat_id text UNIQUE NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  invite_key text UNIQUE, browser_key text UNIQUE, verified boolean NOT NULL DEFAULT false,
  attempts smallint NOT NULL DEFAULT 0, link_attempt bytea,
  expires_at timestamptz NOT NULL, CHECK (NOT verified OR browser_key IS NOT NULL),
  CHECK ((invite_key IS NULL) <> (browser_key IS NULL))
);
CREATE INDEX IF NOT EXISTS bot_setup_expiry ON bot_setup_sessions(expires_at);

-- Hugo concierge v1
-- Number, name, call id and booking particulars live only in sealed payloads.
CREATE TABLE IF NOT EXISTS bot_concierge_calls (
  id uuid PRIMARY KEY, chat_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  source text NOT NULL, destination text NOT NULL, request_key text NOT NULL,
  payload bytea, state text NOT NULL CHECK (state IN ('queued','dialing','polling','done','cancelled')),
  due_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
  attempts int NOT NULL DEFAULT 0, UNIQUE(chat_id,source)
);
CREATE INDEX IF NOT EXISTS bot_concierge_due ON bot_concierge_calls(due_at) WHERE payload IS NOT NULL;
CREATE INDEX IF NOT EXISTS bot_concierge_time ON bot_concierge_calls(created_at);

-- A row holds either an encrypted public destination or a release handle.
-- The reusable Browserbase debug and CDP URLs are never persisted.
CREATE TABLE IF NOT EXISTS bot_live_handoffs (
  token_key text PRIMARY KEY CHECK (length(token_key) = 43),
  payload bytea NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_live_handoffs_expiry ON bot_live_handoffs(expires_at);

-- BEGIN HUGO RECEIPTS
-- Additive migration for the dedicated bot. Also used by the offline test schemas.
CREATE TABLE IF NOT EXISTS bot_booking_receipts (
  id text PRIMARY KEY, chat_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  payload bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  photo text NOT NULL CHECK (photo IN ('pending','sending','sent','unavailable','skipped')),
  mail text NOT NULL CHECK (mail IN ('pending','sending','sent','unavailable','skipped')),
  image_key text UNIQUE, image_until timestamptz, image bytea
);
CREATE INDEX IF NOT EXISTS booking_receipt_pending ON bot_booking_receipts(created_at)
  WHERE photo='pending' OR mail='pending';
CREATE TABLE IF NOT EXISTS bot_receipt_mail_limits (
  bucket text PRIMARY KEY, starts timestamptz NOT NULL, last_sent timestamptz NOT NULL, used integer NOT NULL
);
-- END HUGO RECEIPTS

-- BEGIN HUGO RECEIPT INVITATIONS
ALTER TABLE threads ADD COLUMN IF NOT EXISTS receipt_setup_offered boolean NOT NULL DEFAULT false;
ALTER TABLE bot_setup_sessions ADD COLUMN IF NOT EXISTS receipt_id text
  REFERENCES bot_booking_receipts(id) ON DELETE SET NULL;
ALTER TABLE bot_booking_receipts ADD COLUMN IF NOT EXISTS mail_released_at timestamptz;
ALTER TABLE bot_booking_receipts ADD COLUMN IF NOT EXISTS invite_pending boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS booking_invite_pending ON bot_booking_receipts(created_at) WHERE invite_pending;
-- END HUGO RECEIPT INVITATIONS

-- BEGIN HUGO SUPPORT REQUESTS
ALTER TABLE threads ADD COLUMN IF NOT EXISTS support_paused boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS bot_support_requests (
  reference text PRIMARY KEY CHECK (reference ~ '^[0-9a-f]{16}$'),
  chat_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  requester text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('delete','human','problem')),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS bot_support_open_unique
  ON bot_support_requests (chat_id,requester,kind) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS bot_support_inbox
  ON bot_support_requests (opened_at) WHERE resolved_at IS NULL;
-- END HUGO SUPPORT REQUESTS
