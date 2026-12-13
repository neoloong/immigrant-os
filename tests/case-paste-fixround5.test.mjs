import assert from "node:assert/strict";
import test from "node:test";
import { importTs } from "./helpers/ts-module.mjs";

// Fifth fix round for the paste review (r5, 2026-12-13). Synthetic data only.
const { parsePastedStatus: parse, validateConfirmedStatus: validate, PastedStatusError } =
  await importTs("lib/case-paste.ts");

const R = "IOE0900000001";
const DATED = "On March 5, 2026, we received your case.";
const rejects = (input) =>
  assert.throws(() => validate(input, R), (error) => error instanceof PastedStatusError && /looks like/.test(error.message), JSON.stringify(input));

test("r5 SF1: '#' labels for USCIS Online Account and Alien Registration are dropped with their value", () => {
  for (const [text, secret] of [
    [`USCIS Online Account #: 0000-1234-5678\n${DATED}`, "0000-1234-5678"],
    [`Alien Registration #: 000012345678\n${DATED}`, "000012345678"],
    ["Case Was Received\nUSCIS Online Account #\n0000-1234-5678", "0000-1234-5678"],
    ["Case Was Received\nAlien Registration #\n000012345678", "000012345678"],
    ["Case Was Received\nUSCIS Account#\nZX81-QQ-PLAIN", "ZX81-QQ-PLAIN"],
    ["Case Was Received\nAlien Registration#: QQ-SECRET", "QQ-SECRET"],
  ]) {
    const out = parse(text, R);
    assert.ok(!JSON.stringify(out).includes(secret), `${text} leaked: ${JSON.stringify(out)}`);
    assert.ok(out.sensitive.includes("a-number"), text);
    if (text.includes(DATED)) assert.equal(out.body, DATED, text);
    if (text.startsWith("Case Was Received\n")) assert.equal(out.headline, "Case Was Received", text);
    rejects({ headline: "Case Was Received", body: text.replace(/^Case Was Received\n/, "") });
  }
});

test("r5 NIT3: 'Change Password' before a one-line 'Your Current Status:' header keeps the headline", () => {
  for (const text of [
    `Change Password\nYour Current Status: Case Was Received\n${DATED}`,
    `Change Password\nYour Current Status:\nCase Was Received\n${DATED}`,
    `Change Password\nYour Current Status\nCase Was Received\n${DATED}`,
  ]) {
    const out = parse(text, R);
    assert.equal(out.headline, "Case Was Received", text);
    assert.equal(out.body, DATED, text);
  }
  // A non-headline value after the header still goes with the label above.
  const out = parse(`Change Password\nYour Current Status: zx81qq1234\n${DATED}`, R);
  assert.ok(!JSON.stringify(out).includes("zx81qq1234"), JSON.stringify(out));
});

test("r5 NIT2: a colon before a long parenthetical still takes the next line as the value", () => {
  for (const [text, secret] of [
    [`Password: (must be at least 8 characters and include a number)\nS3cret!Pass99\n${DATED}`, "S3cret!Pass99"],
    [`Online Access Code: (found on your USCIS Account Acceptance Notice)\nZX81-QQ-1234\n${DATED}`, "ZX81-QQ-1234"],
  ]) {
    const out = parse(text, R);
    assert.ok(!JSON.stringify(out).includes(secret), `${text} leaked: ${JSON.stringify(out)}`);
    assert.equal(out.body, DATED, text);
  }
  // Prose with a long parenthetical is unchanged.
  const prose = "Never share your password (not even with someone who says they work for USCIS) with anyone.";
  const out = parse(`Case Was Received\n${prose}\n${DATED}`, R);
  assert.equal(out.headline, "Case Was Received");
  assert.ok(out.body.includes(DATED));
});
