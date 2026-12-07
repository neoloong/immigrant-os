import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { importTs } from "./helpers/ts-module.mjs";
const { relationshipLabel, memberColor } = await importTs("lib/family-members.ts");
const { normalizeProfile } = await importTs("lib/profile.ts");

test("all stored relationships have labels and fixed colors; primary and NULL retain semantics", () => {
  for (const [relationship, label, color] of [["spouse", "Spouse", "amber"], ["child", "Child", "teal"], ["parent", "Parent", "plum"], ["other", "Other", "rose"]]) {
    assert.equal(relationshipLabel({ relationship }), label);
    for (const index of [0, 1, 4, 7]) assert.equal(memberColor({ relationship }, index).id, color);
    assert.equal(relationshipLabel({ relationship, isPrimary: true }), "You");
    assert.equal(memberColor({ relationship, isPrimary: true }, 2).id, "navy");
  }
  assert.equal(relationshipLabel({ relationship: null }), "Family member");
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(i => memberColor({ relationship: null }, i).id), ["amber", "teal", "plum", "rose", "olive", "amber"]);
});

test("relationship normalization accepts exactly the enum and empty values", () => {
  for (const value of ["spouse", "child", "parent", "other"]) assert.equal(normalizeProfile({ lifecycleStage: "F1", relationship: ` ${value.toUpperCase()} ` }).relationship, value);
  for (const value of [undefined, null, "", "  "]) assert.equal(normalizeProfile({ lifecycleStage: "F1", relationship: value }).relationship, null);
  for (const value of ["self", "sibling", 1, {}, ["child"]]) assert.throws(() => normalizeProfile({ lifecycleStage: "F1", relationship: value }), /supported relationship/);
});

test("shared add and edit selector defaults to other and is hidden for primary", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /!draft.isPrimary && <SelectField label="Relationship"/);
  assert.match(page, /value=\{draft.relationship \?\? "other"\}/);
  for (const value of ["spouse", "child", "parent", "other"]) assert.ok(page.includes(`["${value}", "${value[0].toUpperCase() + value.slice(1)}"]`));
  assert.match(page, /relationship: member.relationship \?\? "other"/);
  assert.match(page, /relationship: profile.relationship \?\? "other"/);
  assert.match(page, /relationship: mode === "add" \? "other" : null/);
});

test("migration preserves existing rows with NULL relationship", async () => {
  const DB = sqliteD1();
  try {
    for (const file of (await readdir(new URL("../drizzle/", import.meta.url))).filter(f => f.endsWith(".sql") && !f.startsWith("0010")).sort()) DB.exec(await readFile(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
    DB.exec("INSERT INTO profiles (id, owner, lifecycle_stage) VALUES ('old', 'owner', 'F1')");
    DB.exec(await readFile(new URL("../drizzle/0010_profile_relationship.sql", import.meta.url), "utf8"));
    assert.equal((await DB.prepare("SELECT relationship FROM profiles WHERE id='old'").first()).relationship, null);
  } finally { DB.close(); }
});

test("server writes reject invalid relationships and return persisted data for family UI and MCP", async () => {
  const DB = sqliteD1();
  const env = { DB, BUCKET: {}, ASSETS: { fetch: () => new Response("Not found", { status: 404 }) }, AGENT_MCP_ENABLED: "true" };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const web = (path, method = "GET", body) => worker.fetch(new Request(`https://test.local${path}`, { method, headers: { "oai-authenticated-user-email": "relationship@example.test", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx);
  try {
    const primary = await (await web("/api/profile", "POST", { lifecycleStage: "F1", relationship: "spouse" })).json();
    assert.equal(primary.profile.relationship, null);
    const created = await web("/api/profile", "POST", { lifecycleStage: "F1", displayName: "Member", relationship: " CHILD " });
    assert.equal(created.status, 201);
    const { profile } = await created.json();
    assert.equal(profile.relationship, "child");
    for (const method of ["POST", "PUT"]) assert.equal((await web(`/api/profile?profileId=${profile.id}`, method, { lifecycleStage: "F1", relationship: "sibling" })).status, 400);
    const rows = await (await web("/api/profile")).json();
    assert.equal(rows.profiles.find(p => p.id === profile.id).relationship, "child");
    const token = await (await web("/api/agent-tokens", "POST", { label: "test", scopes: "read" })).json();
    for (const name of ["list_profiles", "get_profile"]) {
      const response = await worker.fetch(new Request("https://test.local/mcp", { method: "POST", headers: { authorization: `Bearer ${token.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: name === "get_profile" ? { profile: profile.id } : {} } }) }), env, ctx);
      const result = (await response.json()).result.structuredContent;
      assert.equal((result.profile ?? result.profiles.find(p => p.id === profile.id)).relationship, "child");
    }
    const cleared = await web(`/api/profile?profileId=${profile.id}`, "PUT", { lifecycleStage: "F1", relationship: " " });
    assert.equal((await cleared.json()).profile.relationship, null);
  } finally { DB.close(); }
});
