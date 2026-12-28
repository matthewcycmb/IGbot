-- Existing anonymous request records keep their original expiry. Scope each
-- rolling count to one actor or one chat; the at-only index serves cleanup.
CREATE INDEX IF NOT EXISTS bot_request_budget_actor_at ON bot_request_budget(actor_key, at);
CREATE INDEX IF NOT EXISTS bot_request_budget_chat_at ON bot_request_budget(chat_key, at);
ALTER TABLE bot_request_budget ADD COLUMN IF NOT EXISTS turn_key text;
CREATE UNIQUE INDEX IF NOT EXISTS bot_request_budget_turn ON bot_request_budget(turn_key) WHERE turn_key IS NOT NULL;
