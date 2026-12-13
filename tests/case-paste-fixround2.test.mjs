import assert from "node:assert/strict";
import test from "node:test";
import { importTs } from "./helpers/ts-module.mjs";

// Second fix round for the paste re-review (2026-12-13). Every concrete input
// from the re-review is reproduced here, for leaks (must be removed and
// refused at save) and for false positives (must parse and save as pasted).
// Synthetic data only.
const { parsePastedStatus: parse, validateConfirmedStatus: validate, PastedStatusError, findSensitive, receiptsIn, receiptMatch, cleanPastedText } =
  await importTs("lib/case-paste.ts");

const R = "IOE0900000001";
const everything = (out) => JSON.stringify(out);
const rejects = (input, pattern = /looks like/) =>
  assert.throws(() => validate(input, R), (error) => error instanceof PastedStatusError && pattern.test(error.message), JSON.stringify(input));
const DATED = "On March 5, 2026, we received your case.";

// Parses, checks the body survives unchanged with nothing flagged or blocked,
// and checks the confirmed fields save exactly as shown.
function savesVerbatim(headline, body) {
  const out = parse(`${headline}\n${body}`, R);
  assert.deepEqual(out.sensitive, [], body);
  assert.deepEqual(out.blocks, [], body);
  assert.equal(out.receipt === "mismatch", false, body);
  assert.equal(out.headline, headline, body);
  assert.equal(out.body, body, body);
  assert.deepEqual(findSensitive(body), [], body);
  const saved = validate({ headline: out.headline, date: out.date, body: out.body }, R);
  assert.equal(saved.headline, headline);
  assert.equal(saved.body, body);
}

test("B1: consecutive label-only lines pass the value removal down the chain", () => {
  for (const [text, secret, type] of [
    [`Case Was Received\nA-Number:\nOnline Access Code:\nZX81-QQ-1234\n${DATED}`, "ZX81-QQ-1234", "a-number"],
    [`Case Was Received\nOld Password:\nNew Password:\nhunter2-Secret!\n${DATED}`, "hunter2", "password"],
    [`Case Was Received\nA-Number:\n\nOnline Access Code:\n\n\nZX81-QQ-1234\n${DATED}`, "ZX81-QQ-1234", "a-number"],
    [`Case Was Received\nPassword:\nConfirm Password:\nVerification Code:\nQQ-SECRET-77\n${DATED}`, "QQ-SECRET-77", "password"],
  ]) {
    const out = parse(text, R);
    assert.ok(!everything(out).includes(secret), `${JSON.stringify(text)} leaked`);
    assert.ok(out.sensitive.includes(type), text);
    assert.equal(out.headline, "Case Was Received", text);
    assert.equal(out.body, DATED, text);
    rejects({ headline: "Case Was Received", body: text.split("\n").slice(1).join("\n") });
  }
});

test("B1: required-field marks and parenthetical qualifiers still make a label", () => {
  for (const [label, secret] of [
    ["Online Access Code *:", "ZX81-QQ-1234"],
    ["Password (required):", "hunter2-Secret!"],
    ["Password*", "hunter2-Secret!"],
    ["Password *", "hunter2-Secret!"],
    ["Online Access Code (OAC):", "ZX81-QQ-1234"],
    ["Online Access Code (OAC)", "ZX81-QQ-1234"],
    ["A-Number (if any):", "A-SECRET-77"],
    ["Social Security Number (SSN) *", "QQ-SECRET-77"],
  ]) {
    for (const text of [`${label}\n${secret}\n${DATED}`, `Case Was Received\n${label}\n${secret}\n${DATED}`]) {
      const out = parse(text, R);
      assert.ok(!everything(out).includes(secret), `${JSON.stringify(text)} leaked`);
      assert.equal(out.body, DATED, text);
      assert.notEqual(out.headline, secret, text);
      rejects({ headline: "Case Was Received", body: `${label}\n${secret}` });
    }
  }
});

test("B1: a label with no colon still takes a token or lowercase value line", () => {
  for (const [text, secret] of [
    [`Case Was Received\nPassword\nhunter2-Secret!\n${DATED}`, "hunter2"],
    [`Case Was Received\nOnline Access Code\nZX81-QQ-1234\n${DATED}`, "ZX81"],
    [`Case Was Received\nPassword\ncorrect horse battery staple\n${DATED}`, "horse"],
  ]) {
    const out = parse(text, R);
    assert.ok(!everything(out).includes(secret), text);
    assert.equal(out.headline, "Case Was Received");
    assert.equal(out.body, DATED);
  }
});

test("NIT 2: a line removed as a label's value is never read as the current status", () => {
  const out = parse(`Password:\nYour Current Status: hunter2-Secret!\n${DATED}`, R);
  assert.ok(!everything(out).includes("hunter2"));
  assert.ok(out.sensitive.includes("password"));
  const ok = parse(`Your Current Status: Case Was Received\n${DATED}`, R);
  assert.equal(ok.headline, "Case Was Received");
});

test("B2: numbers inside tracking, referral and I-94 identifiers are kept and save", () => {
  savesVerbatim("Card Was Mailed To Me", "On March 5, 2026, we mailed your card via USPS Registered Mail, tracking RA123456789US.");
  savesVerbatim("Case Was Received", "On March 5, 2026, we assigned your inquiry referral number T1B123456789MSC to an officer.");
  savesVerbatim("Case Was Received", "On March 5, 2026, we received service request SR123456789 and I-94 number 123456789A1.");
  savesVerbatim("Card Was Mailed To Me", "On March 5, 2026, we mailed your card, tracking 9400 111 222 333 4444.");
  savesVerbatim("Card Was Mailed To Me", "On March 5, 2026, we mailed your card, tracking 9400 1111 2222 3333 4444 55.");
});

test("B2: a word before a phone, tracking number or URL token is not a receipt", () => {
  for (const body of [
    "On March 5, 2026, we received your case. For TTY 8007671833 call USCIS.",
    "On March 5, 2026, we mailed your card. Your DHL tracking number was 1234567890.",
    "On March 5, 2026, see https://egov.uscis.gov/casestatus/ref1234567890abc for details.",
    "On March 5, 2026, we received your case. Call via 8003755283 or use 8003755283.",
    "On March 5, 2026, see build ver2026030501beta.",
    "On March 5, 2026, we received your case. TTY 800-767-1833.",
  ]) {
    assert.deepEqual(receiptsIn(body), [], body);
    savesVerbatim(body.includes("mailed") ? "Card Was Mailed To Me" : "Case Was Received", body);
  }
});

test("B2 balance: real receipts and standalone ID-shaped numbers are still caught", () => {
  for (const body of [
    "On March 5, 2026, we received EAC2112350001.",
    "On March 5, 2026, we received eac2112350001.",
    "On March 5, 2026, we received EAC-21-123-50001.",
    "On March 5, 2026, we received EAC 21 123 50001.",
    "On March 5, 2026, we received EAC 2112350001.",
    "On March 5, 2026, we received WAC-2112350001.",
    "On March 5, 2026, we received ABC-21-123-50001.",
    "On March 5, 2026, we received ＥＡＣ０９０００００００２.",
  ]) {
    assert.equal(receiptMatch(body, R), "mismatch", body);
    assert.ok(parse(`Case Was Received\n${body}`, R).blocks.includes("receipt-mismatch"), body);
    assert.throws(() => validate({ headline: "Case Was Received", body }, R), /different receipt/, body);
  }
  assert.equal(receiptMatch("We received IOE0900000001, IOE-09-000-00001 and ioe0900000001.", R), "match");
  for (const [text, type] of [
    ["Reference 123456789 is on file.", "id-number"],
    ["Ref: 123-456-789.", "id-number"],
    ["Ref 123 456 789.", "id-number"],
    ["ID-123456789", "id-number"],
    ["123456789-A", "id-number"],
    ["Also 123 45 6789 was mentioned.", "ssn"],
    ["123-45-6789", "ssn"],
    ["Your SSN is 123 45 6789.", "ssn"],
  ]) {
    assert.ok(findSensitive(text).includes(type), text);
    rejects({ headline: "Case Was Received", body: text });
  }
});

test("SF1: stored text keeps the pasted dashes, fractions, ellipses and full-width punctuation", () => {
  for (const body of [
    "On March 5, 2026, we estimate 1½ months for Form I-765 — Application for Employment Authorization.",
    "On March 5, 2026, we scheduled interviews for March 1–5 and approved—and mailed—your card…",
    "中文测试，状态：已批准（请查收）！",
  ]) {
    const out = parse(`Case Was Approved\n${body}`, R);
    assert.equal(out.body, body, body);
    assert.deepEqual(out.sensitive, []);
    assert.equal(validate({ headline: "Case Was Approved", body }, R).body, body);
  }
  assert.equal(parse("Case Was Approved\nOn March 5, 2026, we approved it.", R).date, "2026-03-05");
  // Full-width dates still read through the screening view, but the stored text is not rewritten.
  const wide = parse("Case Was Approved\nOn March ５, ２０２６, we approved it.", R);
  assert.equal(wide.date, "2026-03-05");
  assert.equal(wide.body, "On March ５, ２０２６, we approved it.");
  // Screening still sees through full-width and Unicode-dash secrets in stored text.
  rejects({ headline: "Case Was Received", body: "ref １２３–４５–６７８９." });
  rejects({ headline: "Case Was Received", body: "Ｐａｓｓｗｏｒｄ: x" });
  assert.equal(cleanPastedText("Form I‑765"), "Form I‑765");
});

test("SF2: navigation links, wrapped headings and prose are not treated as secrets", () => {
  for (const nav of ["Change Password", "Reset Password", "Forgot Password?"]) {
    const out = parse(`${nav}\nCase Was Received\n${DATED}`, R);
    assert.equal(out.headline, "Case Was Received", nav);
    assert.equal(out.body, DATED, nav);
  }
  for (const [first, second] of [
    ["Form I-140 Schedule A", "Number of beneficiaries: 1."],
    ["Form I-140 Schedule A", "No. 2 was approved on March 5, 2026."],
    ["Online Access", "Code 3 biometrics appointment was scheduled for March 5, 2026."],
  ]) {
    const text = `${first}\n${second}`;
    assert.deepEqual(findSensitive(text), [], text);
    const out = parse(`Case Was Approved\n${text}`, R);
    assert.ok(everything(out).includes(second), text);
    validate({ headline: "Case Was Approved", body: text }, R);
  }
  for (const text of ["2025-2026", "Section 245 03 2026", "Form I 765 03 2026", "Part A. 1234567", "a 1.500.000"]) {
    assert.deepEqual(findSensitive(text), [], text);
  }
  savesVerbatim("Case Was Received", "On March 5, 2026, we received your case under Section 245 03 2026.");
  savesVerbatim("Case Was Received", "On March 5, 2026, we received your Form I 765 03 2026.");
  savesVerbatim("Case Was Received", "On March 5, 2026, see Part A. 1234567 of the form.");
  savesVerbatim("Case Was Received", "On March 5, 2026, we noted a 1.500.000 total.");
  savesVerbatim("Card Was Mailed To Me", "On March 5, 2026, we mailed your card. If you requested a Social Security card, it will arrive separately.");
  savesVerbatim("Card Was Mailed To Me", "On March 5, 2026, we sent your information to the Social Security Administration.");
});

test("SF2 balance: labelled SSN and wrapped labels with values are still removed", () => {
  for (const text of ["Social Security Number: QQ-77", "SSN: QQ-77", "Social Security #QQ-77", "Social Security: QQ-77", "Your Social Security number is QQ-77."]) {
    assert.deepEqual(findSensitive(text), ["ssn"], text);
  }
  assert.deepEqual(findSensitive("Form I-140 Schedule A\nNumber: 12345678"), ["a-number"]);
  assert.deepEqual(findSensitive("Your Online Access\nCode is ZX81-QQ."), ["code"]);
});

test("SF3: A No. variants with 7-8 digit A-Numbers are caught", () => {
  for (const text of ["a no. 12345678", "a no. 1234567", "A No. - 12345678", "A No. – 12345678", "A-1234-5678", "A No.: 12345678"]) {
    assert.ok(findSensitive(text).includes("a-number"), text);
    rejects({ headline: "Case Was Received", body: `On March 5, 2026, we noted ${text}.` });
    assert.ok(!everything(parse(`Case Was Received\nOn March 5, 2026, we noted ${text}.`, R)).includes("5678"), text);
  }
  assert.deepEqual(findSensitive("This is a no. 1 priority."), []);
});

test("NIT 1: screening many lines stays linear", () => {
  const start = performance.now();
  findSensitive("a\n".repeat(5000));
  parse("Case\n".repeat(2000), R);
  assert.ok(performance.now() - start < 250);
});
