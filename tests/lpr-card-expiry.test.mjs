// Regression tests for broad-source audit item 4: lpr-card-expiry carries three
// separate official form references (I-90, I-751, I-829) end to end.
import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import ts from "typescript";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

const load = async (file) => {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
};
const { buildPlan } = await load("../lib/rules.ts");
const { calendarFile } = await load("../lib/calendar.ts");

const VERSION = "Official form reference; review current instructions";
const REFERENCES = [
  { label: "USCIS: Form I-90", url: "https://www.uscis.gov/i-90", ruleVersion: VERSION },
  { label: "USCIS: Form I-751", url: "https://www.uscis.gov/i-751", ruleVersion: VERSION },
  { label: "USCIS: Form I-829", url: "https://www.uscis.gov/i-829", ruleVersion: VERSION },
];
const TITLE = "Saved Green Card expiration date";
const DESCRIPTION = "This is the card-expiration date you entered. Review the separate official form references with qualified counsel to identify the relevant process. This tracker does not select a form, calculate a filing window, or determine immigration status.";
const cardAction = (plan) => plan.items.find((item) => item.id.startsWith("lpr-card-expiry:"));

test("lpr-card-expiry uses audited wording and three separate form references", () => {
  for (const lifecycleStage of ["LPR", "CITIZENSHIP"]) {
    const action = cardAction(buildPlan({ displayName: "Test", lifecycleStage, greenCardSince: "2020-01-01", greenCardExpirationDate: "2030-01-01" }));
    assert.ok(action, lifecycleStage);
    assert.equal(action.id, "lpr-card-expiry:2030-01-01");
    assert.equal(action.dueDate, "2030-01-01");
    assert.equal(action.title, TITLE);
    assert.equal(action.description, DESCRIPTION);
    assert.deepEqual(action.basis, ["Your card date: Jan 1, 2030"]);
    assert.equal(action.severity, "important");
    assert.equal(action.confidence, "needs-review");
    assert.deepEqual(action.sources, REFERENCES);
    assert.deepEqual(action.source, REFERENCES[0], "primary source stays the I-90 reference");
  }
});

test("calendar export description for lpr-card-expiry contains all three URLs", () => {
  const plan = buildPlan({ displayName: "Test", lifecycleStage: "LPR", greenCardSince: "2020-01-01", greenCardExpirationDate: "2030-01-01" });
  const ics = calendarFile(plan).replace(/\r\n /g, "");
  const event = ics.split("BEGIN:VEVENT").find((block) => block.includes("UID:lpr-card-expiry"));
  assert.ok(event, ics);
  const description = event.split("\r\n").find((line) => line.startsWith("DESCRIPTION:"));
  assert.ok(description, event);
  for (const { url } of REFERENCES) assert.ok(description.includes(url), `${url} missing from ${description}`);
});

test("assistant green-card renewal answer returns all three form references", async () => {
  const DB = sqliteD1();
  try {
    const migrations = (await readdir(new URL("../drizzle/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort();
    for (const name of migrations) DB.exec(await readFile(new URL(`../drizzle/${name}`, import.meta.url), "utf8"));
    const env = { DB, BUCKET: {}, ASSETS: { fetch: () => new Response("Not found", { status: 404 }) } };
    const ctx = { waitUntil() {}, passThroughOnException() {} };
    const owner = "lpr-card@example.test";
    const web = async (path, method = "GET", body) => {
      const response = await worker.fetch(new Request(`https://test.local${path}`, {
        method, headers: { "oai-authenticated-user-email": owner, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }), env, ctx);
      assert.ok(response.ok, await response.clone().text());
      return response.json();
    };
    const { profile } = await web("/api/profile", "PUT", { displayName: "Resident", lifecycleStage: "LPR", greenCardSince: "2020-01-01", greenCardExpirationDate: "2030-01-01" });
    const item = cardAction((await web(`/api/plan?profileId=${profile.id}`)).plan);
    assert.deepEqual(item.sources, REFERENCES, "web plan API carries all references");
    const reply = await web(`/api/assistant?profileId=${profile.id}`, "POST", { question: "green card renewal" });
    const urls = reply.sources.map((source) => source.url);
    for (const { url } of REFERENCES) assert.ok(urls.includes(url), urls.join(","));
    assert.equal(new Set(urls).size, urls.length, "sources are deduplicated by URL");
  } finally {
    DB.close();
  }
});
