// Family switching UX locks.
// 2026-12-04 (Chao, hands-on): switching people is reachable from every page and
// never framed as switching accounts; no bare "Open" action.
// 2026-12-06 (family IA redesign, Gemini recommended plan): "who you're viewing" is
// global context — one switcher at the top of the sidebar / phone top bar; the panel
// holds only the member list and "Manage family members" (no sign-out, no edit/delete);
// Family left the main navigation for a secondary "Family members" page whose rows
// edit details and never switch; sign-out lives in Settings; a context bar shows
// whenever someone other than the account holder is being viewed.
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

// Source of one top-level function, up to the next top-level declaration.
function fnSource(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const rest = source.slice(start + 1);
  const next = rest.search(/\n(?:function |const |type |class |\/\/ )/);
  return next < 0 ? rest : rest.slice(0, next);
}

test("family switcher renders once in the app chrome, ahead of every view", () => {
  const switcher = source.indexOf("<FamilySwitcher");
  const workspace = source.indexOf('<section className="workspace"');
  assert.ok(switcher > 0, "FamilySwitcher must be rendered");
  assert.ok(workspace > switcher, "switcher sits in the sidebar/top bar above the workspace, so it shows on all views");
  assert.equal(source.split("<FamilySwitcher").length - 1, 1, "a single switcher instance serves desktop and phone");
  assert.ok(!source.includes("<ProfileSwitcher"), "the old header ProfileSwitcher is gone");
});

test("switcher speaks family, not accounts, and marks the current person", () => {
  assert.ok(source.includes("Switch who you’re viewing</p>"), "panel heading says it only switches who you're viewing");
  assert.ok(source.includes("Switch who you’re viewing`}"), "trigger label describes switching who you're viewing");
  assert.ok(source.includes('role="menuitemradio"'), "each family member is a selectable row");
  assert.ok(source.includes("aria-checked={isActive}"), "the person on screen is marked in the list");
  assert.ok(!source.includes("Switch profile"), "old Switch profile wording is gone");
  assert.ok(!source.includes("Switch account"), "switching people is never framed as switching accounts");
  assert.ok(!source.includes("Switch family member"), "old 2026-12-04 trigger wording is replaced");
});

test("switch panel holds the member list and Manage family members only", () => {
  const panel = fnSource("FamilySwitcher");
  assert.ok(panel.includes("Manage family members"), "single management link at the bottom");
  assert.equal(panel.split('role="menuitem"').length - 1, 1, "Manage family members is the only non-member item");
  assert.ok(panel.indexOf('role="separator"') < panel.indexOf("Manage family members"), "a divider separates switching from managing");
  assert.ok(panel.includes("memberSummary("), "each row shows a cases · to-dos summary");
  assert.ok(panel.includes('className="sheet-handle"'), "phone layout is a bottom sheet with a grab handle");
  for (const banned of ["/auth/logout", "Sign out", "logout", "Edit ", "Delete", "Remove", "trash", "onAdd"]) {
    assert.ok(!panel.includes(banned), `switch panel must not contain ${banned}`);
  }
});

test("choosing someone closes the panel and keeps the current page", () => {
  const panel = fnSource("FamilySwitcher");
  assert.ok(panel.includes("onClick={() => { setOpen(false); if (item.id && !isActive) onSelect(item.id); }}"), "row click closes then switches");
  const start = source.indexOf("const selectProfile = async");
  const body = source.slice(start, source.indexOf("\n  };", start));
  assert.ok(!/\bgo\(|setView\(/.test(body), "switching never changes the current page");
});

test("cold start applies a private view route for the account holder", () => {
  assert.ok(source.includes("useViewRouter(!loading && !fatalError && !!profile && !addingProfile, profile?.id)"), "routes wait for a loaded workspace");
  assert.ok(source.includes("const [activeProfileId, setActiveProfileId] = useState<string | null>(null);"), "no stored selection: the server's primary profile loads first");
  assert.ok(source.includes("function pinPrimary("), "the account holder is pinned first in lists");
});

test("no bare Open action remains in profile or entry navigation", () => {
  assert.ok(!/>Open</.test(source), "no standalone Open button or link text");
  assert.ok(!source.includes("Opening…"), "no Opening… pending label");
  assert.ok(!source.includes("Couldn’t open"), "switch failures say switch, not open");
  assert.ok(source.includes('ext-entry-cta">Start'), "the extension entry card uses an explicit verb");
});

test("main navigation is exactly five business tabs, with no Family tab", () => {
  const navBlock = source.slice(source.indexOf("const NAV:"), source.indexOf("];", source.indexOf("const NAV:")));
  const ids = [...navBlock.matchAll(/\{ id: "([a-z]+)"/g)].map((match) => match[1]);
  assert.deepEqual(ids, ["home", "cases", "documents", "plan", "assistant"]);
  assert.ok(!navBlock.includes("Family"), "Family is no longer a main tab");
  assert.ok(!navBlock.includes("settings"), "Settings is the gear, not a tab");
  assert.ok(source.includes('<nav className="bottom-nav" aria-label="Main navigation">{navButtons(true)}</nav>'), "phone bottom bar uses the same five tabs");
  assert.ok(source.includes('className={`settings-entry'), "Settings gear sits in the sidebar bottom / top-bar right");
});

test("Family members page edits details and never switches who you're viewing", () => {
  const page = fnSource("FamilyMembersView");
  const details = fnSource("MemberDetailsView");
  for (const body of [page, details]) {
    assert.ok(!/onSelect|selectProfile|switchingTo/.test(body), "management never triggers a switch");
  }
  assert.ok(page.includes("onClick={() => { if (item.id) onEdit(item.id); }}"), "tapping a member opens Member details");
  assert.ok(page.includes("Add a family member"), "primary action adds a family member");
  assert.ok(page.includes("Switch who you’re viewing”"), "intro points to the switcher for viewing someone's records");
  assert.doesNotMatch(page, /Date of birth: Not recorded|A-Number: Not recorded/, "do not display unsupported fields");
  assert.ok(details.includes("danger-zone"), "removing a member lives in the details danger zone");
  assert.ok(!source.includes('" clickable"'), "the old whole-card switch treatment is gone");
  assert.ok(!source.includes("onShowPlan"), "the old tap-current-card-for-plan path is gone");
  assert.ok(source.includes('onEdit={(id) => { setEditingMemberId(id); go("member"); }}'), "row click navigates to Member details");
});

test("sign-out lives only in Settings", async () => {
  const signOut = await readFile(new URL("../app/notification-settings.tsx", import.meta.url), "utf8");
  assert.equal(signOut.split('action="/auth/logout"').length - 1, 1, "exactly one sign-out form");
  assert.equal(source.split('<AccountSignOut />').length - 1, 1, "one sign-out control");
  assert.ok(fnSource("SettingsPage").includes('<AccountSignOut />'), "it is in Settings");
  assert.ok(fnSource("SettingsPage").includes("Manage family members"), "Settings links to Family members");
});

test("a context bar shows while viewing someone other than you", () => {
  const bar = source.indexOf('className="viewing-bar"');
  assert.ok(bar > 0, "viewing bar is rendered");
  assert.ok(source.slice(bar - 120, bar).includes("{!profile.isPrimary && profile.id !== primary.id && ("), "only for non-primary members");
  const markup = source.slice(bar, bar + 600);
  assert.ok(markup.includes("Viewing <b>{person.name}</b> ("), "names whose records are on screen");
  assert.ok(markup.includes("Back to me</button>"), "one-tap return to the account holder");
  assert.ok(markup.includes("selectProfile(primary.id)"), "Back to me switches to the primary member");
});
