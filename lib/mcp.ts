import { ensureDatabase } from "../db";
import { authenticateAgent, PRIVATE_HEADERS } from "./agent-tokens";
import { calendarFile } from "./calendar";
import { extensionCalendarEvents } from "./extension";
import { normalizeProfile, LIFECYCLE_STAGES } from "./profile";
import { VISITOR_B1_B2_LABEL } from "./status-labels";
import type { PlanItem, PlanResult } from "./rules";
import { listCases,
  listDocuments,
  listProfiles,
  loadExtensionHelper,
  loadPlan,
  resolveProfile,
  saveCase,
  saveProfile,
  setActionCompleted, updateCaseStatus, removeCase, } from "./workspace";

const VERSIONS = ["2025-03-26", "2025-06-18", "2025-11-25"];
const LIMITATION = "Saved records, user-entered dates, app-generated planning references and official sources only. Not legal advice or a legal deadline or eligibility determination. Relative date comparisons use the server UTC date, not a filing cutoff.";
const dateSchema = { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Date from your records (YYYY-MM-DD); null clears it." };
const profileProperty = { type: "string", maxLength: 100, description: "Optional profile id or nickname; defaults to your primary profile." };
const dateFields = ["programEndDate", "eadEndDate", "i94ExpirationDate", "passportExpirationDate", "visaExpirationDate", "priorityDate", "greenCardSince", "greenCardExpirationDate"];
const statusFields = ["lifecycleStage", "statusSubtype", "admissionBasis", "naturalizationBasis"];
const updateProperties = {
  profile: profileProperty,
  ...Object.fromEntries(dateFields.map((field) => [field, dateSchema])),
  lifecycleStage: { type: "string", enum: LIFECYCLE_STAGES },
  statusSubtype: { type: "string", maxLength: 40 },
  admissionBasis: { type: "string", maxLength: 30 },
  naturalizationBasis: { type: "string", maxLength: 20 },
};
function tool(name: string, description: string, write = false, properties = {}, required: string[] = []) {
  return { name, description: `${description} ${LIMITATION}`,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    annotations: { readOnlyHint: !write, destructiveHint: write, idempotentHint: true, openWorldHint: false } };
}
export const AGENT_TOOLS = [
  tool("list_profiles", "List the profiles in your account (id, display name, lifecycle stage, and whether it is the primary profile)."),
  tool("get_profile", "Read your saved profile fields; these are user-entered records, not verified findings.", false, { profile: profileProperty }),
  tool("get_action_plan", "Read open and completed tasks, explanations, missing required dates, and official rule sources from your web action plan. Informational notes are listed but are not counted as open actions. Planning reminders are not legal filing deadlines.", false, { profile: profileProperty }),
  tool("get_calendar_export", "Export open dated tasks for the selected or primary profile as an iCalendar (.ics) snapshot matching the web calendar download. If there are no exportable dates, returns { available: false, reason: 'no-dated-events' } without a file; otherwise returns filename, mimeType, ics and calendar (legacy alias of ics, kept for backwards compatibility with existing clients and removed only in a future major version).", false, { profile: profileProperty }),
  tool("get_extension_helper", `Read the Extension of stay (Form I-539) workspace for a ${VISITOR_B1_B2_LABEL} profile: dates computed from the saved I-94 date (six-month and 45-day suggestion references, entered I-94 date, and requested-until date only if entered), checklist items with done/not-done state, and official USCIS sources. Checklist ids can be passed to set_action_completed. The statement drafter is unavailable and no draft is returned. Only explicitly confirmed B-1/B-2 admission classes unlock the helper; WT/WB and unconfirmed classes are blocked. The filing fee is not stated; check the USCIS I-539 page.`, false, { profile: profileProperty }),
  tool("list_documents", "List document type, name and upload date only. Does not read file contents.", false, { profile: profileProperty }),
  tool("list_cases", "List your saved USCIS cases: receipt, category, filed date, the latest saved status text, its recorded source label (user for typed text, user-pasted for text the user copied from the official page and confirmed, or a legacy label; none is evidence of a live USCIS connection) and when. Does not fetch live statuses.", false, { profile: profileProperty }),
  tool("update_profile_dates", "Update only your saved date/status fields using web validation and task recalculation. Requires write scope; changed task dates reopen completion. Requires an existing profile.", true, updateProperties),
  tool("set_action_completed", "Mark an action completed or reopen it for the selected or primary profile using web completion rules. Requires write scope.", true,
    { profile: profileProperty, actionId: { type: "string", maxLength: 140, description: "Action id from get_action_plan." }, completed: { type: "boolean", description: "True to mark completed; false to reopen." } }, ["actionId", "completed"]),
  tool("add_case", "Save a USCIS receipt to your account; optional labels follow the web flow. Requires write scope.", true,
    { profile: profileProperty, receiptNumber: { type: "string", description: "USCIS receipt: 3 letters and 10 digits (spaces/hyphens accepted, e.g. IOE0912345678)." }, formType: { type: "string", maxLength: 30 }, nickname: { type: "string", maxLength: 80 }, category: { type: "string", enum: ["H1B", "GREEN_CARD", "OPT", "CPT", "F1", "VISITOR_EXT", "NATURALIZATION", "EAD", "OTHER"], description: "Case category for grouping; inferred from the form type for a new receipt; omitted or blank fields preserve an existing receipt." }, filedDate: { type: "string", description: "Date the filing was received, YYYY-MM-DD, copied from the receipt notice. Records only; never used to compute deadlines." } }, ["receiptNumber"]),
  tool("update_case_status", "Record the current status of a saved case, exactly as shown on the official USCIS case page. Appends to the case's status history. Never invent a status; only record one the user read on the official site. Requires write scope.", true,
    { profile: profileProperty, receiptNumber: { type: "string", description: "USCIS receipt of the saved case." }, statusText: { type: "string", maxLength: 300, description: "The status text shown on the official USCIS case status page." } }, ["receiptNumber", "statusText"]),
  tool("delete_case", "Remove a saved USCIS receipt (and its status history) from the account. Only removes it from Immigrant OS; nothing changes at USCIS. Requires write scope.", true,
    { profile: profileProperty, receiptNumber: { type: "string", description: "USCIS receipt of the saved case to remove." } }, ["receiptNumber"]),
];

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const profileRecord = (row: { id: string; isPrimary: boolean } & Record<string, unknown>) => ({
  id: row.id,
  isPrimary: Boolean(row.isPrimary),
  ...normalizeProfile(row),
});
const caseRecord = (row: {
  receiptNumber: string;
  formType: string;
  nickname: string;
  category?: string;
  filedDate?: string | null;
  statusText: string;
  statusSource?: string;
  lastCheckedAt: string | null;
}) => ({
  receiptNumber: row.receiptNumber,
  formType: row.formType,
  nickname: row.nickname,
  category: row.category ?? "",
  filedDate: row.filedDate ?? null,
  statusText: row.statusText,
  statusSource: row.statusSource ?? "user",
  lastCheckedAt: row.lastCheckedAt,
  statusUrl: `https://egov.uscis.gov/casestatus/mycasestatus.do?appReceiptNum=${encodeURIComponent(row.receiptNumber)}`,
});
const actionRecord = (item: PlanItem & { summary?: string }) => ({
  id: item.id,
  title: item.title,
  description: item.description,
  dueDate: item.dueDate,
  opensAt: item.opensAt,
  severity: item.severity,
  basis: item.basis,
  confidence: item.confidence,
  dateProvenance: "Saved record or app-generated planning reference; consult basis and source. opensAt is an app planning cue, not a legal filing window.",
  limitation: LIMITATION,
  ...(item.summary !== undefined ? { summary: item.summary } : {}),
  status: item.completed ? "completed" : "open",
  source: item.source,
  ...(item.sources ? { sources: item.sources } : {}),
  ...(item.sourceNote ? { sourceNote: item.sourceNote } : {}),
});
async function planRecord(owner: string, profileId?: string | null) {
  const plan = profileId ? await loadPlan(owner, profileId) : null;
  return {
    actions: plan?.items.map(actionRecord) ?? [],
    missingFields: plan?.missingFields ?? [],
    ...(plan?.summary ? { summary: plan.summary } : {}),
  };
}

class ToolInputError extends Error {}

async function profileNotFoundError(owner: string) {
  const rows = await listProfiles(owner);
  const available = rows.map((row) => row.displayName.trim() || row.id);
  const listHint = available.length
    ? `Available profiles: ${available.join(", ")}. Call list_profiles to inspect your profiles.`
    : "No profiles are saved yet. Call list_profiles or create your profile in the web app first.";
  return new ToolInputError(`Profile not found in your account. ${listHint}`);
}

async function resolveTargetProfile(owner: string, args: Record<string, unknown>, requireExisting = false) {
  if ("profile" in args && args.profile !== undefined) {
    if (typeof args.profile !== "string" || !args.profile.trim()) {
      throw await profileNotFoundError(owner);
    }
    const target = await resolveProfile(owner, args.profile);
    if (!target) throw await profileNotFoundError(owner);
    return target;
  }
  const primary = await resolveProfile(owner);
  if (!primary && requireExisting) {
    throw new ToolInputError("Create your profile in the web app first.");
  }
  return primary;
}

async function executeTool(name: string, owner: string, args: Record<string, unknown>) {
  if (name === "list_profiles") {
    const rows = await listProfiles(owner);
    return {
      profiles: rows.map((row) => ({
        id: row.id,
        displayName: row.displayName,
        lifecycleStage: row.lifecycleStage,
        statusSubtype: row.statusSubtype,
        isPrimary: row.isPrimary,
        relationship: row.relationship,
      })),
    };
  }
  if (name === "get_profile") {
    const profile = await resolveTargetProfile(owner, args);
    return { profile: profile ? profileRecord(profile) : null };
  }
  if (name === "get_action_plan") {
    const profile = await resolveTargetProfile(owner, args);
    return planRecord(owner, profile?.id ?? null);
  }
  if (name === "get_calendar_export") {
    const profile = await resolveTargetProfile(owner, args);
    const plan: PlanResult = (profile ? await loadPlan(owner, profile.id) : null) ?? {
      generatedAt: new Date().toISOString(),
      stageLabel: "",
      coverage: "Beta",
      summary: "",
      items: [],
      missingFields: [],
    };
    const ics = profile ? calendarFile(profile.id, plan, extensionCalendarEvents(profile)) : null;
    if (ics === null) return { available: false, reason: "no-dated-events" };
    return {
      filename: "immigrant-os-dates.ics",
      mimeType: "text/calendar;charset=utf-8",
      ics,
      // Retained as a backwards-compatible alias of `ics` for existing MCP clients.
      calendar: ics,
    };
  }
  if (name === "get_extension_helper") {
    const profile = await resolveTargetProfile(owner, args);
    const loaded = profile ? await loadExtensionHelper(owner, profile.id) : null;
    if (!loaded) return { available: false, reason: "no-profile" };
    const helper = loaded.extension;
    if (!helper.available) return { profileId: loaded.profileId, available: false, reason: helper.reason, message: helper.message, disclaimer: helper.disclaimer, sources: helper.sources };
    return {
      profileId: loaded.profileId,
      available: true,
      disclaimer: helper.disclaimer,
      feeNote: helper.feeNote,
      dates: helper.timeline.dates,
      requestedUntilDate: helper.timeline.requestedUntilDate || null,
      dateBasis: helper.timeline.dateBasis,
      todayBasis: helper.timeline.todayBasis,
      comparisonDate: helper.timeline.today,
      phase: helper.timeline.phase,
      checklist: helper.checklist.map((item) => ({
        id: item.id,
        group: item.group,
        title: item.title,
        detail: item.detail,
        optional: item.optional,
        status: item.completed ? "completed" : "open",
        source: item.source,
      })),
      progress: helper.progress,
      sources: helper.sources,
    };
  }
  if (name === "list_documents") {
    await ensureDatabase();
    const profile = await resolveTargetProfile(owner, args);
    const docs = await listDocuments(owner, profile?.id ?? null);
    return {
      documents: docs.map((doc) => ({
        type: doc.kind,
        name: doc.filename,
        date: doc.uploadedAt,
      })),
    };
  }
  if (name === "list_cases") {
    await ensureDatabase();
    const profile = await resolveTargetProfile(owner, args);
    const rows = await listCases(owner, profile?.id ?? null);
    return { cases: rows.map(caseRecord) };
  }
  if (name === "update_profile_dates") {
    const { profile: _profileArg, ...patch } = args;
    if (!Object.keys(patch).length) throw new ToolInputError("Provide at least one date or status field.");
    for (const [key, value] of Object.entries(patch)) {
      if (dateFields.includes(key) && value !== null && (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))) throw new ToolInputError("Use YYYY-MM-DD dates or null.");
      if (statusFields.includes(key) && typeof value !== "string") throw new ToolInputError("Status fields must be strings.");
    }
    const current = await resolveTargetProfile(owner, args, true);
    if (!current) throw new ToolInputError("Create your profile in the web app first.");
    let normalized;
    try { normalized = normalizeProfile({ ...current, ...patch }); }
    catch { throw new ToolInputError("Invalid profile date or status. Check the web profile fields."); }
    // saveProfile performs the same normalization again at the persistence boundary.
    const saved = await saveProfile(owner, normalized, { profileId: current.id });
    return {
      profile: saved ? profileRecord(saved) : { id: current.id, isPrimary: Boolean(current.isPrimary), ...normalized },
      ...(await planRecord(owner, current.id)),
    };
  }
  if (name === "set_action_completed") {
    if (typeof args.actionId !== "string" || !args.actionId.trim() || typeof args.completed !== "boolean") {
      throw new ToolInputError("Provide a valid actionId string and boolean completed value.");
    }
    const target = await resolveTargetProfile(owner, args, true);
    if (!target) throw new ToolInputError("Create your profile in the web app first.");
    const actionId = args.actionId.trim();
    try {
      await setActionCompleted(owner, { actionKey: actionId, completed: args.completed }, target.id);
    } catch (error) {
      throw new ToolInputError(error instanceof Error ? error.message : "Unable to update action completion.");
    }
    const plan = await planRecord(owner, target.id);
    return {
      ok: true,
      actionId,
      completed: args.completed,
      action: plan.actions.find((item) => item.id === actionId) ?? null,
      ...plan,
    };
  }
  if (name === "update_case_status" || name === "delete_case") {
    if (typeof args.receiptNumber !== "string" || !/^[A-Z]{3}\d{10}$/.test(args.receiptNumber.replace(/[^a-zA-Z0-9]/g, "").toUpperCase())) {
      throw new ToolInputError("Enter a USCIS receipt (3 letters and 10 digits, e.g. IOE0912345678).");
    }
    const receipt = args.receiptNumber.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
    const target = await resolveTargetProfile(owner, args);
    const rows = await listCases(owner, target?.id ?? null);
    const found = rows.find((row) => row.receiptNumber === receipt);
    if (!found) throw new ToolInputError("That receipt is not saved for this profile. Use list_cases to see saved receipts.");
    if (name === "delete_case") {
      await removeCase(owner, found.id, target?.id ?? null);
      return { ok: true, receiptNumber: receipt, removed: true };
    }
    if (typeof args.statusText !== "string" || !args.statusText.trim()) {
      throw new ToolInputError("Provide the status text exactly as shown on the official USCIS case page.");
    }
    const saved = await updateCaseStatus(owner, found.id, args.statusText, target?.id ?? null);
    if (!saved) throw new ToolInputError("That case could not be updated.");
    return { case: caseRecord(saved) };
  }
  if (typeof args.receiptNumber !== "string" || !/^[A-Z]{3}\d{10}$/.test(args.receiptNumber.replace(/[^a-zA-Z0-9]/g, "").toUpperCase()) ||
    ["formType", "nickname", "category"].some((key) => key in args && typeof args[key] !== "string") ||
    ("filedDate" in args && args.filedDate !== null && (typeof args.filedDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(args.filedDate)))) {
    throw new ToolInputError("Enter a USCIS receipt (3 letters and 10 digits, e.g. IOE0912345678) and optional text labels.");
  }
  const target = await resolveTargetProfile(owner, args);
  return { case: caseRecord(await saveCase(owner, args, target?.id ?? null)) };
}

// Stateless Streamable HTTP, pinned to the initialize-based MCP revisions.
// JSON responses are permitted by the transport; no SSE/session store is needed.
const UNAUTHENTICATED_INSTRUCTIONS = `${LIMITATION} Tool calls (tools/call) require a personal bearer token (Authorization: Bearer <token>) created on the signed-in Settings page; see /agents for setup.`;
const UNDECLARED_LIST_METHODS = ["resources/list", "resources/templates/list", "prompts/list"];
const MCP_HEADERS = { ...PRIVATE_HEADERS, vary: "Authorization" };

export async function handleMcp(request: Request, enabled: boolean): Promise<Response> {
  const json = (body: unknown, status = 200, extra = {}) => Response.json(body, { status, headers: { ...MCP_HEADERS, ...extra } });
  const rpcError = (id: unknown, code: number, message: string, status = 200) => json({ jsonrpc: "2.0", id, error: { code, message } }, status);
  const unauthorized = () => json({ error: "A valid agent bearer token is required." }, 401, { "www-authenticate": 'Bearer realm="immigrant-os"' });
  if (!enabled) return json({ error: "Not found." }, 404);
  const origin = request.headers.get("origin");
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get("sec-fetch-site") === "cross-site") return json({ error: "Invalid request origin." }, 403);
  const hasAuthorization = request.headers.has("authorization");
  let auth: Awaited<ReturnType<typeof authenticateAgent>> = null;
  if (hasAuthorization) {
    try { auth = await authenticateAgent(request); }
    catch { return json({ error: "Agent service unavailable." }, 503); }
    if (!auth) return unauthorized();
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...MCP_HEADERS, allow: "POST" } });
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return rpcError(null, -32600, "Use application/json.", 415);
  const accept = request.headers.get("accept") ?? "";
  if (!["application/json", "text/event-stream"].every((type) => accept.split(",").some((part) => part.trim().split(";")[0].trim().toLowerCase() === type))) return rpcError(null, -32600, "Accept application/json and text/event-stream.", 406);
  const version = request.headers.get("mcp-protocol-version");
  if (version && !VERSIONS.includes(version)) return rpcError(null, -32600, "Unsupported MCP protocol version.", 400);
  let message: unknown;
  try {
    // Bound the streamed body too, rather than trusting Content-Length.
    const reader = request.body?.getReader();
    if (!reader) return rpcError(null, -32700, "Invalid JSON.", 400);
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 32_768) { await reader.cancel(); return rpcError(null, -32600, "Request too large.", 413); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    message = JSON.parse(new TextDecoder().decode(bytes));
  } catch { return rpcError(null, -32700, "Invalid JSON.", 400); }
  if (!record(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string" ||
    (Object.hasOwn(message, "id") && typeof message.id !== "string" && !(typeof message.id === "number" && Number.isFinite(message.id))) ||
    (Object.hasOwn(message, "params") && !record(message.params))) return rpcError(null, -32600, "Invalid JSON-RPC request.", 400);
  if (!Object.hasOwn(message, "id")) {
    // Notifications never execute tools, including write tools.
    if (["notifications/initialized", "notifications/cancelled"].includes(message.method)) return new Response(null, { status: 202, headers: MCP_HEADERS });
    return rpcError(null, -32600, "Unsupported notification.", 400);
  }
  const id = message.id, params = (message.params ?? {}) as Record<string, unknown>;
  const result = (value: unknown) => json({ jsonrpc: "2.0", id, result: value });
  if (message.method === "initialize") {
    const missingInit = ["protocolVersion", "capabilities", "clientInfo"].filter((key) => !Object.hasOwn(params, key));
    if (missingInit.length || typeof params.protocolVersion !== "string" || !record(params.capabilities) || !record(params.clientInfo) || typeof params.clientInfo.name !== "string" || typeof params.clientInfo.version !== "string") {
      return rpcError(id, -32602, missingInit.length ? `Invalid initialize parameters (missing required field(s): ${missingInit.join(", ")}).` : "Invalid initialize parameters.");
    }
    return result({ protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : "2025-11-25",
      capabilities: { tools: { listChanged: false } }, serverInfo: { name: "immigrant-os", version: "1.0.0" },
      instructions: auth ? LIMITATION : UNAUTHENTICATED_INSTRUCTIONS });
  }
  if (message.method === "ping") return result({});
  if (message.method === "tools/list") return result({ tools: auth ? AGENT_TOOLS.filter((tool) => auth.scopes === "write" || tool.annotations.readOnlyHint) : AGENT_TOOLS });
  if (!auth) {
    if (UNDECLARED_LIST_METHODS.includes(message.method)) return rpcError(id, -32601, "Method not found.");
    return unauthorized();
  }
  if (message.method !== "tools/call") return rpcError(id, -32601, "Method not found.");
  const definition = AGENT_TOOLS.find((tool) => tool.name === params.name);
  if (!definition) return rpcError(id, -32602, typeof params.name === "string" && params.name ? `Unknown tool: ${params.name}.` : "Unknown tool: missing required field name.");
  if (!definition.annotations.readOnlyHint && auth.scopes !== "write") return rpcError(id, -32003, "Write scope is required.");
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!record(args)) return rpcError(id, -32602, "Invalid tool arguments: arguments must be an object.");
  const unknown = Object.keys(args).filter((key) => !Object.hasOwn(definition.inputSchema.properties, key));
  const missing = definition.inputSchema.required.filter((key) => !Object.hasOwn(args, key));
  if (unknown.length || missing.length) {
    const details: string[] = [];
    if (missing.length) details.push(`missing required field(s): ${missing.join(", ")}`);
    if (unknown.length) details.push(`unknown field(s): ${unknown.join(", ")}`);
    return rpcError(id, -32602, `Invalid tool arguments (${details.join("; ")}). Only declared fields are accepted.`);
  }
  try {
    const output = { ...await executeTool(definition.name, auth.owner, args), limitation: LIMITATION };
    return result({ content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output, isError: false });
  } catch (error) {
    return result({ content: [{ type: "text", text: error instanceof ToolInputError ? error.message : "Unable to load or save your workspace. Please try again." }], isError: true });
  }
}
