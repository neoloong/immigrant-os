import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { ensureDatabase, getDb } from "../db";
import { type ConfirmedStatus, PastedStatusError, pastedEventText, validateConfirmedStatus } from "./case-paste";
import { caseStatusEvents, completedActions, documents, profiles, trackedCases } from "../db/schema";
import { normalizeProfile, type ImmigrationProfile } from "./profile";
import { VISITOR_B1_B2_LABEL } from "./status-labels";
import { buildPlan } from "./rules";
import { buildExtensionHelper, confirmedVisitor, extensionChecklistKeys, isIsoDate, validateRequestedUntil } from "./extension";
import { getRuntimeBindings } from "./runtime-env";

export class ProfileNotFound extends Error {
  constructor(message = "Profile not found.") {
    super(message);
  }
}

export class ProfileDeleteForbidden extends Error {
  constructor(message = "Deleting the primary or last remaining profile is not allowed.") {
    super(message);
  }
}

export class InvalidReceipt extends Error {}

export class InvalidCaseInput extends Error {}

// Case categories are display groupings for a person's filings (H-1B case,
// green-card case, OPT case...). They never feed eligibility or date logic.
export const CASE_CATEGORIES = [
  "H1B", "GREEN_CARD", "OPT", "CPT", "F1", "VISITOR_EXT", "NATURALIZATION", "EAD", "OTHER",
] as const;

const CATEGORY_BY_FORM: [RegExp, string][] = [
  [/^I-129/, "H1B"],
  [/^I-485/, "GREEN_CARD"],
  [/^I-130/, "GREEN_CARD"],
  [/^I-140/, "GREEN_CARD"],
  [/^I-90/, "GREEN_CARD"],
  [/^I-751/, "GREEN_CARD"],
  [/^I-829/, "GREEN_CARD"],
  [/^I-539/, "VISITOR_EXT"],
  [/^I-765/, "EAD"],
  [/^N-400/, "NATURALIZATION"],
];

export function inferCaseCategory(formType: string): string {
  const form = String(formType ?? "").trim().toUpperCase();
  for (const [pattern, category] of CATEGORY_BY_FORM) if (pattern.test(form)) return category;
  return "";
}

export function cleanCaseCategory(value: unknown): string {
  const candidate = String(value ?? "").trim().toUpperCase();
  if (!candidate) return "";
  if (!(CASE_CATEGORIES as readonly string[]).includes(candidate)) {
    throw new InvalidCaseInput(`Unknown case category: ${candidate}`);
  }
  return candidate;
}

export function cleanCaseDate(value: unknown): string | null {
  const candidate = String(value ?? "").trim();
  if (!candidate) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate) || Number.isNaN(Date.parse(`${candidate}T00:00:00Z`)) || new Date(`${candidate}T00:00:00Z`).toISOString().slice(0, 10) !== candidate) {
    throw new InvalidCaseInput(`Invalid date: ${candidate}`);
  }
  return candidate;
}

export async function listProfiles(owner: string) {
  await ensureDatabase();
  return getDb()
    .select()
    .from(profiles)
    .where(eq(profiles.owner, owner))
    .orderBy(desc(profiles.isPrimary), asc(profiles.createdAt), asc(profiles.id));
}

export async function resolveProfile(owner: string, scope?: string | null) {
  await ensureDatabase();
  const rows = await listProfiles(owner);
  if (!rows.length) return null;
  const trimmed = typeof scope === "string" ? scope.trim() : "";
  if (!trimmed) {
    return rows.find((row) => row.isPrimary) ?? rows[0] ?? null;
  }
  const byId = rows.find((row) => row.id === trimmed);
  if (byId) return byId;
  const lower = trimmed.toLowerCase();
  const byName = rows.filter((row) => row.displayName.trim().toLowerCase() === lower);
  if (byName.length === 1) return byName[0];
  return null;
}

export async function loadProfile(owner: string, profileId?: string | null) {
  await ensureDatabase();
  const trimmed = typeof profileId === "string" ? profileId.trim() : "";
  if (trimmed) {
    const [profile] = await getDb()
      .select()
      .from(profiles)
      .where(and(eq(profiles.owner, owner), eq(profiles.id, trimmed)))
      .limit(1);
    return profile ?? null;
  }
  const rows = await listProfiles(owner);
  return rows.find((row) => row.isPrimary) ?? rows[0] ?? null;
}

// Both web and agent writes use this validation and persistence path. Plans are
// rebuilt on read; buildPlan's date-keyed completion records reopen changed dates.
export async function saveProfile(
  owner: string,
  payload: Record<string, unknown>,
  options?: string | null | { profileId?: string | null; create?: boolean },
) {
  const input = normalizeProfile(payload);
  await ensureDatabase();
  const db = getDb();
  const now = new Date().toISOString();
  const opts = typeof options === "string" ? { profileId: options } : options ?? {};
  const requestedId = typeof opts.profileId === "string" ? opts.profileId.trim() : "";

  if (opts.create) {
    const existing = await listProfiles(owner);
    const isPrimary = !existing.some((row) => row.isPrimary);
    const id = crypto.randomUUID();
    await db.insert(profiles).values({
      ...input,
      id,
      owner,
      isPrimary,
      relationship: isPrimary ? null : input.relationship,
      createdAt: now,
      updatedAt: now,
    });
    return loadProfile(owner, id);
  }

  if (requestedId) {
    const current = await loadProfile(owner, requestedId);
    if (!current) throw new ProfileNotFound();
    await db
      .update(profiles)
      .set({ ...input, relationship: current.isPrimary ? null : input.relationship, updatedAt: now })
      .where(and(eq(profiles.owner, owner), eq(profiles.id, current.id)));
    return loadProfile(owner, current.id);
  }

  const primary = await loadProfile(owner);
  if (!primary) {
    const id = crypto.randomUUID();
    await db.insert(profiles).values({
      ...input,
      id,
      owner,
      isPrimary: true,
      relationship: null,
      createdAt: now,
      updatedAt: now,
    });
    await db
      .update(documents)
      .set({ profileId: id })
      .where(and(eq(documents.owner, owner), eq(documents.profileId, "")));
    await db
      .update(trackedCases)
      .set({ profileId: id })
      .where(and(eq(trackedCases.owner, owner), eq(trackedCases.profileId, "")));
    await db
      .update(completedActions)
      .set({ profileId: id })
      .where(and(eq(completedActions.owner, owner), eq(completedActions.profileId, "")));
    return loadProfile(owner, id);
  }

  await db
    .update(profiles)
    .set({ ...input, relationship: primary.isPrimary ? null : input.relationship, updatedAt: now })
    .where(and(eq(profiles.owner, owner), eq(profiles.id, primary.id)));
  return loadProfile(owner, primary.id);
}

export async function renameProfile(owner: string, profileId: string, displayName: unknown) {
  const cleanName = String(displayName ?? "").trim().slice(0, 100);
  if (!cleanName) throw new Error("Enter a profile name.");
  await ensureDatabase();
  const current = await loadProfile(owner, profileId);
  if (!current) throw new ProfileNotFound();
  const updatedAt = new Date().toISOString();
  await getDb()
    .update(profiles)
    .set({ displayName: cleanName, updatedAt })
    .where(and(eq(profiles.owner, owner), eq(profiles.id, current.id)));
  return loadProfile(owner, current.id);
}

export async function deleteProfile(owner: string, profileId: string) {
  await ensureDatabase();
  const all = await listProfiles(owner);
  const target = all.find((row) => row.id === profileId.trim());
  if (!target) throw new ProfileNotFound();
  if (all.length <= 1) {
    throw new ProfileDeleteForbidden("Cannot delete your last remaining profile.");
  }
  if (target.isPrimary) {
    throw new ProfileDeleteForbidden("Cannot delete the primary profile.");
  }

  const db = getDb();
  const docs = await db
    .select()
    .from(documents)
    .where(and(eq(documents.owner, owner), eq(documents.profileId, target.id)));
  const bucket = getRuntimeBindings().BUCKET;
  if (bucket && typeof bucket.delete === "function") {
    for (const doc of docs) {
      await bucket.delete(doc.objectKey);
    }
  }

  await db
    .delete(documents)
    .where(and(eq(documents.owner, owner), eq(documents.profileId, target.id)));
  await db
    .delete(trackedCases)
    .where(and(eq(trackedCases.owner, owner), eq(trackedCases.profileId, target.id)));
  await db
    .delete(completedActions)
    .where(and(eq(completedActions.owner, owner), eq(completedActions.profileId, target.id)));
  await db
    .delete(profiles)
    .where(and(eq(profiles.owner, owner), eq(profiles.id, target.id)));
}

// Match listCases: only this owner's profile, plus legacy rows for the primary.
// Fetch one id at most; plan generation needs existence, not case contents.
async function hasSavedCases(owner: string, profile: { id: string; isPrimary: boolean }) {
  const rows = await getDb().select({ id: trackedCases.id }).from(trackedCases)
    .where(and(eq(trackedCases.owner, owner),
      inArray(trackedCases.profileId, profile.isPrimary ? [profile.id, ""] : [profile.id])))
    .limit(1);
  return rows.length > 0;
}

export async function loadPlan(owner: string, profileId?: string | null) {
  const profile = await loadProfile(owner, profileId);
  if (!profile) return null;
  const completed = await getDb()
    .select({ actionKey: completedActions.actionKey })
    .from(completedActions)
    .where(and(eq(completedActions.owner, owner), eq(completedActions.profileId, profile.id)));
  return buildPlan(profile as ImmigrationProfile, completed.map((row) => row.actionKey),
    { hasSavedCases: await hasSavedCases(owner, profile) });
}

// Extension of stay (Form I-539) helper for VISITOR profiles. Checklist state
// reuses completed_actions with keys of the form i539:<I-94 date>:<item>.
export async function loadExtensionHelper(owner: string, profileId?: string | null, today?: string) {
  const profile = await loadProfile(owner, profileId);
  if (!profile) return null;
  const completed = await getDb()
    .select({ actionKey: completedActions.actionKey })
    .from(completedActions)
    .where(and(eq(completedActions.owner, owner), eq(completedActions.profileId, profile.id)));
  return {
    profileId: profile.id,
    extension: buildExtensionHelper(profile, completed.map((row) => row.actionKey), today),
  };
}

// Saves the user's chosen requested-until date; null returns it to
// an unentered state. Not part of saveProfile, so ordinary profile
// edits never overwrite it.
export async function setExtensionRequestedUntil(
  owner: string,
  requestedUntil: unknown,
  profileId?: string | null,
  today?: string,
) {
  const profile = await loadProfile(owner, profileId);
  if (!profile) throw new ProfileNotFound();
  if (profile.lifecycleStage !== "VISITOR" || !confirmedVisitor(profile.statusSubtype)) {
    throw new Error(`The extension helper is only available for ${VISITOR_B1_B2_LABEL} profiles.`);
  }
  if (!isIsoDate(profile.i94ExpirationDate)) {
    throw new Error("Add the I-94 admit-until date to this profile first.");
  }
  const value =
    requestedUntil === null || requestedUntil === ""
      ? null
      : validateRequestedUntil(profile.i94ExpirationDate, requestedUntil);
  await getDb()
    .update(profiles)
    .set({ extensionRequestedUntil: value, updatedAt: new Date().toISOString() })
    .where(and(eq(profiles.owner, owner), eq(profiles.id, profile.id)));
  return loadExtensionHelper(owner, profile.id, today);
}

export async function setActionCompleted(
  owner: string,
  payload: { actionKey?: unknown; completed?: unknown },
  profileId?: string | null,
) {
  if (!payload || typeof payload.completed !== "boolean") {
    throw new Error("Completion must be true or false.");
  }
  const actionKey = String(payload.actionKey ?? "").trim().slice(0, 140);
  if (!actionKey) throw new Error("Action key is required.");
  const profile = await loadProfile(owner, profileId);
  if (!profile) throw new ProfileNotFound();
  const planItem = buildPlan(profile as ImmigrationProfile, [],
    { hasSavedCases: await hasSavedCases(owner, profile) }).items.find((item) => item.id === actionKey);
  if (planItem?.severity === "info") {
    throw new Error("Informational notes cannot be marked complete.");
  }
  const isPlanItem = Boolean(planItem);
  const isExtensionItem =
    profile.lifecycleStage === "VISITOR" && confirmedVisitor(profile.statusSubtype) &&
    isIsoDate(profile.i94ExpirationDate) &&
    extensionChecklistKeys(profile.i94ExpirationDate).includes(actionKey);
  if (!isPlanItem && !isExtensionItem) {
    throw new Error("This action changed. Refresh your plan and try again.");
  }
  const db = getDb();
  if (payload.completed) {
    await db
      .insert(completedActions)
      .values({
        id: crypto.randomUUID(),
        owner,
        profileId: profile.id,
        actionKey,
      })
      .onConflictDoNothing();
  } else {
    await db
      .delete(completedActions)
      .where(
        and(
          eq(completedActions.owner, owner),
          eq(completedActions.profileId, profile.id),
          eq(completedActions.actionKey, actionKey),
        ),
      );
  }
}

export async function listCases(owner: string, profileId?: string | null) {
  await ensureDatabase();
  const profile = await loadProfile(owner, profileId);
  if (!profile) {
    if (profileId && profileId.trim()) throw new ProfileNotFound();
    return getDb()
      .select()
      .from(trackedCases)
      .where(and(eq(trackedCases.owner, owner), eq(trackedCases.profileId, "")))
      .orderBy(desc(trackedCases.createdAt));
  }
  const rows = await getDb()
    .select()
    .from(trackedCases)
    .where(and(eq(trackedCases.owner, owner), eq(trackedCases.profileId, profile.id)))
    .orderBy(desc(trackedCases.createdAt));
  if (profile.isPrimary) {
    const legacy = await getDb()
      .select()
      .from(trackedCases)
      .where(and(eq(trackedCases.owner, owner), eq(trackedCases.profileId, "")))
      .orderBy(desc(trackedCases.createdAt));
    return [...rows, ...legacy];
  }
  return rows;
}

export async function saveCase(
  owner: string,
  payload: { receiptNumber?: unknown; formType?: unknown; nickname?: unknown; category?: unknown; filedDate?: unknown },
  profileId?: string | null,
) {
  const receiptNumber = String(payload.receiptNumber ?? "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (!/^[A-Z]{3}\d{10}$/.test(receiptNumber)) {
    throw new InvalidReceipt("Enter a 13-character USCIS receipt number (3 letters and 10 digits).");
  }
  const formType = String(payload.formType ?? "").trim().slice(0, 30);
  const nickname = String(payload.nickname ?? "").trim().slice(0, 80);
  const explicitCategory = cleanCaseCategory(payload.category);
  const filedDate = cleanCaseDate(payload.filedDate);
  await ensureDatabase();
  const profile = await loadProfile(owner, profileId);
  if (!profile && profileId && profileId.trim()) {
    throw new ProfileNotFound();
  }
  const targetProfileId = profile?.id ?? "";
  // Blank, null and omitted fields preserve existing values. This shared
  // web/MCP operation does not support clearing fields. Inference is only for
  // a new receipt; changing an existing category requires an explicit value.
  const id = crypto.randomUUID();
  await getDb().insert(trackedCases).values({
    id, owner, profileId: targetProfileId, receiptNumber, formType, nickname,
    category: explicitCategory || inferCaseCategory(formType), filedDate,
  }).onConflictDoUpdate({
    target: [trackedCases.owner, trackedCases.profileId, trackedCases.receiptNumber],
    set: {
      formType: formType || sql`${trackedCases.formType}`,
      nickname: nickname || sql`${trackedCases.nickname}`,
      category: explicitCategory || sql`${trackedCases.category}`,
      filedDate: filedDate || sql`${trackedCases.filedDate}`,
    },
  });
  const [saved] = await getDb().select().from(trackedCases).where(and(
    eq(trackedCases.owner, owner), eq(trackedCases.profileId, targetProfileId),
    eq(trackedCases.receiptNumber, receiptNumber),
  )).limit(1);
  // Only the insert winner seeds history, including concurrent duplicate saves.
  if (saved.id === id) {
    await getDb().insert(caseStatusEvents).values({
      id: crypto.randomUUID(), owner, profileId: targetProfileId,
      caseId: saved.id, statusText: "Not checked", source: "user",
    });
  }
  return saved;
}

export async function listAllCases(owner: string) {
  await ensureDatabase();
  return getDb()
    .select()
    .from(trackedCases)
    .where(eq(trackedCases.owner, owner))
    .orderBy(desc(trackedCases.createdAt));
}

async function findCase(owner: string, caseId: string, profileId?: string | null) {
  await ensureDatabase();
  const profile = await loadProfile(owner, profileId);
  if (!profile && profileId && profileId.trim()) {
    throw new ProfileNotFound();
  }
  const allowedProfileIds = profile
    ? profile.isPrimary
      ? [profile.id, ""]
      : [profile.id]
    : [""];
  const [found] = await getDb()
    .select()
    .from(trackedCases)
    .where(
      and(
        eq(trackedCases.owner, owner),
        inArray(trackedCases.profileId, allowedProfileIds),
        eq(trackedCases.id, caseId),
      ),
    )
    .limit(1);
  return found ?? null;
}

export async function listCaseEvents(owner: string, caseId: string, profileId?: string | null) {
  const found = await findCase(owner, caseId, profileId);
  if (!found) return null;
  return getDb()
    .select()
    .from(caseStatusEvents)
    .where(and(eq(caseStatusEvents.owner, owner), eq(caseStatusEvents.caseId, caseId)))
    .orderBy(desc(caseStatusEvents.createdAt), desc(sql`rowid`));
}

// The single write path for case status: updates the case row's cached latest
// status and appends to the event timeline. Web, MCP and (later) the official
// USCIS sync all go through here so the two can never drift apart.
export async function updateCaseStatus(
  owner: string,
  caseId: string,
  statusTextRaw: unknown,
  profileId?: string | null,
  source: string = "user",
) {
  const statusText = String(statusTextRaw ?? "").trim().slice(0, 300);
  if (!statusText) {
    throw new InvalidCaseInput("Enter the status text shown on the official USCIS case page.");
  }
  const found = await findCase(owner, caseId, profileId);
  if (!found) return null;
  const sourceLabel = source === "uscis_api" ? "uscis_api" : "user";
  return writeCaseStatus(owner, found, statusText, statusText, sourceLabel);
}

// A status the user copied from the official USCIS page, pasted, and then
// confirmed field by field. The raw paste never reaches the server; only the
// confirmed headline, optional status date and message do. They are
// re-screened here (client checks are not a boundary) and must fit explicit
// limits: nothing is silently cut. The case row keeps the headline; the
// history event keeps headline, date line and message together.
export async function recordPastedStatus(
  owner: string,
  caseId: string,
  confirmed: unknown,
  profileId?: string | null,
) {
  const found = await findCase(owner, caseId, profileId);
  if (!found) return null;
  let status: ConfirmedStatus;
  try {
    status = validateConfirmedStatus(confirmed, found.receiptNumber);
  } catch (error) {
    if (error instanceof PastedStatusError) throw new InvalidCaseInput(error.message);
    throw error;
  }
  return writeCaseStatus(owner, found, status.headline, pastedEventText(status), "user-pasted");
}

async function writeCaseStatus(
  owner: string,
  found: typeof trackedCases.$inferSelect,
  rowText: string,
  eventText: string,
  source: "user" | "user-pasted" | "uscis_api",
) {
  const now = new Date().toISOString();
  await getDb()
    .update(trackedCases)
    .set({ statusText: rowText, statusSource: source, lastCheckedAt: now })
    .where(and(eq(trackedCases.owner, owner), eq(trackedCases.id, found.id)));
  // Recording the same status text again (from the same source) is a fresh
  // check, not a new event: it refreshes lastCheckedAt above but does not
  // add a duplicate entry to the history.
  const [latest] = await getDb()
    .select({ statusText: caseStatusEvents.statusText, source: caseStatusEvents.source })
    .from(caseStatusEvents)
    .where(and(eq(caseStatusEvents.owner, owner), eq(caseStatusEvents.caseId, found.id)))
    .orderBy(desc(caseStatusEvents.createdAt), desc(sql`rowid`))
    .limit(1);
  if (!latest || latest.statusText !== eventText || latest.source !== source) {
    await getDb().insert(caseStatusEvents).values({
      id: crypto.randomUUID(),
      owner,
      profileId: found.profileId,
      caseId: found.id,
      statusText: eventText,
      source,
    });
  }
  const [saved] = await getDb().select().from(trackedCases)
    .where(and(eq(trackedCases.owner, owner), eq(trackedCases.id, found.id))).limit(1);
  return saved;
}

export async function removeCase(owner: string, caseId: string, profileId?: string | null) {
  await ensureDatabase();
  const profile = await loadProfile(owner, profileId);
  if (!profile && profileId && profileId.trim()) {
    throw new ProfileNotFound();
  }
  const allowedProfileIds = profile
    ? profile.isPrimary
      ? [profile.id, ""]
      : [profile.id]
    : [""];
  await getDb()
    .delete(trackedCases)
    .where(
      and(
        eq(trackedCases.owner, owner),
        inArray(trackedCases.profileId, allowedProfileIds),
        eq(trackedCases.id, caseId),
      ),
    );
  await getDb()
    .delete(caseStatusEvents)
    .where(and(eq(caseStatusEvents.owner, owner), eq(caseStatusEvents.caseId, caseId)));
  await getDb()
    .update(documents)
    .set({ caseId: null })
    .where(and(eq(documents.owner, owner), eq(documents.caseId, caseId)));
}

export async function listDocuments(owner: string, profileId?: string | null) {
  await ensureDatabase();
  const profile = await loadProfile(owner, profileId);
  if (!profile) {
    if (profileId && profileId.trim()) throw new ProfileNotFound();
    return getDb()
      .select({
        id: documents.id,
        profileId: documents.profileId,
        kind: documents.kind,
        caseId: documents.caseId,
        filename: documents.filename,
        mimeType: documents.mimeType,
        sizeBytes: documents.sizeBytes,
        uploadedAt: documents.uploadedAt,
      })
      .from(documents)
      .where(and(eq(documents.owner, owner), eq(documents.profileId, "")))
      .orderBy(desc(documents.uploadedAt));
  }
  const rows = await getDb()
    .select({
      id: documents.id,
      profileId: documents.profileId,
      kind: documents.kind,
      caseId: documents.caseId,
      filename: documents.filename,
      mimeType: documents.mimeType,
      sizeBytes: documents.sizeBytes,
      uploadedAt: documents.uploadedAt,
    })
    .from(documents)
    .where(and(eq(documents.owner, owner), eq(documents.profileId, profile.id)))
    .orderBy(desc(documents.uploadedAt));
  if (profile.isPrimary) {
    const legacy = await getDb()
      .select({
        id: documents.id,
        profileId: documents.profileId,
        kind: documents.kind,
        caseId: documents.caseId,
        filename: documents.filename,
        mimeType: documents.mimeType,
        sizeBytes: documents.sizeBytes,
        uploadedAt: documents.uploadedAt,
      })
      .from(documents)
      .where(and(eq(documents.owner, owner), eq(documents.profileId, "")))
      .orderBy(desc(documents.uploadedAt));
    return [...rows, ...legacy];
  }
  return rows;
}

export async function listAllDocuments(owner: string) {
  await ensureDatabase();
  return getDb()
    .select({
      id: documents.id,
      profileId: documents.profileId,
      kind: documents.kind,
      caseId: documents.caseId,
      filename: documents.filename,
      mimeType: documents.mimeType,
      sizeBytes: documents.sizeBytes,
      uploadedAt: documents.uploadedAt,
    })
    .from(documents)
    .where(eq(documents.owner, owner))
    .orderBy(desc(documents.uploadedAt));
}

export async function getDocument(owner: string, documentId: string, profileId?: string | null) {
  await ensureDatabase();
  const profile = await loadProfile(owner, profileId);
  if (!profile && profileId && profileId.trim()) {
    throw new ProfileNotFound();
  }
  const allowedProfileIds = profile
    ? profile.isPrimary
      ? [profile.id, ""]
      : [profile.id]
    : [""];
  const [document] = await getDb()
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.owner, owner),
        inArray(documents.profileId, allowedProfileIds),
        eq(documents.id, documentId),
      ),
    )
    .limit(1);
  return document ?? null;
}

export async function removeDocument(owner: string, documentId: string, profileId?: string | null) {
  await ensureDatabase();
  const document = await getDocument(owner, documentId, profileId);
  if (!document) return false;
  const bucket = getRuntimeBindings().BUCKET;
  if (bucket && typeof bucket.delete === "function") {
    await bucket.delete(document.objectKey);
  }
  await getDb()
    .delete(documents)
    .where(
      and(
        eq(documents.owner, owner),
        eq(documents.profileId, document.profileId),
        eq(documents.id, document.id),
      ),
    );
  return true;
}
