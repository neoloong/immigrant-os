import { guardedDatabase } from "../lib/account-write-guard";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema";
import { getRuntimeBindings, type D1BindingLike } from "../lib/runtime-env";

export function getDb() {
  return drizzle(guardedDatabase(getRuntimeBindings().DB) as Parameters<typeof drizzle>[0], { schema });
}

const initializations = new WeakMap<D1BindingLike, Promise<void>>();

export function ensureDatabase() {
  const d1 = getRuntimeBindings().DB;
  let initialization = initializations.get(d1);
  if (!initialization) {
    initialization = d1.batch([
      d1.prepare(`CREATE TABLE IF NOT EXISTS account_deletion_codes (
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
)`),
      d1.prepare(`CREATE TABLE IF NOT EXISTS document_uploads (
  id text PRIMARY KEY NOT NULL,
  owner text NOT NULL,
  object_key text NOT NULL,
  created_at text NOT NULL
)`),
      d1.prepare(`CREATE INDEX IF NOT EXISTS document_uploads_owner_idx ON document_uploads (owner)`),

      d1.prepare(`CREATE TABLE IF NOT EXISTS profiles (
        id text PRIMARY KEY NOT NULL,
        owner text NOT NULL,
        is_primary integer DEFAULT 0 NOT NULL,
        relationship text,
        display_name text DEFAULT '' NOT NULL,
        lifecycle_stage text NOT NULL,
        status_subtype text DEFAULT '' NOT NULL,
        admission_basis text DEFAULT '' NOT NULL,
        program_end_date text,
        ead_end_date text,
        i94_expiration_date text,
        passport_expiration_date text,
        visa_expiration_date text,
        priority_date text,
        green_card_since text,
        green_card_expiration_date text,
        naturalization_basis text DEFAULT 'five_year' NOT NULL,
        extension_requested_until text,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`),
      d1.prepare("CREATE UNIQUE INDEX IF NOT EXISTS profiles_owner_id_idx ON profiles (owner, id)"),
      d1.prepare("CREATE UNIQUE INDEX IF NOT EXISTS profiles_owner_primary_idx ON profiles (owner) WHERE is_primary = 1"),
      d1.prepare("CREATE INDEX IF NOT EXISTS profiles_owner_idx ON profiles (owner)"),
      d1.prepare(`CREATE TABLE IF NOT EXISTS documents (
        id text PRIMARY KEY NOT NULL,
        owner text NOT NULL,
        profile_id text DEFAULT '' NOT NULL,
        kind text DEFAULT 'Other' NOT NULL,
        case_id text,
        filename text NOT NULL,
        mime_type text NOT NULL,
        size_bytes integer NOT NULL,
        object_key text NOT NULL,
        uploaded_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`),
      d1.prepare("CREATE INDEX IF NOT EXISTS documents_owner_idx ON documents (owner)"),
      d1.prepare("CREATE INDEX IF NOT EXISTS documents_owner_profile_idx ON documents (owner, profile_id)"),
      d1.prepare(`CREATE TABLE IF NOT EXISTS tracked_cases (
        id text PRIMARY KEY NOT NULL,
        owner text NOT NULL,
        profile_id text DEFAULT '' NOT NULL,
        receipt_number text NOT NULL,
        form_type text DEFAULT '' NOT NULL,
        nickname text DEFAULT '' NOT NULL,
        status_text text DEFAULT 'Not checked' NOT NULL,
        status_source text DEFAULT 'user' NOT NULL,
        category text DEFAULT '' NOT NULL,
        filed_date text,
        last_checked_at text,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`),
      d1.prepare("CREATE UNIQUE INDEX IF NOT EXISTS tracked_cases_owner_profile_receipt_idx ON tracked_cases (owner, profile_id, receipt_number)"),
      d1.prepare("CREATE INDEX IF NOT EXISTS tracked_cases_owner_profile_idx ON tracked_cases (owner, profile_id)"),
      d1.prepare(`CREATE TABLE IF NOT EXISTS completed_actions (
        id text PRIMARY KEY NOT NULL,
        owner text NOT NULL,
        profile_id text DEFAULT '' NOT NULL,
        action_key text NOT NULL,
        completed_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`),
      d1.prepare("CREATE UNIQUE INDEX IF NOT EXISTS completed_actions_owner_profile_key_idx ON completed_actions (owner, profile_id, action_key)"),
      d1.prepare(`CREATE TABLE IF NOT EXISTS sessions (
        id text PRIMARY KEY NOT NULL,
        owner text NOT NULL,
        expires_at text NOT NULL,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`),
      d1.prepare("CREATE INDEX IF NOT EXISTS sessions_owner_idx ON sessions (owner)"),
      d1.prepare(`CREATE TABLE IF NOT EXISTS agent_tokens (
        id text PRIMARY KEY NOT NULL, owner text NOT NULL,
        token_hash text NOT NULL, label text NOT NULL,
        scopes text NOT NULL CHECK (scopes IN ('read', 'write')),
        created_at text NOT NULL, expires_at text NOT NULL,
        last_used_at text, revoked_at text
      )`),
      d1.prepare("CREATE UNIQUE INDEX IF NOT EXISTS agent_tokens_hash_idx ON agent_tokens (token_hash)"),
      d1.prepare("CREATE INDEX IF NOT EXISTS agent_tokens_owner_idx ON agent_tokens (owner)"),
      d1.prepare(`CREATE TABLE IF NOT EXISTS login_codes (
        id text PRIMARY KEY NOT NULL,
        email text NOT NULL,
        code_hash text NOT NULL,
        expires_at text NOT NULL,
        attempts integer DEFAULT 0 NOT NULL,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`),
      d1.prepare("CREATE INDEX IF NOT EXISTS login_codes_email_idx ON login_codes (email)"),
      d1.prepare("CREATE INDEX IF NOT EXISTS login_codes_expires_at_idx ON login_codes (expires_at)"),
      d1.prepare(`CREATE TABLE IF NOT EXISTS waitlist (
        id text PRIMARY KEY NOT NULL,
        email text NOT NULL,
        name text DEFAULT '' NOT NULL,
        note text DEFAULT '' NOT NULL,
        status text DEFAULT 'pending' NOT NULL CHECK (status IN ('pending', 'approved', 'declined')),
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
        decided_at text,
        approval_email_sent_at text
      )`),
      d1.prepare(`CREATE TABLE IF NOT EXISTS case_status_events (
        id text PRIMARY KEY NOT NULL,
        owner text NOT NULL,
        profile_id text DEFAULT '' NOT NULL,
        case_id text NOT NULL,
        status_text text NOT NULL,
        source text DEFAULT 'user' NOT NULL,
        created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`),
      d1.prepare("CREATE INDEX IF NOT EXISTS case_status_events_case_idx ON case_status_events (owner, case_id, created_at)"),
      d1.prepare("CREATE UNIQUE INDEX IF NOT EXISTS waitlist_email_idx ON waitlist (email)"),
      d1.prepare("CREATE INDEX IF NOT EXISTS waitlist_status_idx ON waitlist (status)"),
      d1.prepare(`CREATE TABLE IF NOT EXISTS assistant_usage (
        owner text NOT NULL,
        day text NOT NULL,
        count integer DEFAULT 0 NOT NULL,
        updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`),
      d1.prepare("CREATE UNIQUE INDEX IF NOT EXISTS assistant_usage_owner_day_idx ON assistant_usage (owner, day)"),
    ]).then(() => undefined).catch((error: unknown) => {
      initializations.delete(d1);
      throw error;
    });
    initializations.set(d1, initialization);
  }
  return initialization;
}
