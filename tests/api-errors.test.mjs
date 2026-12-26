import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

const ctx = { waitUntil() {}, passThroughOnException() {} };
const sentinel = "INTERNAL_SENTINEL: DB query failed at /private/runtime/database.ts; upstream secret";
const profile = { displayName: "Test visitor", lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-06-01" };
const envFor = (DB) => ({ DB, BUCKET: {}, AUTH_MODE: "dispatch", AGENT_MCP_ENABLED: "true", ASSISTANT_LLM_ENABLED: "false" });
function call(env, path, method = "GET", body, authenticated = true) {
  const headers = authenticated ? { "oai-authenticated-user-email": "errors@example.test" } : {};
  if (body !== undefined && !(body instanceof FormData)) headers["content-type"] = "application/json";
  return worker.fetch(new Request(`https://errors.test/api/${path}`, {
    method, headers,
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  }), env, ctx);
}
async function expectError(response, status, error) {
  response = await response;
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), { error });
}
async function fixture(t) {
  const DB = sqliteD1();
  t.after(() => DB.close());
  for (const file of (await readdir(new URL("../drizzle/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort()) {
    DB.exec(await readFile(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
  }
  return envFor(DB);
}
async function saveProfile(env, input = profile) {
  const response = await call(env, "profile", "PUT", input);
  assert.equal(response.status, 200);
  return (await response.json()).profile;
}

// Exercise every catch-all method in the built Worker, including the already
// safe profile/token routes and the GET branches sharing a failure response.
const failurePaths = [
  ["assistant", "POST", { question: "What is next?" }, "Unable to answer."],
  ["extension", "GET", undefined, "Unable to load the extension helper."],
  ["extension", "PUT", { requestedUntil: null }, "Unable to save the requested-until date."],
  ["plan", "GET", undefined, "Unable to calculate plan."],
  ["actions", "POST", { actionKey: "test-action", completed: true }, "Unable to update action."],
  ...[
    ["cases", "GET"], ["cases?scope=all", "GET"], ["cases?history=test-case", "GET"],
    ["cases", "POST", { receiptNumber: "IOE1234567890" }],
    ["cases", "PATCH", { id: "test-case", statusText: "Case Was Received" }],
    ["cases?id=test-case", "DELETE"],
  ].map((args) => [args[0], args[1], args[2], "Unable to update cases."]),
  ...[
    ["documents", "GET"], ["documents?scope=all", "GET"], ["documents?download=test-document", "GET"],
    ["documents", "POST"], ["documents?id=test-document", "DELETE"],
  ].map((args) => [args[0], args[1], args[2], "Unable to update documents."]),
  ...[
    ["profile", "GET"], ["profile", "POST", profile], ["profile", "PUT", profile],
    ["profile?id=test-profile", "PATCH", { displayName: "Renamed" }], ["profile?id=test-profile", "DELETE"],
  ].map((args) => [args[0], args[1], args[2], "Your workspace could not be saved or loaded. Please try again."]),
  ...[
    ["agent-tokens", "GET"], ["agent-tokens", "POST", { label: "Test", scopes: "read" }],
    ["agent-tokens?id=test-token", "DELETE"],
  ].map((args) => [args[0], args[1], args[2], "Agent tokens could not be saved or loaded. Please try again."]),
];

for (const [path, method, body, message] of failurePaths) {
  test(`API errors: ${method} ${path} redacts internal failures`, async () => {
    for (const thrown of [new Error(sentinel), sentinel]) {
      let failures = 0;
      const fail = () => { failures++; throw thrown; };
      const env = envFor({ prepare: fail, batch: fail });
      await expectError(call(env, path, method, body), 500, message);
      assert.ok(failures > 0, "the injected database failure was reached");
    }
  });
}

test("API errors: authentication still returns the exact 401 for every failure path", async () => {
  const fail = () => { assert.fail("anonymous requests must not reach the database"); };
  for (const [path, method, body] of failurePaths) {
    await expectError(call(envFor({ prepare: fail, batch: fail }), path, method, body, false),
      401, "Sign in to access your immigration workspace.");
  }
});

test("API errors: assistant and plan preserve input and missing-profile messages", async (t) => {
  const env = await fixture(t);
  await expectError(call(env, "assistant", "POST", {}), 400, "Ask a question first.");
  await expectError(call(env, "assistant", "POST", { question: "Next?" }), 400,
    "Complete your profile before asking a personalized question.");
  await expectError(call(env, "assistant?profileId=missing", "POST", { question: "Next?" }), 404, "Profile not found.");
  await expectError(call(env, "plan?profileId=missing"), 404, "Profile not found.");
});

test("API errors: actions preserve every allowlisted 400 and missing-profile 404", async (t) => {
  const env = await fixture(t);
  await saveProfile(env);
  for (const [body, message] of [
    [{ completed: "yes" }, "Completion must be true or false."],
    [{ completed: true }, "Action key is required."],
    [{ completed: true, actionKey: "stale" }, "This action changed. Refresh your plan and try again."],
  ]) await expectError(call(env, "actions", "POST", body), 400, message);
  await expectError(call(env, "actions?profileId=missing", "POST", { completed: true, actionKey: "stale" }), 404, "Profile not found.");
});

test("API errors: extension preserves every allowlisted 400 and missing-profile 404", async (t) => {
  const env = await fixture(t);
  await saveProfile(env);
  for (const body of [{}, { requestedUntil: "invalid" }]) {
    await expectError(call(env, "extension", "PUT", body), 400, "Enter the requested-until date as YYYY-MM-DD.");
  }
  await expectError(call(env, "extension", "PUT", { requestedUntil: "2027-06-01" }), 400,
    "The requested-until date must be after the I-94 admit-until date.");
  for (const method of ["GET", "PUT"]) {
    await expectError(call(env, "extension?profileId=missing", method, method === "PUT" ? { requestedUntil: null } : undefined), 404, "Profile not found.");
  }
  await saveProfile(env, { displayName: "No date", lifecycleStage: "VISITOR", statusSubtype: "B2" });
  await expectError(call(env, "extension", "PUT", { requestedUntil: null }), 400, "Add the I-94 admit-until date to this profile first.");
  await saveProfile(env, { displayName: "Other stage", lifecycleStage: "F1" });
  await expectError(call(env, "extension", "PUT", { requestedUntil: null }), 400,
    "The extension helper is only available for Visitor (B-1/B-2) profiles.");
});

test("API errors: cases preserve typed validation and missing-resource messages", async (t) => {
  const env = await fixture(t);
  await saveProfile(env);
  for (const [path, method, body, status, message] of [
    ["cases", "POST", { receiptNumber: "invalid" }, 400, "Enter a 13-character USCIS receipt number (3 letters and 10 digits)."],
    ["cases", "POST", { receiptNumber: "IOE1234567890", category: "invalid" }, 400, "Unknown case category: INVALID"],
    ["cases", "POST", { receiptNumber: "IOE1234567890", filedDate: "invalid" }, 400, "Invalid date: invalid"],
    ["cases", "PATCH", {}, 400, "Case id is required."],
    ["cases", "DELETE", undefined, 400, "Case id is required."],
    ["cases", "PATCH", { id: "missing", statusText: "" }, 400, "Enter the status text shown on the official USCIS case page."],
    ["cases", "PATCH", { id: "missing", statusText: "Case Was Received" }, 404, "Case not found."],
    ["cases?history=missing", "GET", undefined, 404, "Case not found."],
    ["cases?profileId=missing", "GET", undefined, 404, "Profile not found."],
    ["cases?profileId=missing", "POST", { receiptNumber: "IOE1234567890" }, 404, "Profile not found."],
    ["cases?profileId=missing", "PATCH", { id: "missing", statusText: "Case Was Received" }, 404, "Profile not found."],
    ["cases?profileId=missing&id=missing", "DELETE", undefined, 404, "Profile not found."],
  ]) await expectError(call(env, path, method, body), status, message);
});

function upload(file = new File(["%PDF-1.4\nfake PDF"], "test.pdf", { type: "application/pdf" })) {
  const form = new FormData();
  form.set("file", file);
  return form;
}

test("API errors: documents preserve validation and missing-resource messages", async (t) => {
  const env = await fixture(t);
  await saveProfile(env);
  for (const [path, method, body, status, message] of [
    ["documents", "POST", new FormData(), 400, "Choose a PDF, JPEG, or PNG file."],
    ["documents", "POST", upload(new File(["text"], "test.txt", { type: "text/plain" })), 400, "Only PDF, JPEG, and PNG files are supported."],
    ["documents", "POST", upload(new File([], "test.pdf", { type: "application/pdf" })), 400, "That file is empty. Choose a file with content and try again."],
    ["documents", "DELETE", undefined, 400, "Document id is required."],
    ["documents?download=missing", "GET", undefined, 404, "Document not found."],
    ["documents?id=missing", "DELETE", undefined, 404, "Document not found."],
    ["documents?profileId=missing", "GET", undefined, 404, "Profile not found."],
    ["documents?profileId=missing&id=missing", "DELETE", undefined, 404, "Profile not found."],
    ["documents?profileId=missing", "POST", upload(), 404, "Profile not found."],
  ]) await expectError(call(env, path, method, body), status, message);
  const form = upload();
  form.set("caseId", "missing");
  await expectError(call(env, "documents", "POST", form), 400, "That case does not belong to this profile.");
});

test("API errors: malformed JSON stays 500 in existing catch-alls and 400 in extension PUT", async (t) => {
  const env = await fixture(t);
  for (const [path, method, status, message] of [
    ["assistant", "POST", 500, "Unable to answer."],
    ["actions", "POST", 500, "Unable to update action."],
    ["cases", "POST", 500, "Unable to update cases."],
    ["cases", "PATCH", 500, "Unable to update cases."],
    ["extension", "PUT", 400, "Enter the requested-until date as YYYY-MM-DD."],
  ]) {
    await expectError(worker.fetch(new Request(`https://errors.test/api/${path}`, {
      method, headers: { "oai-authenticated-user-email": "errors@example.test", "content-type": "application/json" }, body: "{",
    }), env, ctx), status, message);
  }
});
