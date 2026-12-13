// Local preparation only. No network, database, mailbox or production login.
// Run: node scripts/store-synthetic-fixture.mjs
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const blankDates = {
  programEndDate: null, eadEndDate: null, i94ExpirationDate: null,
  passportExpirationDate: null, visaExpirationDate: null, priorityDate: null,
  greenCardSince: null, greenCardExpirationDate: null,
  extensionRequestedUntil: null, naturalizationBasis: "five_year",
};
export const storeFixture = {
  label: "Synthetic example — no real people, documents or cases",
  referenceDate: "2026-12-12",
  profiles: [
    { ...blankDates, id: "synthetic-alex", displayName: "Alex Example", isPrimary: true, relationship: null, lifecycleStage: "F1", statusSubtype: "OPT", admissionBasis: "DS_TRANSITION", programEndDate: "2026-05-20", eadEndDate: "2027-07-01", passportExpirationDate: "2027-04-15", visaExpirationDate: "2027-08-31" },
    { ...blankDates, id: "synthetic-sam", displayName: "Sam Example", isPrimary: false, relationship: "spouse", lifecycleStage: "H1B", statusSubtype: "H1B", admissionBasis: "FIXED_DATE", i94ExpirationDate: "2027-09-30", passportExpirationDate: "2028-02-01", visaExpirationDate: "2027-09-15" },
  ],
  cases: [
    { id: "synthetic-case-alex", profileId: "synthetic-alex", receiptNumber: "IOE0000000000", formType: "I-765", nickname: "Example OPT request", category: "OPT", filedDate: "2026-03-01", statusText: "Case Was Approved", statusSource: "user", lastCheckedAt: "2026-12-10T12:00:00Z", createdAt: "2026-03-01T12:00:00Z" },
    { id: "synthetic-case-sam", profileId: "synthetic-sam", receiptNumber: "LIN0000000000", formType: "I-129", nickname: "Example work petition", category: "H1B", filedDate: "2026-10-01", statusText: "Case Was Received", statusSource: "user", lastCheckedAt: "2026-12-10T12:00:00Z", createdAt: "2026-10-01T12:00:00Z" },
  ],
  documents: [],
  completedActions: [],
  agentTokens: [],
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = new URL("../outputs/store/", import.meta.url);
  await mkdir(output, { recursive: true });
  await writeFile(new URL("synthetic-fixture.json", output), JSON.stringify(storeFixture, null, 2) + "\n");
  console.log("Prepared outputs/store/synthetic-fixture.json. Synthetic data only; nothing was seeded or sent.");
}
