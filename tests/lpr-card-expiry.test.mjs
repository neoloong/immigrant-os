// UX audit 2026-11-29 (spec C): lpr-card-expiry used to attach I-90 + I-751 +
// I-829 to every card holder. A regular 10-year card now carries Form I-90
// only; the conditional-removal forms (I-751 / I-829) appear only for a
// 2-year conditional card — explicitly chosen in the profile form. Dates do not establish category.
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
import { importTs } from "./helpers/ts-module.mjs";
const { buildPlan, itemSources } = await importTs("lib/rules.ts");
const { calendarFile } = await load("../lib/calendar.ts");

const VERSION = "Official form reference; review current instructions";
const I90 = { label: "USCIS: Form I-90", url: "https://www.uscis.gov/i-90", ruleVersion: VERSION };
const I751 = { label: "USCIS: Form I-751", url: "https://www.uscis.gov/i-751", ruleVersion: VERSION };
const I829 = { label: "USCIS: Form I-829", url: "https://www.uscis.gov/i-829", ruleVersion: VERSION };
const cardAction = (plan) => plan.items.find((item) => item.id.startsWith("lpr-card-expiry:"));

test("10-year card carries Form I-90 only", () => {
  for (const lifecycleStage of ["LPR", "CITIZENSHIP"]) {
    const action = cardAction(buildPlan({ displayName: "Test", lifecycleStage, statusSubtype: "CARD_10_YEAR", greenCardSince: "2020-01-01", greenCardExpirationDate: "2030-01-01" }));
    assert.ok(action, lifecycleStage);
    assert.equal(action.id, "lpr-card-expiry:2030-01-01");
    assert.equal(action.dueDate, "2030-01-01");
    assert.equal(action.opensAt, "2029-07-01", "window opens 6 months before expiry");
    assert.equal(action.title, "Green Card expires");
    assert.equal(action.description, "As this date approaches, check the current Form I-90 instructions on the USCIS site and review questions with qualified counsel.");
    assert.deepEqual(action.basis, ["Your card date: Jan 1, 2030"]);
    assert.equal(action.severity, "important");
    assert.equal(action.confidence, "needs-review");
    assert.deepEqual(action.source, I90);
    assert.equal(action.sources, undefined, "no conditional-removal forms on a regular card");
    assert.deepEqual(itemSources(action), [I90]);
  }
});

test("dates alone never establish conditional residence", () => {
  for (const until of ["2027-06-01", "2035-06-01"]) {
    const action = cardAction(buildPlan({ displayName: "Test", lifecycleStage: "LPR", greenCardSince: "2025-06-01", greenCardExpirationDate: until }));
    assert.ok(action);
    assert.match(action.description, /Card type not confirmed/);
    assert.match(action.description, /not select a form/);
    assert.doesNotMatch(action.basis.join(" "), /suggest a 2-year/);
  }
});

test("explicit card-validity answer selects the corresponding references", () => {
  const conditional = cardAction(buildPlan({ displayName: "Test", lifecycleStage: "LPR", statusSubtype: "CARD_2_YEAR", greenCardSince: "2020-01-01", greenCardExpirationDate: "2030-01-01" }));
  assert.deepEqual(itemSources(conditional), [I751, I829]);
  const regular = cardAction(buildPlan({ displayName: "Test", lifecycleStage: "LPR", statusSubtype: "CARD_10_YEAR", greenCardSince: "2025-06-01", greenCardExpirationDate: "2027-06-01" }));
  assert.deepEqual(itemSources(regular), [I90]);
});

test("calendar export for a 10-year card contains the I-90 URL only", () => {
  const plan = buildPlan({ displayName: "Test", lifecycleStage: "LPR", statusSubtype: "CARD_10_YEAR", greenCardSince: "2020-01-01", greenCardExpirationDate: "2030-01-01" });
  const ics = (calendarFile("test-profile", plan) ?? "").replace(/\r\n /g, "");
  const event = ics.split("BEGIN:VEVENT").find((block) => block.includes("UID:lpr-card-expiry"));
  assert.ok(event, ics);
  const description = event.split("\r\n").find((line) => line.startsWith("DESCRIPTION:"));
  assert.ok(description, event);
  assert.ok(description.includes(I90.url));
  assert.ok(!description.includes(I751.url) && !description.includes(I829.url), description);
});

test("assistant green-card renewal answer returns only the references for this card", async () => {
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
    const { profile } = await web("/api/profile", "PUT", { displayName: "Resident", lifecycleStage: "LPR", statusSubtype: "CARD_10_YEAR", greenCardSince: "2020-01-01", greenCardExpirationDate: "2030-01-01" });
    const item = cardAction((await web(`/api/plan?profileId=${profile.id}`)).plan);
    assert.deepEqual(itemSources(item), [I90], "web plan API carries only the I-90 reference for a 10-year card");
    const reply = await web(`/api/assistant?profileId=${profile.id}`, "POST", { question: "green card renewal" });
    assert.deepEqual(reply.sources.map((source) => source.url), [I90.url]);
  } finally {
    DB.close();
  }
});
