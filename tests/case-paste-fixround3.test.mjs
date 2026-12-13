import assert from "node:assert/strict";
import test from "node:test";
import { importTs } from "./helpers/ts-module.mjs";

// Third fix round for the paste review (r3, 2026-12-13). Every concrete input
// from the review is reproduced here: leaks must be removed from what the
// parser offers and refused at save; legitimate text must parse and save as
// pasted. Synthetic data only.
const { parsePastedStatus: parse, validateConfirmedStatus: validate, PastedStatusError, findSensitive, receiptMatch } =
  await importTs("lib/case-paste.ts");

const R = "IOE0900000001";
const everything = (out) => JSON.stringify(out);
const rejects = (input, pattern = /looks like/) =>
  assert.throws(() => validate(input, R), (error) => error instanceof PastedStatusError && pattern.test(error.message), JSON.stringify(input));
const DATED = "On March 5, 2026, we received your case.";

// The secret must be gone from every field the parser offers, the rest of
// the status must survive, and saving whatever the parser offered as the
// confirmed fields must not store the secret (it is either clean or refused).
function leakRemoved(text, secret, type) {
  const out = parse(text, R);
  assert.ok(!everything(out).includes(secret), `${JSON.stringify(text)} leaked`);
  if (type) assert.ok(out.sensitive.includes(type), `${JSON.stringify(text)} ${JSON.stringify(out.sensitive)}`);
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
  // The raw text with its label is refused at the server boundary.
  rejects({ headline: "Case Was Received", body: text.replace(/^Case Was Received\n/, "") });
}

function savesVerbatim(headline, body) {
  const out = parse(`${headline}\n${body}`, R);
  assert.deepEqual(out.sensitive, [], body);
  assert.deepEqual(out.blocks, [], body);
  assert.equal(out.headline, headline, body);
  assert.equal(out.body, body, body);
  assert.deepEqual(findSensitive(body), [], body);
  const saved = validate({ headline: out.headline, date: out.date, body: out.body }, R);
  assert.equal(saved.headline, headline);
  assert.equal(saved.body, body);
}

test("r3 B1.1: 2FA/OTP/MFA/TOTP labels followed by Code, Backup Code or Verification Code", () => {
  for (const label of ["2FA Code:", "OTP Code:", "MFA Code:", "TOTP Code:", "2FA Backup Code:", "2FA Verification Code:", "MFA Recovery Code", "OTP Code (6 digits):"]) {
    leakRemoved(`Case Was Received\n${label}\nZX81-QQ-1234\n${DATED}`, "ZX81", "code");
  }
});

test("r3 B1.2: a colon-less code label takes a space-grouped code line", () => {
  for (const [label, secret] of [["Online Access Code", "ZX81 QQ 1234"], ["Backup Code", "ABCD 1234 EFGH 5678"], ["Recovery Code", "K7M9 P2Q4"]]) {
    leakRemoved(`${label}\n${secret}\n${DATED}`, secret, "code");
    leakRemoved(`Case Was Received\n${label}\n${secret}\n${DATED}`, secret, "code");
  }
  leakRemoved(`Case Was Received\nBackup Code\nABCD EFGH\n${DATED}`, "ABCD EFGH", "code");
});

test("r3 B1.3: Account No.:, Alien Registration No.:, A No. *: and A No. (if any): labels", () => {
  leakRemoved("USCIS Online Account No.:\n0000-1234-5678", "0000-1234-5678", "a-number");
  leakRemoved(`USCIS Online Account No.:\nA-SECRET-77\n${DATED}`, "A-SECRET-77", "a-number");
  leakRemoved("Alien Registration No.:\n000012345678", "000012345678", "a-number");
  leakRemoved(`Case Was Received\nA No. *: 12345678\n${DATED}`, "12345678", "a-number");
  leakRemoved(`Case Was Received\nA No. (if any): 12345678\n${DATED}`, "12345678", "a-number");
  leakRemoved(`Case Was Received\nA No. (if any):\n12345678\n${DATED}`, "12345678", "a-number");
  leakRemoved(`Case Was Received\nA No. [optional]: 12345678\n${DATED}`, "12345678", "a-number");
  for (const body of ["A No. *: 12345678", "A No. (if any): 12345678"]) {
    assert.ok(findSensitive(body).includes("a-number"), body);
    rejects({ headline: "Case Was Received", body: `${body}\n${DATED}` });
  }
});

test("r3 SF1: colon before a parenthetical, and bracketed qualifiers, still make a label", () => {
  leakRemoved(`Case Was Received\nPassword: (required)\nhunter2-Secret!\n${DATED}`, "hunter2", "password");
  leakRemoved(`Online Access Code: (12 chars)\nZX81-QQ-1234\n${DATED}`, "ZX81", "code");
  leakRemoved(`Case Was Received\nPassword [required]:\nhunter2-Secret!\n${DATED}`, "hunter2", "password");
  leakRemoved(`Case Was Received\nPassword: [required] *\nhunter2-Secret!\n${DATED}`, "hunter2", "password");
});

test("r3 SF2: lowercase grouped A-Numbers and lowercase or Z-prefixed grouped receipts", () => {
  for (const text of ["a-1234-5678", "a-123-456-789", "a no. 12-345-678"]) {
    assert.ok(findSensitive(text).includes("a-number"), text);
    rejects({ headline: "Case Was Received", body: `On March 5, 2026, we noted ${text}.` });
    assert.ok(!everything(parse(`Case Was Received\nOn March 5, 2026, we noted ${text}.`, R)).includes("5678"), text);
  }
  for (const receipt of ["ioe-09-000-00002", "eac-21-123-50001", "eac 21 123 50001", "ZLA-2112350001"]) {
    const body = `On March 5, 2026, we received ${receipt}.`;
    assert.equal(receiptMatch(body, R), "mismatch", body);
    assert.ok(parse(`Case Was Received\n${body}`, R).blocks.includes("receipt-mismatch"), body);
    assert.throws(() => validate({ headline: "Case Was Received", body }, R), /different receipt/, body);
  }
  assert.equal(receiptMatch("We received ioe-09-000-00001.", R), "match");
});

test("r3 SF3: Passphrase and PIN labels", () => {
  for (const [text, secret, type] of [
    ["Passphrase: hunter2-Secret!", "hunter2", "password"],
    ["PIN: 482913", "482913", "code"],
    ["Pin: 482913", "482913", "code"],
    ["pin number: 482913", "482913", "code"],
  ]) {
    assert.ok(findSensitive(text).includes(type), text);
    leakRemoved(`Case Was Received\n${text}\n${DATED}`, secret, type);
  }
  leakRemoved(`Case Was Received\nPassphrase:\ncorrect horse battery staple\n${DATED}`, "horse", "password");
  leakRemoved(`Case Was Received\nPIN\n4829\n${DATED}`, "4829", "code");
  savesVerbatim("Case Was Received", "On March 5, 2026, we received your case. Pin this notice somewhere safe.");
});

test("r3 NIT1: a label chain runs into a label wrapped across two lines", () => {
  leakRemoved(`Case Was Received\nA-Number:\nOnline Access\nCode:\nZX81-QQ-1234\n${DATED}`, "ZX81", "a-number");
});

test("r3 NIT3: a space-separated year range is not a code", () => {
  assert.deepEqual(findSensitive("2025 2026"), []);
  const out = parse(`Case Was Received\n2025 2026\n${DATED}`, R);
  assert.deepEqual(out.sensitive, []);
  assert.ok(findSensitive("482913").includes("code"));
  assert.ok(findSensitive("482 913").includes("code"));
});

test("r3 structural rule: a non-prose label line takes the next line unless it is clearly a headline or sentence", () => {
  // Navigation links keep the status that follows them.
  for (const nav of ["Change Password", "Reset Password", "Forgot Password?", "Password Reset", "Two-Step Verification Settings"]) {
    const out = parse(`${nav}\nCase Was Received\n${DATED}`, R);
    assert.equal(out.headline, "Case Was Received", nav);
    assert.equal(out.body, DATED, nav);
    const plain = parse(`${nav}\n${DATED}`, R);
    assert.equal(plain.body, DATED, nav);
  }
  for (const headline of ["Response To USCIS' Request For Evidence Was Received", "Case Was Updated To Show Fingerprints Were Taken", "Card Was Mailed To Me"]) {
    assert.equal(parse(`Reset Password\n${headline}\n${DATED}`, R).headline, headline);
  }
  // Inline labelled values: the value line is removed and the status kept.
  const inline = parse(`Password: hunter2-Secret!\nCase Was Received\n${DATED}`, R);
  assert.equal(inline.headline, "Case Was Received");
  assert.ok(!everything(inline).includes("hunter2"));
  // A non-headline line after a label is treated as a possible value.
  for (const value of ["ZX81 QQ 1234", "My Secret 2026!", "hunter2-Secret!", "abc def", "QQ-77 XX"]) {
    leakRemoved(`Case Was Received\nPassword\n${value}\n${DATED}`, value, "password");
  }
  // A sentence that mentions a label keeps the next line.
  const prose = parse(`Case Was Received\nNever share your password with anyone.\n${DATED}`, R);
  assert.equal(prose.body, DATED);
});

test("r3 balance: authentic status prose still saves verbatim", () => {
  for (const [headline, body] of [
    ["Case Was Received", "On March 5, 2026, we received your Form I-765, Application for Employment Authorization, Receipt Number IOE0900000001, and sent you the receipt notice that describes how we will process your case."],
    ["Case Was Approved", "On March 5, 2026, we approved your Form I-485. A number of notices may follow."],
    ["Fingerprint Fee Was Received", "On March 5, 2026, we received your fingerprint fee. We will mail you a notice with your appointment."],
    ["Card Was Mailed To Me", "On March 5, 2026, we mailed your new card to the address you gave us. The tracking number is 9400 111 222 333 4444."],
    ["Case Was Received", "On March 5, 2026, we received your case for the 2025 2026 school year."],
  ]) {
    savesVerbatim(headline, body);
  }
});
