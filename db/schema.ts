import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const profiles = sqliteTable(
  "profiles",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
    relationship: text("relationship"),
    displayName: text("display_name").notNull().default(""),
    lifecycleStage: text("lifecycle_stage").notNull(),
    statusSubtype: text("status_subtype").notNull().default(""),
    admissionBasis: text("admission_basis").notNull().default(""),
    programEndDate: text("program_end_date"),
    eadEndDate: text("ead_end_date"),
    i94ExpirationDate: text("i94_expiration_date"),
    passportExpirationDate: text("passport_expiration_date"),
    visaExpirationDate: text("visa_expiration_date"),
    priorityDate: text("priority_date"),
    greenCardSince: text("green_card_since"),
    greenCardExpirationDate: text("green_card_expiration_date"),
    naturalizationBasis: text("naturalization_basis").notNull().default("five_year"),
    extensionRequestedUntil: text("extension_requested_until"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex("profiles_owner_id_idx").on(table.owner, table.id),
    uniqueIndex("profiles_owner_primary_idx")
      .on(table.owner)
      .where(sql`${table.isPrimary} = 1`),
    index("profiles_owner_idx").on(table.owner),
  ],
);

export const documents = sqliteTable(
  "documents",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    profileId: text("profile_id").notNull().default(""),
    kind: text("kind").notNull().default("Other"),
    caseId: text("case_id"),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    objectKey: text("object_key").notNull(),
    uploadedAt: text("uploaded_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("documents_owner_idx").on(table.owner),
    index("documents_owner_profile_idx").on(table.owner, table.profileId),
  ],
);

export const trackedCases = sqliteTable(
  "tracked_cases",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    profileId: text("profile_id").notNull().default(""),
    receiptNumber: text("receipt_number").notNull(),
    formType: text("form_type").notNull().default(""),
    nickname: text("nickname").notNull().default(""),
    statusText: text("status_text").notNull().default("Not checked"),
    statusSource: text("status_source").notNull().default("user"),
    category: text("category").notNull().default(""),
    filedDate: text("filed_date"),
    lastCheckedAt: text("last_checked_at"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex("tracked_cases_owner_profile_receipt_idx").on(
      table.owner,
      table.profileId,
      table.receiptNumber,
    ),
    index("tracked_cases_owner_profile_idx").on(table.owner, table.profileId),
  ],
);

export const caseStatusEvents = sqliteTable(
  "case_status_events",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    profileId: text("profile_id").notNull().default(""),
    caseId: text("case_id").notNull(),
    statusText: text("status_text").notNull(),
    source: text("source").notNull().default("user"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("case_status_events_case_idx").on(table.owner, table.caseId, table.createdAt),
  ],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index("sessions_owner_idx").on(table.owner)],
);

export const completedActions = sqliteTable(
  "completed_actions",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    profileId: text("profile_id").notNull().default(""),
    actionKey: text("action_key").notNull(),
    completedAt: text("completed_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex("completed_actions_owner_profile_key_idx").on(
      table.owner,
      table.profileId,
      table.actionKey,
    ),
  ],
);

export const agentTokens = sqliteTable("agent_tokens", {
  id: text("id").primaryKey(),
  owner: text("owner").notNull(),
  tokenHash: text("token_hash").notNull(),
  label: text("label").notNull(),
  scopes: text("scopes", { enum: ["read", "write"] }).notNull(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  lastUsedAt: text("last_used_at"),
  revokedAt: text("revoked_at"),
}, (table) => [
  check("agent_tokens_scopes_check", sql`${table.scopes} IN ('read', 'write')`),
  uniqueIndex("agent_tokens_hash_idx").on(table.tokenHash),
  index("agent_tokens_owner_idx").on(table.owner),
]);

export const loginCodes = sqliteTable(
  "login_codes",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    codeHash: text("code_hash").notNull(),
    expiresAt: text("expires_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index("login_codes_email_idx").on(table.email),
    index("login_codes_expires_at_idx").on(table.expiresAt),
  ],
);

export const waitlist = sqliteTable(
  "waitlist",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    name: text("name").notNull().default(""),
    note: text("note").notNull().default(""),
    status: text("status", { enum: ["pending", "approved", "declined"] }).notNull().default("pending"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    decidedAt: text("decided_at"),
    approvalEmailSentAt: text("approval_email_sent_at"),
  },
  (table) => [
    check("waitlist_status_check", sql`${table.status} IN ('pending', 'approved', 'declined')`),
    uniqueIndex("waitlist_email_idx").on(table.email),
    index("waitlist_status_idx").on(table.status),
  ],
);

// Q&A assistant LLM usage counters (redesign slice 3): one row per owner per
// UTC day, plus one "*global*" row per day. Only touched when
// ASSISTANT_LLM_ENABLED is on.
export const assistantUsage = sqliteTable(
  "assistant_usage",
  {
    owner: text("owner").notNull(),
    day: text("day").notNull(),
    count: integer("count").notNull().default(0),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [uniqueIndex("assistant_usage_owner_day_idx").on(table.owner, table.day)],
);

// Purpose-separated reauthentication; never accepted by the login verifier.
export const accountDeletionCodes = sqliteTable("account_deletion_codes", {
  owner: text("owner").primaryKey(),
  id: text("id").notNull(),
  sessionHash: text("session_hash").notNull(),
  codeHash: text("code_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  attempts: integer("attempts").notNull().default(0),
  sends: integer("sends").notNull().default(1),
  windowStart: text("window_start").notNull(),
  sentAt: text("sent_at").notNull(),
  busy: integer("busy", { mode: "boolean" }).notNull().default(false),
  claimedAt: text("claimed_at"),
});

// Durable upload markers keep deletion from racing an R2 put.
export const documentUploads = sqliteTable("document_uploads", {
  id: text("id").primaryKey(),
  owner: text("owner").notNull(),
  objectKey: text("object_key").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [index("document_uploads_owner_idx").on(table.owner)]);
