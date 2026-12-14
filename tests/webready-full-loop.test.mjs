import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { importTs } from "./helpers/ts-module.mjs";

// Local synthetic full loop. The sign-in code and the deletion code are
// captured from an in-process mailer stub: nothing is delivered to a real
// inbox, no external request leaves the process, and no code, token or
// credential value is printed or logged. The agent token is minted by the
// app in this process and used by the same process.
const mail = [];
const mailErrors = [];
globalThis.fetch = async (url, options) => {
  try {
    assert.equal(String(url), "https://api.resend.com/emails", "no real network permitted");
    mail.push(JSON.parse(options.body));
    return Response.json({ id: "synthetic-mail" });
  } catch (error) {
    mailErrors.push(`${String(url)} :: ${error?.message ?? error}`);
    throw error;
  }
};

// The worker bundle is loaded after the stub is installed: the mailer in the
// bundle may capture the global fetch when the module is evaluated, and this
// loop must never reach the real mail service.
const { default: worker } = await import("../dist/server/index.js");
const { parsePastedStatus, validateConfirmedStatus } = await importTs("lib/case-paste.ts");

const secret = "synthetic-full-loop-session-secret-value-only".repeat(2);
const origin = "https://immigrantos.com";
const ctx = { waitUntil() {}, passThroughOnException() {} };
const owner = "synthetic-loop@example.test";
const receipt = "IOE0000000001";

async function fixture(t) {
  const DB = sqliteD1();
  t.after(() => DB.close());
  for (const file of (await readdir(new URL("../drizzle", import.meta.url))).filter((f) => f.endsWith(".sql")).sort()) {
    DB.exec(await readFile(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
  }
  const objects = new Map();
  const BUCKET = {
    async list({ prefix, cursor }) {
      const keys = [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
      const offset = Number(cursor || 0);
      const page = keys.slice(offset, offset + 2);
      return { objects: page.map((key) => ({ key })), truncated: keys.length > offset + 2, cursor: String(offset + 2) };
    },
    async delete(input) { for (const key of Array.isArray(input) ? input : [input]) objects.delete(key); },
    async put(key, value) { objects.set(key, value); },
    async get(key) { return objects.has(key) ? { body: new Blob([objects.get(key)]).stream() } : null; },
  };
  const env = {
    AUTH_MODE: "session", SESSION_SECRET: secret, BRANDED_LOGIN_ENABLED: "true",
    AGENT_MCP_ENABLED: "true", RESEND_API_KEY: "synthetic-only", DB, BUCKET,
    ASSETS: { fetch: () => new Response(null, { status: 404 }) },
  };
  const call = (path, { method = "GET", body, headers = {}, cookie } = {}) => worker.fetch(new Request(origin + path, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      origin,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: method === "GET" || method === "HEAD" ? undefined : JSON.stringify(body ?? {}),
  }), env, ctx);
  const upload = (cookie, file) => worker.fetch(new Request(origin + "/api/documents", {
    method: "POST", headers: { cookie, origin }, body: file,
  }), env, ctx);
  const rpc = (token, method, params) => call("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: { jsonrpc: "2.0", id: 1, method, params },
  });
  return { DB, BUCKET, env, objects, call, upload, rpc };
}

test("full loop: registration, code sign-in, profile, case, pasted status, MCP token, upload and deletion", async (t) => {
  const f = await fixture(t);

  // 1. New account registration through the open-beta waitlist path.
  const registration = await f.call("/waitlist", { method: "POST", body: { email: owner, name: "Synthetic Loop" } });
  assert.equal(registration.status, 200, await registration.clone().text());
  const waitlistRow = await f.DB.prepare("SELECT email, status FROM waitlist WHERE email = ?").bind(owner).first();
  assert.equal(waitlistRow.email, owner);
  assert.equal(waitlistRow.status, "approved", "the open-beta path approves the new sign-up");

  // 2. Sign-in code, captured by the local mailer stub only.
  const codeRequest = await f.call("/auth/login/code", { method: "POST", body: { email: owner } });
  assert.equal(codeRequest.status, 200, await codeRequest.clone().text());
  const signInMail = mail.at(-1);
  assert.equal(signInMail.to[0], owner);
  const signInCode = /sign-in code is:\s*(\d{6})/i.exec(signInMail.text)?.[1];
  assert.ok(signInCode, "the local mailer capture holds the sign-in code");

  // 3. Session.
  const verified = await f.call("/auth/login/verify", { method: "POST", body: { email: owner, code: signInCode } });
  assert.equal(verified.status, 303, await verified.clone().text());
  const sessionCookie = verified.headers.getSetCookie().find((value) => value.startsWith("immigrant_session="));
  assert.ok(sessionCookie, "the verified sign-in issues a session cookie");
  const cookie = sessionCookie.split(";")[0];

  // 4. Profile.
  const profileResponse = await f.call("/api/profile", { method: "PUT", body: { displayName: "Synthetic Loop", lifecycleStage: "F1" }, cookie });
  assert.equal(profileResponse.status, 200, await profileResponse.clone().text());
  const profile = (await profileResponse.json()).profile;
  assert.ok(profile.id);

  // 5. Case with a purely fictional receipt.
  const caseResponse = await f.call("/api/cases", { method: "POST", body: { receiptNumber: receipt, formType: "I-765", nickname: "Synthetic Case" }, cookie });
  assert.equal(caseResponse.status, 201, await caseResponse.clone().text());
  const savedCase = (await caseResponse.json()).case;
  assert.equal(savedCase.receiptNumber, receipt);
  assert.equal(savedCase.statusSource, "user");

  // 6. Invented status text through the real parser and the real endpoint.
  const pastedText = [
    "Case Status Online",
    `Receipt Number: ${receipt}`,
    "Your Current Status:",
    "Case Was Received",
    "On March 5, 2026, we received your Form I-765, Application for Employment Authorization, and mailed you a receipt notice.",
  ].join("\n");
  const parsed = parsePastedStatus(pastedText, receipt);
  assert.equal(parsed.empty, false);
  assert.equal(parsed.headline, "Case Was Received");
  const confirmed = validateConfirmedStatus({ headline: parsed.headline, date: parsed.date ?? null, body: parsed.body }, receipt);
  const pasteResponse = await f.call("/api/cases", { method: "PATCH", body: { id: savedCase.id, pasted: confirmed }, cookie });
  assert.equal(pasteResponse.status, 200, await pasteResponse.clone().text());
  const pastedCase = (await pasteResponse.json()).case;
  assert.equal(pastedCase.statusSource, "user-pasted");
  assert.equal(pastedCase.statusText, "Case Was Received");

  // 7. Agent token minted by the app; the value stays in this process.
  const tokenResponse = await f.call("/api/agent-tokens", { method: "POST", body: { label: "Synthetic full loop", scopes: "write" }, cookie });
  assert.equal(tokenResponse.status, 201, await tokenResponse.clone().text());
  const token = (await tokenResponse.json()).token;
  assert.match(token, /^ios_[a-f0-9]{64}$/);

  // 8. A stored file, so the R2 scope is part of the loop.
  const form = new FormData();
  form.set("file", new File(["synthetic upload"], "synthetic.pdf", { type: "application/pdf" }));
  const uploadResponse = await f.upload(cookie, form);
  assert.equal(uploadResponse.status, 201, await uploadResponse.clone().text());
  assert.equal(f.objects.size, 1);

  // 9. The same token makes a real MCP tools/call and sees the case and status.
  const mcpResponse = await f.rpc(token, "tools/call", { name: "list_cases", arguments: {} });
  assert.equal(mcpResponse.status, 200, await mcpResponse.clone().text());
  const payload = await mcpResponse.json();
  assert.equal(payload.result.isError, false);
  const toolResult = JSON.parse(payload.result.content[0].text);
  assert.equal(toolResult.cases.length, 1);
  assert.equal(toolResult.cases[0].receiptNumber, receipt);
  assert.equal(toolResult.cases[0].statusText, "Case Was Received");
  assert.equal(toolResult.cases[0].statusSource, "user-pasted");

  // 10. Account deletion, with the code captured by the local mailer stub.
  const deletionCodeRequest = await f.call("/api/account-deletion/code", { method: "POST", body: {}, cookie });
  assert.deepEqual(mailErrors, [], "the local mailer stub saw no failure");
  assert.equal(deletionCodeRequest.status, 200, await deletionCodeRequest.clone().text());
  const deletionMail = mail.at(-1);
  assert.equal(deletionMail.to[0], owner);
  const deletionCode = /deletion code is:\s*(\d{6})/i.exec(deletionMail.text)?.[1];
  assert.ok(deletionCode, "the local mailer capture holds the deletion code");
  const deletionResponse = await f.call("/api/account-deletion", { method: "POST", body: { code: deletionCode, confirmation: "DELETE" }, cookie });
  assert.equal(deletionResponse.status, 200, await deletionResponse.clone().text());
  assert.equal((await deletionResponse.json()).ok, true);

  // 11. The session, the token and the data are gone.
  assert.equal((await f.call("/api/profile", { cookie })).status, 401, "the dead session no longer opens the workspace");
  const afterDeletion = await f.rpc(token, "tools/call", { name: "list_cases", arguments: {} });
  assert.equal(afterDeletion.status, 401, "the deleted owner token no longer authenticates");
  for (const table of ["profiles", "documents", "tracked_cases", "case_status_events", "sessions", "completed_actions", "agent_tokens", "assistant_usage", "account_deletion_codes", "document_uploads"]) {
    const count = (await f.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE owner = ?`).bind(owner).first()).n;
    assert.equal(count, 0, table);
  }
  for (const table of ["login_codes", "waitlist"]) {
    const count = (await f.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE email = ?`).bind(owner).first()).n;
    assert.equal(count, 0, table);
  }
  assert.equal(f.objects.size, 0, "the stored file is gone from the bucket");
});
