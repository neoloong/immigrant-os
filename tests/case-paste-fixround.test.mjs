import assert from "node:assert/strict";
import test from "node:test";
import { importTs } from "./helpers/ts-module.mjs";

// Fix round for the independent paste review (2026-12-13). Every concrete
// failing input from the review is reproduced here. Synthetic data only.
const {
  parsePastedStatus: parse, validateConfirmedStatus: validate, PastedStatusError, findSensitive,
  receiptMatch, cleanPastedText, screeningText, fieldLengthIssues, eventDateLine, PASTE_LIMITS,
} = await importTs("lib/case-paste.ts");

const R = "IOE0900000001";
const everything = (out) => JSON.stringify(out);
const rejects = (input, pattern = /looks like/) => assert.throws(() => validate(input, R), (error) => error instanceof PastedStatusError && pattern.test(error.message));

test("B1: a sensitive label on its own line also drops the value line below it", () => {
  const code = parse("Online Access Code:\nZX81-QQ-1234\nOn March 5, 2026, we received your case.", R);
  assert.ok(!everything(code).includes("ZX81-QQ-1234"), "value under the label is not kept");
  assert.notEqual(code.headline, "ZX81-QQ-1234");
  assert.deepEqual(code.sensitive, ["code"]);
  assert.equal(code.body, "On March 5, 2026, we received your case.");

  const password = parse("Case Was Received\nPassword:\nhunter2-Secret!\nOn March 5, 2026, we received your case.", R);
  assert.ok(!everything(password).includes("hunter2"));
  assert.equal(password.headline, "Case Was Received");
  assert.equal(password.body, "On March 5, 2026, we received your case.");
  assert.equal(password.date, "2026-03-05");

  for (const label of ["Password", "Verification code", "A-Number:", "Social Security Number:", "Backup code =", "Alien Registration Number #"]) {
    const out = parse(`Case Was Received\n${label}\nQQ-SECRET-77\nOn March 5, 2026, we received your case.`, R);
    assert.ok(!everything(out).includes("QQ-SECRET-77"), label);
    assert.equal(out.body, "On March 5, 2026, we received your case.", label);
  }
  // Blank lines between label and value (copied <dt>/<dd>) do not protect the value.
  assert.ok(!everything(parse("Case Was Received\nPassword:\n\n\nhunter2-Secret!\nOn March 5, 2026, we received it.", R)).includes("hunter2"));
});

test("B1: a line that only mentions a label in passing keeps the next line", () => {
  const out = parse("Case Was Received\nNever share your password with anyone.\nOn March 5, 2026, we received your case.", R);
  assert.equal(out.headline, "Case Was Received");
  assert.equal(out.body, "On March 5, 2026, we received your case.");
  assert.equal(out.date, "2026-03-05");
  const bareCode = parse("Case Was Received\n482913\nOn March 5, 2026, we received your case.", R);
  assert.equal(bareCode.body, "On March 5, 2026, we received your case.", "a bare code line is not a label");
});

test("B1: multi-word labels wrapped across lines are caught on client and server", () => {
  assert.deepEqual(findSensitive("Your verification\ncode is 482913."), ["code"]);
  rejects({ headline: "Case Was Received", date: "2026-03-05", body: "Your verification\ncode is 482913." });
  for (const [first, second, type] of [
    ["Please enter your one-time", "code 77Q2 to continue.", "code"],
    ["Your Social", "Security number is on file.", "ssn"],
    ["Your Alien Registration", "Number appears on the notice.", "a-number"],
    ["Your USCIS Online", "Account Number is shown.", "a-number"],
    ["Use your two-factor", "code now.", "code"],
  ]) {
    const text = `${first}\n${second}`;
    assert.deepEqual(findSensitive(text), [type], text);
    const out = parse(`Case Was Received\n${text}\nOn March 5, 2026, we received your case.`, R);
    assert.ok(!everything(out).includes(second.split(" ")[1]) || type !== "code", text);
    assert.ok(!out.body.includes(first) && !out.body.includes(second), text);
  }
  // Wrapped label followed by its value on a third line.
  const three = parse("Case Was Received\nYour verification\ncode:\nQX-77\nOn March 5, 2026, we received it.", R);
  assert.ok(!everything(three).includes("QX-77"));
});

test("B2: A-Number, SSN, ID and code variants are screened (client and server)", () => {
  const cases = [
    ["On March 5, 2026, we received it for A# 123-456-789.", "a-number"],
    ["On March 5, 2026, we received it for A#: 123-456-789.", "a-number"],
    ["On March 5, 2026, we received it for A No. 123-456-789.", "a-number"],
    ["On March 5, 2026, we received it for A# 12345678.", "a-number"],
    ["On March 5, 2026, we received it for A1234567.", "a-number"],
    ["On March 5, 2026, ref 123–45–6789.", "ssn"],
    ["On March 5, 2026, ref 123‑45‑6789.", "ssn"],
    ["On March 5, 2026, ref A–123–456–789.", "a-number"],
    ["On March 5, 2026, ref A—123−456‐789.", "a-number"],
    ["On March 5, 2026, ref 123.45.6789.", "ssn"],
    ["On March 5, 2026, ref 123 45 6789.", "ssn"],
    ["On March 5, 2026, ref 123　45　6789.", "ssn"],
    ["pass­word: hunter2", "password"],
    ["On March 5, 2026, ref ID-123456789.", "id-number"],
    ["On March 5, 2026, ref 123456789-A.", "id-number"],
    ["On March 5, 2026, ref １２３４５６７８９.", "id-number"],
    ["482 913", "code"],
    ["482-913", "code"],
    ["Backup code: 1234-5678", "code"],
    ["Recovery code: ABCD-EFGH", "code"],
    ["Two-factor code: 482913", "code"],
    ["2-step code: 482913", "code"],
  ];
  for (const [text, type] of cases) {
    assert.ok(findSensitive(text).includes(type), `${JSON.stringify(text)} -> ${type}`);
    rejects({ headline: "Case Was Received", date: "2026-03-05", body: text });
    const out = parse(`Case Was Received\n${text}`, R);
    assert.ok(out.sensitive.includes(type), JSON.stringify(text));
    for (const secret of ["123-456-789", "12345678", "1234567", "6789", "hunter2", "123456789", "482 913", "482-913", "1234-5678", "ABCD-EFGH", "482913"]) {
      assert.ok(!everything(out).includes(secret), `${JSON.stringify(text)} leaked ${secret}`);
    }
  }
});

test("B2: false-positive guard: ordinary status prose still parses and saves", () => {
  const ordinary = [
    "On March 5, 2026, we received your Form I-765, Application for Employment Authorization, Receipt Number IOE0900000001, and mailed you a receipt notice.",
    "We received a number of documents and sent you a number of notices.",
    "If you have questions, call 1-800-375-5283 or 800-375-5283.",
    "On May 1, 2026, we mailed your card. The tracking number is 9400 1118 9922 3344 5566 77.",
    "We mailed your new card. USPS tracking 9205590164917312751089.",
    "We approved your Form I-485 under section 245(a) of the INA on April 20, 2026.",
    "Please respond to the request for evidence within 87 days, by June 30, 2026.",
    "Use Form I-130A and Form I-864 Section 2. Our office uses a 2-step review.",
    "The fee was $1,440.00 and we received 2 photos.",
    "Your access to the USCIS Contact Center is unchanged. Online access is available.",
    "Plan A was reviewed. A new notice will follow.",
  ];
  for (const sentence of ordinary) {
    assert.deepEqual(findSensitive(sentence), [], sentence);
    const out = parse(`Case Was Received\n${sentence}`, R);
    assert.deepEqual(out.sensitive, [], sentence);
    assert.equal(out.body, sentence, sentence);
    assert.equal(out.blocks.length, 0, sentence);
    assert.equal(validate({ headline: "Case Was Received", body: sentence }, R).body, sentence);
  }
  // Dates, form numbers and the case's own receipt in any printed shape.
  assert.equal(parse("Case Was Received\nOn March 5, 2026, we received IOE-09-000-00001.", R).receipt, "match");
});

test("B3: pathological inputs stay linear (generous thresholds)", () => {
  const under = PASTE_LIMITS.paste - 20;
  const payloads = {
    "receipt + ideographic spaces": "receipt" + "　".repeat(under) + "x",
    "receipt + em spaces": "receipt" + " ".repeat(under) + "x",
    "receipt + mixed spaces": "receipt" + "   　".repeat(under / 4) + "x",
    "receipt number colon run": "receipt number" + " :".repeat(under / 2) + "x",
    "email-ish no @": "a".repeat(under),
    "email-ish many @": "a@".repeat(under / 2),
    "email-ish long domain": "x@" + "a.".repeat(under / 2 - 2) + "1",
    "trailing chrome marks": ":".repeat(under) + "x",
    "trailing chrome marks 2": "› ".repeat(under / 2) + "x",
    "digits": "1".repeat(under),
    "digit groups": "123-".repeat(under / 4),
    "A-numbers": "A-".repeat(under / 2),
    "A# run": "A#".repeat(under / 2),
    "label words": "access ".repeat(under / 7),
    "date-ish": "On " + "1/".repeat(under / 2 - 2),
    "current status": "Your Current Status" + " ".repeat(under - 30) + "x",
    "many lines": "Case\n".repeat(under / 5),
    "many label lines": "Password:\n".repeat(under / 10),
    "dash run": "–".repeat(under),
  };
  for (const [name, payload] of Object.entries(payloads)) {
    assert.ok(payload.length <= PASTE_LIMITS.paste, name);
    const start = performance.now();
    parse(payload, R);
    findSensitive(payload.slice(0, PASTE_LIMITS.body));
    receiptMatch(payload, R);
    try { validate({ headline: payload.slice(0, 300), body: payload.slice(0, PASTE_LIMITS.body) }, R); } catch {}
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 750, `${name} took ${elapsed.toFixed(0)} ms`);
  }
});

test("B4: hyphenated and Unicode-dash receipts for another case are blocked (client and server)", () => {
  for (const body of [
    "On March 5, 2026, we received EAC-21-123-50001.",
    "On March 5, 2026, we received EAC–0900000002.",
    "On March 5, 2026, we received EAC 21 123 50001.",
    "On March 5, 2026, we received EAC‑21‑123‑50001.",
    "On March 5, 2026, we received ＥＡＣ０９０００００００２.",
  ]) {
    const out = parse(`Case Was Received\n${body}`, R);
    assert.equal(out.receipt, "mismatch", body);
    assert.ok(out.blocks.includes("receipt-mismatch"), body);
    assert.throws(() => validate({ headline: "Case Was Received", date: "2026-03-05", body }, R), /different receipt/);
  }
  assert.equal(receiptMatch("We received IOE-09-000-00001 and IOE–0900000001.", R), "match");
  // A receipt-only line in hyphenated form is page chrome like the plain one.
  const page = parse("Receipt Number: IOE-09-000-00001\nCase Was Received\nOn March 5, 2026, we received it.", R);
  assert.equal(page.headline, "Case Was Received");
  assert.ok(page.warnings.includes("chrome-removed"));
});

test("normalization: light cleanup for stored text, full folding only in the screening view", () => {
  assert.equal(cleanPastedText("a\u3000 b\u2003c"), "a b c");
  assert.equal(cleanPastedText("pass\u00adword"), "password");
  assert.equal(cleanPastedText("line\u2028two"), "line\ntwo");
  // Second fix round (SF1): dashes and full-width forms are kept as pasted.
  assert.equal(cleanPastedText("I\u2011765 and I\u2013130"), "I\u2011765 and I\u2013130");
  assert.equal(cleanPastedText("\uff21\uff11"), "\uff21\uff11");
  assert.equal(screeningText("I\u2011765 and I\u2013130"), "I-765 and I-130");
  assert.equal(screeningText("\uff21\uff11"), "A1");
});

test("S2 helper: field length issues measured like the save check", () => {
  assert.deepEqual(fieldLengthIssues("x".repeat(300), "y".repeat(2000)), { headline: false, body: false });
  assert.deepEqual(fieldLengthIssues("x".repeat(301), "y".repeat(2001)), { headline: true, body: true });
  assert.deepEqual(fieldLengthIssues(`  ${"x".repeat(300)}  `, `${"y".repeat(2000)}\n\n\n\n`), { headline: false, body: false });
  const long = parse(`Case Was Received\nOn March 5, 2026, ${"word ".repeat(410)}.`, R);
  assert.ok(long.blocks.includes("body-too-long"));
  assert.equal(fieldLengthIssues(long.headline, long.body).body, true);
});

test("S1 helper: only real ISO dates in the exact date-line shape are read", () => {
  assert.equal(eventDateLine("Status date: 2026-03-05"), "2026-03-05");
  assert.equal(eventDateLine("Status date: 2026-99-99"), null);
  assert.equal(eventDateLine("Status date: 2026-02-30"), null);
  assert.equal(eventDateLine("Status date: 2026-03-05 extra"), null);
});
