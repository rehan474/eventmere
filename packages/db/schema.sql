-- Eventmere PostgreSQL schema (v0.1.0). PostgreSQL is the only required infra.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE sources (
  id text PRIMARY KEY, name text NOT NULL, preset text NOT NULL,
  secret_encrypted bytea NOT NULL, previous_secret_encrypted bytea,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE events (
  id text PRIMARY KEY, source_id text NOT NULL REFERENCES sources(id),
  dedupe_key text NOT NULL, payload bytea NOT NULL, payload_bytes int NOT NULL,
  verdict jsonb NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, dedupe_key)
);
CREATE INDEX events_received_idx ON events (received_at DESC);
CREATE TABLE destinations (
  id text PRIMARY KEY, url text NOT NULL, disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE deliveries (
  id text PRIMARY KEY, event_id text NOT NULL REFERENCES events(id),
  destination_id text NOT NULL REFERENCES destinations(id),
  replay_of text REFERENCES deliveries(id),
  status text NOT NULL CHECK (status IN ('pending','claimed','delivering','succeeded','retry_scheduled','dead_lettered','disabled_destination')),
  attempt int NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_expires_at timestamptz, last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deliveries_claim_idx ON deliveries (status, next_attempt_at);
CREATE INDEX deliveries_destination_idx ON deliveries (destination_id, status);
-- Claim contract: UPDATE deliveries SET status='claimed', lease_expires_at=now()+interval '30 seconds'
-- WHERE id = (SELECT id FROM deliveries WHERE status IN ('pending','retry_scheduled')
--   AND next_attempt_at <= now() ORDER BY next_attempt_at FOR UPDATE SKIP LOCKED LIMIT 1)
-- RETURNING *;
CREATE TABLE attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  delivery_id text NOT NULL REFERENCES deliveries(id), attempt int NOT NULL,
  http_status int, outcome text NOT NULL, error text, at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE circuit_states (
  destination_id text PRIMARY KEY REFERENCES destinations(id),
  failures int NOT NULL DEFAULT 0, open_until timestamptz, disabled boolean NOT NULL DEFAULT false
);
CREATE TABLE scenarios (
  id text PRIMARY KEY, name text NOT NULL, version int NOT NULL, checksum text NOT NULL, body text NOT NULL
);
CREATE TABLE api_tokens (
  id text PRIMARY KEY, hash text NOT NULL UNIQUE, scopes text[] NOT NULL,
  expires_at timestamptz NOT NULL, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
  id text PRIMARY KEY, admin_email text NOT NULL, expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE passkey_credentials (
  id text PRIMARY KEY, admin_email text NOT NULL, public_key_jwk jsonb NOT NULL,
  counter bigint NOT NULL DEFAULT 0, user_verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz
);
CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor text NOT NULL
    CHECK (actor IN ('admin','api-token','mcp-token')),
  action text NOT NULL, detail jsonb, at timestamptz NOT NULL DEFAULT now()
);
-- Retention: delete events older than 30 days by default (opt-in extend);
-- delete actually deletes. Run VACUUM (ANALYZE) after bulk retention.
