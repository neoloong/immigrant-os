CREATE TABLE IF NOT EXISTS account_deletion_codes (
  owner text PRIMARY KEY NOT NULL,
  id text NOT NULL,
  session_hash text NOT NULL,
  code_hash text NOT NULL,
  expires_at text NOT NULL,
  attempts integer DEFAULT 0 NOT NULL,
  sends integer DEFAULT 1 NOT NULL,
  window_start text NOT NULL,
  sent_at text NOT NULL,
  busy integer DEFAULT 0 NOT NULL,
  claimed_at text
);
CREATE TABLE IF NOT EXISTS document_uploads (
  id text PRIMARY KEY NOT NULL,
  owner text NOT NULL,
  object_key text NOT NULL,
  created_at text NOT NULL
);
CREATE INDEX IF NOT EXISTS document_uploads_owner_idx ON document_uploads (owner);
