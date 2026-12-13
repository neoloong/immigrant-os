import assert from "node:assert/strict";
import test from "node:test";
import { importTs } from "./helpers/ts-module.mjs";

// Fourth fix round for the paste review (r4, 2026-12-13). Every concrete
// input from the review is reproduced here. Synthetic data only.
const { parsePastedStatus: parse, validateConfirmedStatus: validate, PastedStatusError, findSensitive } =
  await importTs("lib/case-paste.ts");

const R = "IOE0900000001";
const everything = (out) => JSON.stringify(out);
const DATED = "On March 5, 2026, we received your case.";
const rejects = (input) =>
  assert.throws(() => validate(input, R), (error) => error instanceof PastedStatusError && /looks like/.test(error.message), JSON.stringify(input));

function leakRemoved(text, secret, type) {
  const out = parse(text, R);
  assert.ok(!everything(out).includes(secret), `${JSON.stringify(text)} leaked: ${everything(out)}`);
  assert.ok(out.sensitive.includes(type), `${JSON.stringify(text)} ${JSON.stringify(out.sensitive)}`);
  if (text.includes(DATED)) assert.equal(out.body, DATED, text);
  if (text.startsWith("Case Was Received\n")) assert.equal(out.headline, "Case Was Received", text);
  if (out.headline) {
    try {
      const saved = validate({ headline: out.headline, date: out.date, body: out.body }, R);
      assert.ok(!JSON.stringify(saved).includes(secret), text);
    } catch (error) {
      assert.ok(error instanceof PastedStatusError, String(error));
    }
  }
  rejects({ headline: "Case Was Received", body: text.replace(/^Case Was Received\n/, "") });
}

test("r4 B1: colon-less No. labels take the value line under them", () => {
  for (const [text, secret, type] of [
    ["USCIS Online Account No.\n0000-1234-5678", "0000-1234-5678", "a-number"],
    ["Case Was Received\nUSCIS Online Account No.\n0000-1234-5678", "0000-1234-5678", "a-number"],
    [`USCIS Online Account No.\nA-SECRET-77\n${DATED}`, "A-SECRET-77", "a-number"],
    ["Alien Registration No.\n000012345678", "000012345678", "a-number"],
    ["A-No.\n000012345678", "000012345678", "a-number"],
    ["A No.\n000012345678", "000012345678", "a-number"],
    ["Case Was Received\nPIN No.\n4829", "4829", "code"],
    [`Social Security No.\nXXX-XX-6789\n${DATED}`, "6789", "ssn"],
    [`Access Code No.\nZX81-QQ-1234\n${DATED}`, "ZX81", "code"],
  ]) leakRemoved(text, secret, type);
});

test("r4 SF2: bracketed qualifiers after an SSN label", () => {
  leakRemoved(`Case Was Received\nSocial Security Number [if any]:\nXXX-XX-6789\n${DATED}`, "6789", "ssn");
  leakRemoved(`Case Was Received\nSSN [optional]: XXX-XX-6789\n${DATED}`, "6789", "ssn");
  assert.ok(findSensitive("SSN [optional]: XXX-XX-6789").includes("ssn"));
});

const HEADLINES = [
  ["Form G-28 Was Rejected Because It Was Improperly Filed", "On March 5, 2026, we rejected your Form G-28 because it was improperly filed."],
  ["Petition/Application Was Rejected Because It Was Improperly Filed", "On March 5, 2026, we rejected your petition because it was improperly filed."],
  ["U.S. Citizenship Application Received", "On March 5, 2026, we received your Form N-400, Application for Naturalization."],
  ["Se Recibió el Caso", "El 5 de marzo de 2026, recibimos su caso y le enviamos un aviso de recibo."],
  ["Case Was Received", DATED],
];

test("r4 SF1: form numbers, slashes, U.S. and accented headlines survive a nav link or an inline secret", () => {
  for (const [headline, body] of HEADLINES) {
    for (const before of ["Change Password", "Password: hunter2-Secret", "Reset Password"]) {
      const out = parse(`${before}\n${headline}\n${body}`, R);
      assert.equal(out.headline, headline, `${before} / ${headline}`);
      assert.equal(out.body, body, `${before} / ${headline}`);
      assert.ok(!everything(out).includes("hunter2"));
    }
    // Standalone, they still save as pasted.
    const out = parse(`${headline}\n${body}`, R);
    assert.deepEqual(out.sensitive, []);
    assert.equal(out.headline, headline);
    const saved = validate({ headline: out.headline, date: out.date, body: out.body }, R);
    assert.equal(saved.headline, headline);
    assert.equal(saved.body, body);
  }
  // An inline value already holds the secret; a short body after it is kept.
  const inline = parse("Case Was Received\nPassword: hunter2-Secret\nWe approved it.", R);
  assert.equal(inline.body, "We approved it.");
  assert.ok(!everything(inline).includes("hunter2"));
  // Values are still taken after a colon-less label.
  for (const value of ["ZX81 QQ 1234", "K7M9 P2Q4", "G-28", "hunter2-Secret!", "ABCD EFGH"]) {
    leakRemoved(`Case Was Received\nPassword\n${value}\n${DATED}`, value, "password");
  }
});

test("r4 NIT1: Pin labels with qualifiers before the separator", () => {
  for (const text of ["Pin (4 digits): 4829", "pin *: 4829", "pin [required]: 4829", "PIN (4 digits): 4829"]) {
    assert.ok(findSensitive(text).includes("code"), text);
    leakRemoved(`Case Was Received\n${text}\n${DATED}`, "4829", "code");
  }
  assert.deepEqual(findSensitive("Pin this notice somewhere safe."), []);
});

test("r4 NIT2: Part A No. 1 / Schedule A No. 2 are references, not A-Numbers", () => {
  for (const body of [
    "On March 5, 2026, we reviewed Part A No. 1 of your application.",
    "On March 5, 2026, we reviewed Schedule A No. 2 of your petition.",
  ]) {
    assert.deepEqual(findSensitive(body), [], body);
    const out = parse(`Case Was Received\n${body}`, R);
    assert.equal(out.body, body);
    assert.equal(validate({ headline: "Case Was Received", body }, R).body, body);
  }
  for (const text of ["A No. 12345678", "A No. 12-345-678", "A No.:", "A No. 1234 5678"]) {
    assert.ok(findSensitive(text).includes("a-number"), text);
  }
});

test("r4 NIT3: a label takes the line under it even when that line is page chrome", () => {
  const out = parse(`Password:\nReset\nCase Was Received\n${DATED}`, R);
  assert.equal(out.headline, "Case Was Received");
  assert.equal(out.body, DATED);
  assert.ok(out.sensitive.includes("password"));
});
