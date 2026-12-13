import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { importTs } from "./helpers/ts-module.mjs";

// Built Worker against real in-memory SQLite with the production migrations
// (same approach as agent-mcp.test.mjs). Synthetic owners and receipts only.
test("pasted case status: server boundary, storage shape, scoping and unchanged manual/MCP paths", async (t) => {
  const DB = sqliteD1();
  for (const name of ["0000_new_maria_hill", "0001_round_ted_forrester", "0002_agent_tokens", "0003_family_profiles", "0004_extension_requested_until", "0008_giant_magneto", "0010_profile_relationship"]) DB.exec(await readFile(new URL(`../drizzle/${name}.sql`, import.meta.url), "utf8"));
  const env = { DB, BUCKET: {}, ASSETS: { fetch: () => new Response("Not found", { status: 404 }) }, AGENT_MCP_ENABLED: "true" };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const web = (owner, path, method = "GET", body) => worker.fetch(new Request(`https://test.local${path}`, {
    method, headers: { ...(owner ? { "oai-authenticated-user-email": owner } : {}), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, ctx);
  const json = async (...args) => { const response = await web(...args); const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value; };
  const events = async (owner, id, profile = "") => (await json(owner, `/api/cases?history=${id}${profile}`)).events;
  const all = async (sql, ...args) => (await DB.prepare(sql).bind(...args).all()).results;
  const one = (sql, ...args) => DB.prepare(sql).bind(...args).first();
  const a = "paste-a@example.test", b = "paste-b@example.test";
  const R = "IOE0900000001";
  await json(a, "/api/profile", "PUT", { displayName: "Primary", lifecycleStage: "H1B", statusSubtype: "H1B" });
  const spouse = (await json(a, "/api/profile", "POST", { displayName: "Spouse", lifecycleStage: "F1", statusSubtype: "F1" })).profile;
  const mine = (await json(a, "/api/cases", "POST", { receiptNumber: R, formType: "I-765" })).case;
  const spouseCase = (await json(a, "/api/cases", "POST", { receiptNumber: "IOE0900000003", formType: "I-539", profileId: spouse.id })).case;
  const pasted = { headline: "Case Was Received", date: "2026-03-05", body: "On March 5, 2026, we received your Form I-765 and mailed you a receipt notice." };

  await t.test("pasted save writes the row headline and a full history event marked user-pasted", async () => {
    const saved = (await json(a, "/api/cases", "PATCH", { id: mine.id, pasted })).case;
    assert.equal(saved.statusText, "Case Was Received");
    assert.equal(saved.statusSource, "user-pasted");
    assert.ok(saved.lastCheckedAt);
    const list = await events(a, mine.id);
    assert.equal(list.length, 2);
    assert.equal(list[0].source, "user-pasted");
    assert.equal(list[0].statusText, "Case Was Received\nStatus date: 2026-03-05\nOn March 5, 2026, we received your Form I-765 and mailed you a receipt notice.");
    const row = await one("SELECT status_text, status_source FROM tracked_cases WHERE id = ?", mine.id);
    assert.deepEqual({ ...row }, { status_text: "Case Was Received", status_source: "user-pasted" });
  });

  await t.test("re-pasting the identical confirmed status refreshes last-checked without a duplicate event", async () => {
    await DB.prepare("UPDATE tracked_cases SET last_checked_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").bind(mine.id).run();
    const again = (await json(a, "/api/cases", "PATCH", { id: mine.id, pasted: { ...pasted, headline: " Case Was  Received " } })).case;
    assert.notEqual(again.lastCheckedAt, "2026-01-01T00:00:00.000Z");
    assert.equal((await events(a, mine.id)).length, 2);
  });

  await t.test("a client can never choose the source", async () => {
    for (const body of [
      { id: mine.id, statusText: "Case Was Approved", source: "uscis_api" },
      { id: mine.id, statusText: "Case Was Approved", statusSource: "uscis_api" },
    ]) {
      const saved = (await json(a, "/api/cases", "PATCH", body)).case;
      assert.equal(saved.statusSource, "user");
    }
    const bad = await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: { ...pasted, source: "uscis_api" } });
    assert.equal(bad.status, 400);
    const both = await web(a, "/api/cases", "PATCH", { id: mine.id, statusText: "x", pasted });
    assert.equal(both.status, 400);
    const sources = (await all("SELECT DISTINCT source FROM case_status_events")).map((row) => row.source).sort();
    assert.deepEqual(sources, ["user", "user-pasted"]);
  });

  await t.test("server re-screens confirmed fields and rejects without echoing", async () => {
    const before = (await events(a, mine.id)).length;
    for (const [field, value] of [
      ["body", "On March 5, 2026, we received the form for A123456789."],
      ["body", "We received it. A-123-456-789"],
      ["body", "SSN 123-45-6789 was provided."],
      ["body", "Our records show 987654321."],
      ["body", "Password: hunter2-Secret"],
      ["body", "Your verification code is 482913."],
      ["headline", "Online access code QX7-2PL"],
      ["body", "Contact person@example.test."],
    ]) {
      const response = await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: { ...pasted, [field]: value } });
      assert.equal(response.status, 400, value);
      const text = await response.text();
      for (const secret of ["A123456789", "123-456-789", "123-45-6789", "987654321", "hunter2", "482913", "QX7-2PL", "person@example.test"]) assert.ok(!text.includes(secret), `echoed ${secret}`);
    }
    const stored = JSON.stringify(await all("SELECT * FROM case_status_events")) + JSON.stringify(await all("SELECT * FROM tracked_cases"));
    for (const secret of ["A123456789", "123-45-6789", "987654321", "hunter2", "482913", "QX7-2PL", "person@example.test"]) assert.ok(!stored.includes(secret), `stored ${secret}`);
    assert.equal((await events(a, mine.id)).length, before);
  });

  await t.test("explicit limits, never silent truncation; mismatched receipts and bad dates refused", async () => {
    const atLimit = { headline: "H".repeat(300), date: null, body: `${"b".repeat(1999)}.` };
    const saved = (await json(a, "/api/cases", "PATCH", { id: mine.id, pasted: atLimit })).case;
    assert.equal(saved.statusText.length, 300);
    assert.equal((await events(a, mine.id))[0].statusText, `${"H".repeat(300)}\n${"b".repeat(1999)}.`, "full confirmed text stored");
    for (const [over, message] of [[{ ...atLimit, body: "b".repeat(2001) }, /2,000 characters/], [{ ...atLimit, headline: "H".repeat(301) }, /300 characters/]]) {
      const response = await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: over });
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, message);
    }
    const mismatch = await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: { ...pasted, body: "On March 5, 2026, we received EAC0900000002." } });
    assert.equal(mismatch.status, 400);
    assert.match((await mismatch.json()).error, /different receipt/);
    assert.equal((await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: { ...pasted, date: "2026-02-30" } })).status, 400);
    assert.equal((await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: { headline: "" } })).status, 400);
    assert.equal((await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: "Case Was Received" })).status, 400);
    const matching = (await json(a, "/api/cases", "PATCH", { id: mine.id, pasted: { ...pasted, body: `On March 6, 2026, we updated ${R}.` } })).case;
    assert.equal(matching.statusSource, "user-pasted");
  });

  await t.test("fix round: review inputs and adversarial payloads are refused without storing or echoing", async () => {
    const before = JSON.stringify(await all("SELECT * FROM case_status_events")) + JSON.stringify(await all("SELECT * FROM tracked_cases"));
    const raw = (body) => worker.fetch(new Request("https://test.local/api/cases", {
      method: "PATCH", headers: { "oai-authenticated-user-email": a, "content-type": "application/json" }, body,
    }), env, ctx);
    // Concrete inputs from the 2026-12-13 review (B1, B2, B4).
    for (const [value, secret] of [
      [{ headline: "ZX81-QQ-1234", date: "2026-03-05", body: "Online Access Code:\nOn March 5, 2026, we received your case." }, "ZX81"],
      [{ headline: "Case Was Received", date: "2026-03-05", body: "Password:\nhunter2-Secret!\nOn March 5, 2026, we received your case." }, "hunter2"],
      [{ headline: "Case Was Received", date: "2026-03-05", body: "Social Security Number:\nQQ-SECRET-77" }, "QQ-SECRET"],
      [{ headline: "Case Was Received", date: "2026-03-05", body: "Your verification\ncode is 482913." }, "482913"],
      [{ headline: "Case Was Received", body: "On March 5, 2026, we received it for A# 123-456-789." }, "123-456-789"],
      [{ headline: "Case Was Received", body: "On March 5, 2026, we received it for A No. 123-456-789." }, "123-456-789"],
      [{ headline: "Case Was Received", body: "On March 5, 2026, ref 123\u201345\u20136789." }, "6789"],
      [{ headline: "Case Was Received", body: "On March 5, 2026, ref 123.45.6789." }, "6789"],
      [{ headline: "Case Was Received", body: "On March 5, 2026, ref ID-123456789." }, "123456789"],
      [{ headline: "Case Was Received", body: "pass\u00adword: hunter2" }, "hunter2"],
      [{ headline: "Case Was Received", body: "Recovery code: ABCD-EFGH" }, "ABCD-EFGH"],
      [{ headline: "Case Was Received", date: "2026-03-05", body: "On March 5, 2026, we received EAC-21-123-50001." }, "EAC-21"],
      [{ headline: "Case Was Received", date: "2026-03-05", body: "On March 5, 2026, we received EAC\u20130900000002." }, "EAC"],
    ]) {
      const response = await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: value });
      assert.equal(response.status, 400, JSON.stringify(value));
      assert.ok(!(await response.text()).includes(secret), `echoed ${secret}`);
    }
    // Type-confused and prototype-shaped payloads.
    for (const pastedValue of [null, [], 123, true, "Case Was Received", { headline: ["Case Was Received"] }, { headline: "Case Was Received", body: null },
      { headline: "Case Was Received", date: 20260305 }, { headline: "Case Was Received", date: { iso: "2026-03-05" } }, { headline: 1 }, {}]) {
      assert.equal((await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: pastedValue })).status, 400, JSON.stringify(pastedValue));
    }
    for (const body of [
      `{"id":"${mine.id}","pasted":{"headline":"Case Was Received","__proto__":{"source":"uscis_api"}}}`,
      `{"id":"${mine.id}","pasted":{"headline":"Case Was Received","constructor":{"prototype":{"x":1}}}}`,
      `{"id":"${mine.id}","pasted":{"headline":"Case Was Received","prototype":1}}`,
      `{"id":"${mine.id}","statusText":null,"pasted":{"headline":"Case Was Received"}}`,
    ]) {
      const response = await raw(body);
      assert.equal(response.status, 400, body);
    }
    // Malformed JSON keeps the route's existing generic failure (shared with the typed path).
    assert.ok(!(await raw(`{"id":"${mine.id}","pasted":`)).ok);
    assert.equal(({}).source, undefined, "no prototype pollution");
    const after = JSON.stringify(await all("SELECT * FROM case_status_events")) + JSON.stringify(await all("SELECT * FROM tracked_cases"));
    assert.equal(after, before, "nothing stored by any refused request");
  });

  await t.test("second fix round: chained/qualified labels refused; tracking, phone and prose text saved as pasted", async () => {
    const before = JSON.stringify(await all("SELECT * FROM case_status_events"));
    for (const [body, secret] of [
      ["A-Number:\nOnline Access Code:\nZX81-QQ-1234\nOn March 5, 2026, we received your case.", "ZX81"],
      ["Old Password:\nNew Password:\nhunter2-Secret!\nOn March 5, 2026, we received your case.", "hunter2"],
      ["Online Access Code *:\nZX81-QQ-1234\nOn March 5, 2026, we received your case.", "ZX81"],
      ["Password (required):\nhunter2-Secret!\nOn March 5, 2026, we received your case.", "hunter2"],
      ["On March 5, 2026, we noted a no. 12345678.", "12345678"],
      ["On March 5, 2026, we noted A No. \u2013 12345678.", "12345678"],
      ["On March 5, 2026, we noted A-1234-5678.", "5678"],
    ]) {
      const response = await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: { headline: "Case Was Received", body } });
      assert.equal(response.status, 400, body);
      assert.ok(!(await response.text()).includes(secret));
    }
    assert.equal(JSON.stringify(await all("SELECT * FROM case_status_events")), before, "nothing stored by refused requests");
    for (const body of [
      "On March 5, 2026, we mailed your card via USPS Registered Mail, tracking RA123456789US.",
      "On March 5, 2026, we assigned your inquiry referral number T1B123456789MSC to an officer.",
      "On March 5, 2026, we received your case. For TTY 8007671833 call USCIS.",
      "On March 5, 2026, we mailed your card. Your DHL tracking number was 1234567890.",
      "On March 5, 2026, see https://egov.uscis.gov/casestatus/ref1234567890abc for details.",
      "On March 5, 2026, we mailed your card, tracking 9400 111 222 333 4444.",
      "On March 5, 2026, we mailed your card. If you requested a Social Security card, it will arrive separately.",
      "On March 5, 2026, we estimate 1\u00bd months for Form I-765 \u2014 Application for Employment Authorization\u2026",
    ]) {
      const saved = (await json(a, "/api/cases", "PATCH", { id: mine.id, pasted: { headline: "Case Was Received", date: "2026-03-05", body } })).case;
      assert.equal(saved.statusSource, "user-pasted");
      const [latest] = await events(a, mine.id);
      assert.equal(latest.statusText, `Case Was Received\nStatus date: 2026-03-05\n${body}`, body);
    }
  });

  await t.test("third fix round: r3 labelled secrets refused; what the parser offers never stores them; prose saved as pasted", async () => {
    const { parsePastedStatus } = await importTs("lib/case-paste.ts");
    const DATED = "On March 5, 2026, we received your case.";
    const before = JSON.stringify(await all("SELECT * FROM case_status_events"));
    const leaks = [
      [`2FA Code:\nZX81-QQ-1234\n${DATED}`, "ZX81"],
      [`OTP Code:\nZX81-QQ-1234\n${DATED}`, "ZX81"],
      [`MFA Code:\nZX81-QQ-1234\n${DATED}`, "ZX81"],
      [`2FA Backup Code:\nZX81-QQ-1234\n${DATED}`, "ZX81"],
      [`2FA Verification Code:\nZX81-QQ-1234\n${DATED}`, "ZX81"],
      [`Online Access Code\nZX81 QQ 1234\n${DATED}`, "ZX81"],
      [`Backup Code\nABCD 1234 EFGH 5678\n${DATED}`, "EFGH"],
      [`Recovery Code\nK7M9 P2Q4\n${DATED}`, "K7M9"],
      ["USCIS Online Account No.:\n0000-1234-5678", "0000-1234-5678"],
      [`USCIS Online Account No.:\nA-SECRET-77\n${DATED}`, "SECRET"],
      ["Alien Registration No.:\n000012345678", "000012345678"],
      [`A No. *: 12345678\n${DATED}`, "12345678"],
      [`A No. (if any): 12345678\n${DATED}`, "12345678"],
      [`Password: (required)\nhunter2-Secret!\n${DATED}`, "hunter2"],
      [`Online Access Code: (12 chars)\nZX81-QQ-1234\n${DATED}`, "ZX81"],
      [`Password [required]:\nhunter2-Secret!\n${DATED}`, "hunter2"],
      ["On March 5, 2026, we noted a-1234-5678.", "a-1234-5678"],
      ["On March 5, 2026, we noted a-123-456-789.", "a-123-456-789"],
      ["On March 5, 2026, we noted a no. 12-345-678.", "12-345-678"],
      ["Passphrase: hunter2-Secret!", "hunter2"],
      ["PIN: 482913", "482913"],
      [`A-Number:\nOnline Access\nCode:\nZX81-QQ-1234\n${DATED}`, "ZX81"],
    ];
    for (const [body, secret] of leaks) {
      const response = await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: { headline: "Case Was Received", body } });
      assert.equal(response.status, 400, body);
      assert.ok(!(await response.text()).includes(secret));
    }
    for (const receipt of ["ioe-09-000-00002", "eac-21-123-50001", "eac 21 123 50001", "ZLA-2112350001"]) {
      const response = await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: { headline: "Case Was Received", body: `On March 5, 2026, we received ${receipt}.` } });
      assert.equal(response.status, 400, receipt);
    }
    assert.equal(JSON.stringify(await all("SELECT * FROM case_status_events")), before, "nothing stored by refused requests");
    // End to end: whatever the parser offers for a leaking paste never stores
    // the secret (only rows written from here on are checked).
    const { mark } = await one("SELECT COALESCE(MAX(rowid), 0) AS mark FROM case_status_events");
    for (const [body, secret] of leaks) {
      const out = parsePastedStatus(`Case Was Received\n${body}`, R);
      if (!out.headline) continue;
      const response = await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: { headline: out.headline, date: out.date, body: out.body } });
      assert.ok([200, 400].includes(response.status), body);
      assert.ok(!JSON.stringify(await all("SELECT * FROM case_status_events WHERE rowid > ?", mark)).includes(secret), body);
      assert.ok(!JSON.stringify(await all("SELECT status_text FROM tracked_cases WHERE id = ?", mine.id)).includes(secret), body);
    }
    for (const [headline, body] of [
      ["Case Was Received", "On March 5, 2026, we received your case for the 2025 2026 school year."],
      ["Case Was Approved", "On March 5, 2026, we approved your Form I-485. A number of notices may follow."],
      ["Case Was Received", "On March 5, 2026, we received your case. Pin this notice somewhere safe."],
      ["Card Was Mailed To Me", "On March 5, 2026, we mailed your card, tracking 9400 111 222 333 4444."],
    ]) {
      const saved = (await json(a, "/api/cases", "PATCH", { id: mine.id, pasted: { headline, date: "2026-03-05", body } })).case;
      assert.equal(saved.statusSource, "user-pasted");
      const [latest] = await events(a, mine.id);
      assert.equal(latest.statusText, `${headline}\nStatus date: 2026-03-05\n${body}`, body);
    }
  });

  await t.test("fourth fix round: r4 colon-less No./bracketed labels refused; parser output never stores them; headlines saved", async () => {
    const { parsePastedStatus } = await importTs("lib/case-paste.ts");
    const DATED = "On March 5, 2026, we received your case.";
    const before = JSON.stringify(await all("SELECT * FROM case_status_events"));
    const leaks = [
      ["USCIS Online Account No.\n0000-1234-5678", "0000-1234-5678"],
      [`USCIS Online Account No.\nA-SECRET-77\n${DATED}`, "SECRET"],
      ["Alien Registration No.\n000012345678", "000012345678"],
      ["A-No.\n000012345678", "000012345678"],
      ["A No.\n000012345678", "000012345678"],
      ["PIN No.\n4829", "4829"],
      [`Social Security No.\nXXX-XX-6789\n${DATED}`, "6789"],
      [`Access Code No.\nZX81-QQ-1234\n${DATED}`, "ZX81"],
      [`Social Security Number [if any]:\nXXX-XX-6789\n${DATED}`, "6789"],
      [`SSN [optional]: XXX-XX-6789\n${DATED}`, "6789"],
      [`Pin (4 digits): 4829\n${DATED}`, "4829"],
      [`pin *: 4829\n${DATED}`, "4829"],
    ];
    for (const [body, secret] of leaks) {
      const response = await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: { headline: "Case Was Received", body } });
      assert.equal(response.status, 400, body);
      assert.ok(!(await response.text()).includes(secret));
    }
    assert.equal(JSON.stringify(await all("SELECT * FROM case_status_events")), before, "nothing stored by refused requests");
    const { mark } = await one("SELECT COALESCE(MAX(rowid), 0) AS mark FROM case_status_events");
    for (const [body, secret] of leaks) {
      for (const text of [body, `Case Was Received\n${body}`]) {
        const out = parsePastedStatus(text, R);
        if (!out.headline) continue;
        const response = await web(a, "/api/cases", "PATCH", { id: mine.id, pasted: { headline: out.headline, date: out.date, body: out.body } });
        assert.ok([200, 400].includes(response.status), text);
        assert.ok(!JSON.stringify(await all("SELECT * FROM case_status_events WHERE rowid > ?", mark)).includes(secret), text);
        assert.ok(!JSON.stringify(await all("SELECT status_text FROM tracked_cases WHERE id = ?", mine.id)).includes(secret), text);
      }
    }
    for (const [headline, body] of [
      ["Form G-28 Was Rejected Because It Was Improperly Filed", "On March 5, 2026, we rejected your Form G-28 because it was improperly filed."],
      ["U.S. Citizenship Application Received", "On March 5, 2026, we received your Form N-400."],
      ["Se Recibió el Caso", "El 5 de marzo de 2026, recibimos su caso."],
      ["Case Was Received", "On March 5, 2026, we reviewed Part A No. 1 of your application."],
    ]) {
      const out = parsePastedStatus(`Change Password\n${headline}\n${body}`, R);
      assert.equal(out.headline, headline);
      const saved = (await json(a, "/api/cases", "PATCH", { id: mine.id, pasted: { headline: out.headline, date: out.date, body: out.body } })).case;
      assert.equal(saved.statusSource, "user-pasted");
      const [latest] = await events(a, mine.id);
      assert.equal(latest.statusText, out.date ? `${headline}\nStatus date: ${out.date}\n${body}` : `${headline}\n${body}`, body);
    }
  });

  await t.test("owner and profile scoping match the existing path", async () => {
    assert.equal((await web(b, "/api/cases", "PATCH", { id: mine.id, pasted })).status, 404);
    assert.equal((await web(a, "/api/cases", "PATCH", { id: spouseCase.id, pasted })).status, 404, "primary scope cannot write a spouse case");
    assert.equal((await web(a, "/api/cases", "PATCH", { id: mine.id, pasted, profileId: spouse.id })).status, 404);
    assert.equal((await web(a, "/api/cases", "PATCH", { id: mine.id, pasted, profileId: "no-such-profile" })).status, 404);
    const spouseSaved = (await json(a, "/api/cases", "PATCH", { id: spouseCase.id, pasted: { headline: "Case Was Received" }, profileId: spouse.id })).case;
    assert.equal(spouseSaved.statusSource, "user-pasted");
    const own = await one("SELECT owner, profile_id FROM case_status_events WHERE case_id = ? AND source = 'user-pasted'", spouseCase.id);
    assert.deepEqual({ ...own }, { owner: a, profile_id: spouse.id });
    assert.equal((await one("SELECT COUNT(*) AS n FROM case_status_events WHERE owner = ?", b)).n, 0);
  });

  await t.test("manual web path unchanged: source user, 300-character cap, duplicate suppression", async () => {
    const manual = (await json(a, "/api/cases", "PATCH", { id: mine.id, statusText: "Typed Status" })).case;
    assert.equal(manual.statusSource, "user");
    const count = (await events(a, mine.id)).length;
    await json(a, "/api/cases", "PATCH", { id: mine.id, statusText: "Typed Status" });
    assert.equal((await events(a, mine.id)).length, count);
    const long = (await json(a, "/api/cases", "PATCH", { id: mine.id, statusText: "z".repeat(400) })).case;
    assert.equal(long.statusText.length, 300, "existing manual limit kept (the web input caps typing at 300)");
  });

  await t.test("MCP update_case_status still records source user and lists user-pasted plainly", async () => {
    const token = (await json(a, "/api/agent-tokens", "POST", { label: "paste test", scopes: "write" })).token;
    const rpc = async (method, params) => (await (await worker.fetch(new Request("https://test.local/mcp", {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }), env, ctx)).json()).result;
    const tools = (await rpc("tools/list", {})).tools;
    assert.match(tools.find((tool) => tool.name === "list_cases").description, /user-pasted for text the user copied from the official page and confirmed.*none is evidence of a live USCIS connection/);
    assert.equal(tools.find((tool) => tool.name === "update_case_status").inputSchema.properties.statusText.maxLength, 300);
    const updated = await rpc("tools/call", { name: "update_case_status", arguments: { receiptNumber: R, statusText: "Agent Recorded Status" } });
    assert.equal(updated.structuredContent.case.statusSource, "user");
    await json(a, "/api/cases", "PATCH", { id: mine.id, pasted });
    const listed = await rpc("tools/call", { name: "list_cases", arguments: {} });
    assert.equal(listed.structuredContent.cases.find((entry) => entry.receiptNumber === R).statusSource, "user-pasted");
  });
});
