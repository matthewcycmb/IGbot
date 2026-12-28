-- A Meta AI turn leaves its encrypted event pending during inference.
-- run_at is the lease deadline. A reclaimed turn replaces the UUID fence.
ALTER TABLE events ADD COLUMN IF NOT EXISTS ai_claim uuid;
CREATE INDEX IF NOT EXISTS hugo_active_ai_claims ON events(chat_id,run_at)
  WHERE ai_claim IS NOT NULL AND body IS NOT NULL;
ALTER TABLE organizer ADD COLUMN IF NOT EXISTS unipile_offline boolean NOT NULL DEFAULT false;
