-- A row holds either an encrypted public destination or a release handle.
-- The reusable Browserbase debug and CDP URLs are never persisted.
CREATE TABLE IF NOT EXISTS bot_live_handoffs (
  token_key text PRIMARY KEY CHECK (length(token_key) = 43),
  payload bytea NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_live_handoffs_expiry ON bot_live_handoffs(expires_at);
