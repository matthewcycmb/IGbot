-- One private, app-created Google calendar per organizer.
CREATE TABLE IF NOT EXISTS google_auth (
  singleton boolean PRIMARY KEY DEFAULT true REFERENCES organizer(singleton) ON DELETE CASCADE,
  state_digest text NOT NULL, session_digest text NOT NULL, expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS google_calendar (
  singleton boolean PRIMARY KEY DEFAULT true REFERENCES organizer(singleton) ON DELETE CASCADE,
  calendar_id text NOT NULL, credentials bytea NOT NULL,
  failed boolean NOT NULL DEFAULT false, retry_at timestamptz NOT NULL DEFAULT now()
);

-- A receipt also prevents recreating an event the organizer removed manually.
CREATE TABLE IF NOT EXISTS google_events (
  singleton boolean NOT NULL DEFAULT true REFERENCES google_calendar(singleton) ON DELETE CASCADE,
  chat_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  plan_id text NOT NULL, revision int NOT NULL, event_id text NOT NULL UNIQUE,
  starts_at timestamptz NOT NULL, PRIMARY KEY (chat_id, plan_id)
);
