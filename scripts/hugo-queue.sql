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
