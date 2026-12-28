import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import worker from "../dist/server/index.js";
import { importTs } from "./helpers/ts-module.mjs";

// Exercise the actual public response without sessions, user data or storage.
const response = await worker.fetch(new Request("https://app.example.test/privacy"), {
  AUTH_MODE: "session",
}, { waitUntil() {}, passThroughOnException() {} });
assert.equal(response.status, 200);
const html = await response.text();
function section(heading) {
  const start = html.indexOf(`<h2>${heading}</h2>`);
  assert.notEqual(start, -1, heading);
  const end = html.indexOf("<h2>", start + 4);
  return html.slice(start, end === -1 ? html.indexOf("</main>", start) : end);
}
function includesAll(text, phrases) {
  for (const phrase of phrases) assert.ok(text.includes(phrase), `Missing disclosure: ${phrase}`);
}

test("privacy effective date reflects the December 27 deletion confirmation email", () => {
  includesAll(html, [
    "Effective December 27, 2026.",
    "Changes will be posted on this page with an updated effective date; material changes will be summarized here.",
  ]);
  assert.doesNotMatch(html, /Effective December (14|16|17|21), 2026/);
  const intro = html.slice(0, html.indexOf("<h2>What is stored</h2>"));
  includesAll(intro, [
    "What changed:</strong> We now try to send one confirmation email after an account is deleted. It goes only to the sign-in address of that account.",
    "<strong>December 21, 2026 update:</strong> This note now lists the daily Assistant usage counts we already store when AI answers are enabled, with no change to how we handle your data.",
    "<strong>December 17, 2026 update:</strong>",
    "account-change marker saved by the website and app, even when reminders are off or unavailable",
    "Deletion now tries to clear that marker in the browser or app where you delete it",
    "If storage blocks this, clear site or app data",
    "Markers on other devices remain until their site or app data is cleared",
  ]);
});

test("privacy 1: explains admission, tokens and permissions without losing stored-data scope", () => {
  includesAll(section("What is stored"), [
    "account and sign-in session records (which keep you signed in)",
    "temporary verification records for sign-in codes and account deletion used to confirm it is you and prevent abuse",
    "a nickname, family relationship, the immigration status and admission class (entry category, such as B-1 or B-2) you select",
    "the dates you enter, and any requested extension end date",
    "USCIS case receipt numbers you add, with the form type, category, label, filed date, saved status text, where it came from (status source), status history with timestamps, and which tasks you mark as done",
    "Copies of documents you choose to upload, their filenames, types, sizes, upload dates and any case links",
    "<li>When AI answers are enabled, the Assistant counts requests as it checks your daily limit. We store the date and count for your account to enforce that limit. This usage record does not include your question or the answer.</li>",
    "each access token (a private access key) you create",
    "We never store the token itself, only a one-way fingerprint: a code used to recognize the token that cannot be turned back into the token",
    "its name and read/write permissions (whether it allows viewing or changing data)",
    "when it was created and last used, when it expires and whether it was turned off (revoked)",
  ]);
  assert.doesNotMatch(section("What is stored"), /on your record/);
});

test("privacy 2: signup record remains separate from an account with immediate access", () => {
  const text = section("Open beta signup");
  includesAll(text, [
    "you get access right away, and we store the email address, name and note you submit so we can open and manage your access",
    "A signup record is not an account and holds none of your immigration data",
    "Deleting your account in Settings also removes the signup record for your sign-in email",
    "If you only signed up and cannot sign in, request deletion at",
    "mailto:",
  ]);
  assert.doesNotMatch(text, /registration|registered/i);
});

test("privacy 3: online servers retain the full, equally prominent access and encryption disclosure", () => {
  includesAll(section("Where it is stored"), [
    "cloud database and your uploaded files in its cloud file storage, both hosted on Cloudflare’s online servers",
    "Server records are tied to your account so other users cannot see them; app access is limited to your signed-in account or AI agents using your tokens",
    // Exact paragraph markup also prevents moving this into hidden/secondary UI.
    "<p>The data is not end-to-end encrypted (meaning it is not locked with a key that only you hold). The operator and hosting provider may access it as needed to operate and support the service.</p>",
  ]);
});

test("privacy 4: browser cleanup is explained and revocation does not erase provider copies", () => {
  includesAll(section("Browser copies and connected AI"), [
    "The statement drafter is now unavailable and no longer creates drafts",
    "Drafts saved before it was disabled may still be stored on your own device",
    "local storage (data saved by this website in the browser), including names, addresses and personal narratives",
    "Signing out or deleting your server account does not remove those drafts. Avoid shared devices",
    "Settings → Privacy or Site Data (privacy/site-data settings)",
    "Clear data or Delete site data (this may also sign you out and reset local preferences)",
    "Optional advanced steps: to delete only the old draft entries",
    "entries whose names (called keys) begin with <code>immigrant-os:i539-statement:</code>",
    "developer tools under Local Storage",
    "Repeat for each browser, device and web address you used",
    "A connected AI can access the family profiles in your account within its token’s read/write permissions (permission to view or change data)",
    "Obtain family members’ permission before sharing their records",
    "Returned data is handled by the AI provider under its own terms and privacy policy",
    "Turning off (revoking) a token stops future access using that key; it does not erase copies already received by that provider. Keep tokens private",
  ]);
});

test("privacy 5: saved reminder list retains opt-in and device limits", () => {
  const text = section("Optional device reminders");
  includesAll(text, [
    "App builds with notification support can schedule local reminders directly on your device from saved passport and visa expiry dates when you turn them on in Settings",
    "Only notification times and generic text are scheduled on that device; no push server is used (nothing is sent through an external notification server)",
    "After changing dates, refresh your saved reminder list in Settings so the device updates its scheduled list",
    "Signing out or deleting your account in that app attempts to clear its reminders on that device",
    "Web deletion cannot reach reminders on other devices; turn those off separately",
    "Device settings may hide or delay notifications. Existing app versions may not include this feature",
  ]);
  assert.doesNotMatch(text, /reminder snapshot|local, one-way keyed marker/);
});

test("privacy 5: account marker covers browsers and apps independently of reminder opt-in, with cleanup limits", () => {
  const text = section("Account-change marker");
  includesAll(text, [
    "When you load your signed-in workspace, the website or app saves a marker in your browser’s or device’s local storage (data saved by the website or app), if that storage is available",
    "This happens even if reminders are off or unavailable in your browser",
    "made from the signed-in email address using a secret key and a one-way calculation",
    "detect an account change and clear that device’s reminders without keeping the address in readable form in the marker",
    "Signing out or turning reminders off does not remove this marker",
    "Deleting your account tries to clear this marker in the browser or app where you delete it",
    "If your device blocks local storage changes, the marker may remain until you clear its site or app data.",
    "It cannot clear markers in other browsers or on other devices; those remain until their site data or app data is cleared",
    "To remove it from a browser, use Clear data or Delete site data as described above",
    "Optional advanced steps: remove the <code>immigrant-os:account-signal:v1</code> entry in your browser’s developer tools under Local Storage",
    "The marker can be saved again when you next load your signed-in workspace",
  ]);
  assert.doesNotMatch(html, /The app also saves a marker|data saved on this device by the app/);
});

test("privacy 6: visit measurement heading keeps analytics uncertainty and cookie limits verbatim", () => {
  includesAll(section("Data sales, visit measurement and cookies"), [
    "Your data is never sold.",
    "We do not add advertising trackers or analytics ourselves. Cloudflare, which hosts the app, adds its Web Analytics code to web pages to help measure visits. Our public pages, including this privacy page and the sign-in page, block that code from running. We have not yet checked whether it runs on pages you use after signing in, so we cannot promise that those visits are not measured.",
    "A sign-in cookie keeps you signed in. A separate cookie remembers your sign-in email for up to ten minutes so you do not need to retype it; code running on the page cannot read that cookie.",
    "The app does not change its behavior in response to browser “Do Not Track” settings (Do Not Track signals). We do not intentionally add third-party cross-site advertising tracking. Cloudflare’s measurement on signed-in pages remains unverified, as described above; we cannot promise that third parties collect no visit data.",
  ]);
});

const plainBoundaries = "Deletion tries to clear this browser’s or app’s account-change marker. If storage blocks this, clear site or app data. Account deletion does not erase browser drafts or other local storage, downloaded files, imported calendar events, local reminders on other devices, or copies already received by connected AI providers. These copies must be deleted separately where they are stored. This button does not erase backups; we do not promise how long backups remain or when they will be deleted.";
const oldBackupJargon = /retention period|backup deletion timetable/;

test("privacy and deletion pages share plain backup limits and signup-record wording", async () => {
  const response = await worker.fetch(new Request("https://app.example.test/delete-account"), {
    AUTH_MODE: "session",
  }, { waitUntil() {}, passThroughOnException() {} });
  assert.equal(response.status, 200);
  const deletionHtml = await response.text();
  for (const page of [html, deletionHtml]) {
    includesAll(page, [plainBoundaries, "the signup record for your sign-in email"]);
    assert.doesNotMatch(page, oldBackupJargon);
    assert.doesNotMatch(page, /registration|registered/i);
  }
  includesAll(deletionHtml, [
    "to remove a signup record without signing in",
    "If you see an error in Settings, deletion has not finished; some files may already be removed. Retry, requesting a new code if needed.",
  ]);
});

test("Settings uses the shared plain deletion boundaries directly (source check)", async () => {
  const { ACCOUNT_DELETION_BOUNDARIES, ACCOUNT_DELETION_SCOPE } = await importTs("lib/account-data.ts");
  assert.equal(ACCOUNT_DELETION_BOUNDARIES, plainBoundaries);
  assert.ok(ACCOUNT_DELETION_SCOPE.includes("Sign-in sessions, verification codes and the signup record for your sign-in email"));
  const settings = readFileSync(new URL("../app/account-settings.tsx", import.meta.url), "utf8");
  assert.match(settings, /import \{ ACCOUNT_DELETION_BOUNDARIES, ACCOUNT_DELETION_SCOPE \} from "\.\.\/lib\/account-data"/);
  assert.ok(settings.includes("<p>{ACCOUNT_DELETION_BOUNDARIES}</p>"));
  assert.ok(settings.includes("ACCOUNT_DELETION_SCOPE.map((item) => <li key={item}>{item}</li>)"));
  assert.doesNotMatch(settings, oldBackupJargon);
  const publicPages = readFileSync(new URL("../lib/public-pages.ts", import.meta.url), "utf8");
  assert.doesNotMatch(publicPages, /ACCOUNT_DELETION_BOUNDARIES\.replace/);
});

test("privacy 7: plain backup wording preserves deletion scope, retry and separate copies", () => {
  const text = section("Deleting your data");
  includesAll(text, [
    "You can edit saved profile and case records and delete uploaded documents and cases in the app",
    "Settings → Delete account, review the scope, request a fresh email deletion code, and enter it with the word DELETE",
    "This removes every family profile, saved date, case and status event, completed task, uploaded file, AI token, account-specific assistant usage record, sign-in session and verification code, plus the signup record for your sign-in email",
    "Tokens stop working when their records are removed. If deletion fails, it does not report success; some files may already be removed, and you can retry",
    "Deletion tries to clear this browser’s or app’s account-change marker. If storage blocks this, clear site or app data. Account deletion does not erase browser drafts or other local storage, downloaded files, imported calendar events, local reminders on other devices, or copies already received by connected AI providers. These copies must be deleted separately where they are stored.",
    "This button does not erase backups; we do not promise how long backups remain or when they will be deleted.",
    "For help or correction requests, email",
    "from your sign-in address",
    'href="/delete-account"',
    'href="/support"',
  ]);
  assert.doesNotMatch(text, /retention period|backup deletion timetable/);
  includesAll(section("A tracking tool, not legal advice"), [
    "Immigrant OS helps you keep track of dates and documents you enter. It is not a law firm, does not give legal advice, and does not decide eligibility.",
  ]);
});
