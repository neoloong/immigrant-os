import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import worker from "../dist/server/index.js";
import { importTs } from "./helpers/ts-module.mjs";

const ext = await importTs("lib/extension.ts");
const origin = "https://test.local";
const ctx = { waitUntil() {}, passThroughOnException() {} };
const env = { AUTH_MODE: "session", AGENT_MCP_ENABLED: "true" };
const publicGet = (path, overrides = {}) => worker.fetch(new Request(`${origin}${path}`), { ...env, ...overrides }, ctx);
const feePattern = /\bfees?\b|费用|缴费|收费|付费/i;
const formUrl = "https://www.uscis.gov/i-539";

test("extension helper routes every fee mention to I-539 and keeps online filing fee-free", () => {
  for (const statusSubtype of ["B1", "B2"]) {
    const helper = ext.buildExtensionHelper({ lifecycleStage: "VISITOR", statusSubtype, i94ExpirationDate: "2027-01-06" }, [], "2026-12-16");
    assert.equal(helper.available, true);
    const feeItems = [...helper.checklist, ...helper.timeline.dates].filter(item => feePattern.test(JSON.stringify(item)));
    assert.ok(feeItems.length > 0);
    for (const item of feeItems) {
      assert.equal(item.source.url, formUrl, item.itemId ?? item.id);
      for (const url of JSON.stringify(item).match(/https?:\/\/[^"\s]+/g) ?? []) assert.equal(url, formUrl);
    }
    const online = helper.checklist.find(item => item.itemId === "account-ready");
    assert.equal(online.source.url, "https://www.uscis.gov/i539online");
    assert.match(online.detail, /without co-applicants/);
    assert.doesNotMatch(JSON.stringify(online), feePattern);
    assert.doesNotMatch(JSON.stringify(helper), /independent filings with separate fees/i);
    assert.equal(helper.feeNote, helper.checklist.find(item => item.itemId === "fee-check").detail);
    assert.match(helper.feeNote, /on the USCIS Form I-539 page/);
    assert.equal(ext.I539_SOURCES.form.url, formUrl);
    assert.ok(helper.sources.some(source => source.url === formUrl));
    // Other top-level copy must not add an unsourced fee statement.
    assert.doesNotMatch(JSON.stringify({ disclaimer: helper.disclaimer, progress: helper.progress }), feePattern);
    assert.doesNotMatch(JSON.stringify(helper), /\$\s?\d/);
  }
});

test("extension view fee links use the same I-539 source", async () => {
  const view = await readFile(new URL("../app/extension-view.tsx", import.meta.url), "utf8");
  const feeParagraphs = [...view.matchAll(/<p(?:\s[^>]*)?>[\s\S]*?<\/p>/g)].map(match => match[0]).filter(paragraph => feePattern.test(paragraph));
  assert.equal(feeParagraphs.length, 2);
  for (const paragraph of feeParagraphs) {
    const links = [...paragraph.matchAll(/href=\{([^}]+)\}/g)].map(match => match[1]);
    assert.deepEqual(links, ["I539_SOURCES.form.url"]);
    assert.doesNotMatch(paragraph, /href=["']/);
  }
});

test("public agent copy permits saved references but never legal deadline determinations", async () => {
  const promptBoundary = "You may repeat saved dates and existing planning references. Never determine eligibility, provide legal advice, or determine legal filing deadlines.";
  const discoveryBoundary = "No eligibility determinations, legal advice, or legal filing deadline determinations. Tools and agents may repeat saved dates and existing planning references.";
  const oldQualification = /(?:filing[- ]date calculations|calculate filing dates)\s+beyond\s+(?:the\s+)?(?:existing\s+)?web\s+(?:action\s+)?plan/i;
  for (const enabled of ["true", "false"]) {
    for (const path of ["/llms.txt", "/agents"]) {
      const response = await publicGet(path, { AGENT_MCP_ENABLED: enabled });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.ok(text.includes(path === "/llms.txt" ? discoveryBoundary : promptBoundary), path);
      assert.doesNotMatch(text, oldQualification);
    }
  }
  const prompt = await readFile(new URL("../docs/agent-prompt.md", import.meta.url), "utf8");
  assert.ok(prompt.includes(promptBoundary), "docs/agent-prompt.md");
  assert.doesNotMatch(prompt, oldQualification);
  // The 2026-12-05 audit is a dated historical record: it keeps the quote audited
  // that day, and may show the old qualification only on that one table row,
  // which must be followed by the dated 2026-12-16 superseded note carrying the
  // current wording.
  const audit = await readFile(new URL("../docs/agent-copy-recheck-2026-12-05.md", import.meta.url), "utf8");
  const auditLines = audit.split("\n");
  const oldRows = auditLines.map((line, index) => ({ line, index })).filter(({ line }) => oldQualification.test(line));
  assert.equal(oldRows.length, 1);
  assert.match(oldRows[0].line, /^\| `docs\/agent-prompt\.md:3`、`:10` \|.*同文件 `:11` 写 "Never determine eligibility, provide legal advice, or calculate filing dates beyond the web action plan\." \| 无 \|$/);
  const note = auditLines.slice(oldRows[0].index + 1, oldRows[0].index + 4).find(line => line.startsWith("> **2026-12-16 更新说明"));
  assert.ok(note, "dated superseded note follows the historical row");
  assert.ok(note.includes(promptBoundary));
  assert.doesNotMatch(note, oldQualification);
});

test("MCP tool descriptions route fee mentions only to the I-539 form page", async () => {
  const response = await worker.fetch(new Request(`${origin}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }), env, ctx);
  assert.equal(response.status, 200);
  const tools = (await response.json()).result.tools;
  assert.equal(tools.length, 12);
  const texts = [];
  const collect = (value, where) => {
    if (typeof value === "string") texts.push({ where, text: value });
    else if (Array.isArray(value)) value.forEach((item, index) => collect(item, `${where}[${index}]`));
    else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) collect(item, `${where}.${key}`);
  };
  for (const tool of tools) collect({ description: tool.description, inputSchema: tool.inputSchema }, tool.name);
  let feeMentions = 0;
  for (const { where, text } of texts) {
    assert.doesNotMatch(text, /\$\s?\d|\bUSD\b|\d+\s*dollars?/i, `${where}: no fee amount`);
    // Any tool text that names i539online must not also carry a fee statement.
    if (/i539online/i.test(text)) assert.doesNotMatch(text, feePattern, `${where}: no fee statement next to i539online`);
    for (const sentence of text.split(/(?<=\.)\s+/)) {
      if (!feePattern.test(sentence)) continue;
      feeMentions += 1;
      // Every link in a fee sentence (with or without scheme/www) must be the I-539 form page.
      const links = sentence.match(/(?:https?:\/\/)?(?:[\w-]+\.)+(?:gov|com|org|net)\/[^\s)"',;]*/gi) ?? [];
      for (const link of links) assert.equal(link.replace(/\.$/, "").replace(/^(?:https?:\/\/)?(?:www\.)?/i, "https://www."), formUrl, `${where}: fee link`);
      assert.doesNotMatch(sentence, /i539online/i, `${where}: fee sentence`);
      assert.match(sentence, /I-539/i, `${where}: fee mention must point to the I-539 page`);
    }
  }
  assert.ok(feeMentions > 0, "get_extension_helper still points fee questions to the I-539 page");
  const helper = tools.find(tool => tool.name === "get_extension_helper");
  assert.match(helper.description, /The filing fee is not stated; check the USCIS I-539 page\./);
});

test("profile-selector documentation matches all 12 real MCP tool schemas", async () => {
  const response = await worker.fetch(new Request(`${origin}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }), env, ctx);
  assert.equal(response.status, 200);
  const tools = (await response.json()).result.tools;
  assert.equal(tools.length, 12);
  const listProfiles = tools.find(tool => tool.name === "list_profiles");
  assert.deepEqual(listProfiles.inputSchema.properties, {});
  assert.deepEqual(listProfiles.inputSchema.required, []);
  assert.equal(listProfiles.inputSchema.additionalProperties, false);
  const scoped = tools.filter(tool => tool.name !== "list_profiles");
  assert.equal(scoped.length, 11);
  for (const tool of scoped) {
    assert.equal(tool.inputSchema.properties.profile.type, "string", tool.name);
    assert.ok(!tool.inputSchema.required.includes("profile"), tool.name);
    assert.match(tool.inputSchema.properties.profile.description, /defaults to your primary profile/);
  }
  const discovery = await (await publicGet("/llms.txt")).text();
  assert.match(discovery, /Except list_profiles, tools accept an optional profile nickname or id \(default: primary profile\)\. list_profiles accepts no arguments\./);
  const guide = await (await publicGet("/agents")).text();
  assert.match(guide, /Except <code>list_profiles<\/code>, which accepts no arguments, tools use your primary profile unless you select another profile by nickname or id\./);
  const doc = await readFile(new URL("../docs/agent-prompt.md", import.meta.url), "utf8");
  for (const text of [guide, doc]) {
    assert.match(text, /Use list_profiles with no arguments to see all profiles in my account\./);
    assert.match(text, /Except list_profiles, tools accept an optional profile nickname or id and default to my primary profile\./);
    assert.doesNotMatch(text, /; tools default to my primary profile|Tools use your primary profile unless you name another profile by nickname\./);
  }
});
