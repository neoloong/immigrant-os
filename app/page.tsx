"use client";

import { NUDGE_COPY, NUDGE_LINKS, waitState, missingFields, caseFactsText } from "../lib/case-nudge";

import { visitorAdmissionClass, confirmedVisitor, visitorGateMessage } from "../lib/extension";

import { FormEvent, useEffect, useId, useRef, useState } from "react";
import type { ImmigrationProfile, LifecycleStage } from "../lib/profile";
import type { PlanItem, PlanResult, Source } from "../lib/rules";
import { itemSources, segmentPlan } from "../lib/rules";
import { ActionSheet, SearchField, focusCase, scrollBehavior, scrollToConnect, useKeyboard } from "./ui-interactions";
import { requestHistory, type HistoryState } from "../lib/ui-history";
import { matchesCase, matchesDocument, normalizeReceipt } from "../lib/ui-search";
import { initialSuggestions, remainingSuggestions } from "../lib/ui-suggestions";
import AgentConnect from "./agent-settings";
import { ConnectPromptPanel } from "./connect-prompt-card";
import CaseRecheckReminder from "./case-recheck-reminder";
import CaseStatusPaste, { CaseEventText } from "./case-status-paste";
import { PASTE_COPY, statusSourceLabel, type ConfirmedStatus } from "../lib/case-paste";
import AccountDeletion from "./account-settings";
import NotificationSettings, { AccountSignOut } from "./notification-settings";
import { clearDateRemindersOnAuthError } from "../lib/native-notifications";
import { syncAccountReminders } from "../lib/account-reminder-sync";
import Icon from "./icon";
import ExtensionView from "./extension-view";
import { buildExtensionTimeline, extensionCalendarEvents } from "../lib/extension";
import { calendarFile } from "../lib/calendar";
import { familyColors, memberSummary, relationshipLabel, type MemberColor } from "../lib/family-members";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_LABEL, apiFailureMessage } from "../lib/upload-limits";

import { useViewRouter } from "./use-view-router";
import type { View, NavigateOptions } from "../lib/ui-routes";
import { resolveCollection, unavailableView, type CollectionIssue } from "../lib/ui-workspace";
import { starterDateHint } from "../lib/ui-onboarding";
import {
  CASE_CATEGORY_OPTIONS,
  DOCUMENT_KIND_OPTIONS,
  GREEN_CARD_EXPIRES_LABEL,
  GREEN_CARD_SINCE_LABEL,
  LPR_CARD_VALIDITY_OPTIONS,
  STAGE_LABELS,
  STAGE_OPTIONS,
  STAGE_STATUS_OPTIONS,
  VISITOR_ADMISSION_OPTIONS,
  WORK_PERMIT_LABEL,
  caseCategoryLabel,
  documentKindLabel,
  profileStatusLabel,
  statusSubtypeLabel,
} from "../lib/status-labels";
type SavedDocument = { id: string; profileId?: string; kind: string; caseId?: string | null; filename: string; mimeType: string; sizeBytes: number; uploadedAt: string };
type TrackedCase = { id: string; profileId?: string; receiptNumber: string; formType: string; nickname: string; category?: string; filedDate?: string | null; statusText: string; statusSource?: string; lastCheckedAt: string | null; createdAt: string };
type CaseEvent = { id: string; statusText: string; source: string; createdAt: string };
type ChatMessage = { errorQuestion?: string; pending?: boolean; mode?: "llm" | "fallback"; role: "user" | "assistant"; text: string; sources?: Source[]; limitations?: string; suggestions?: string[] };

const EMPTY_PROFILE: ImmigrationProfile = {
  displayName: "",
  lifecycleStage: "F1",
  statusSubtype: "STUDENT",
  admissionBasis: "DS_TRANSITION",
  programEndDate: null,
  eadEndDate: null,
  i94ExpirationDate: null,
  passportExpirationDate: null,
  visaExpirationDate: null,
  priorityDate: null,
  greenCardSince: null,
  greenCardExpirationDate: null,
  naturalizationBasis: "five_year",
};

// Five business tabs, all scoped to the family member currently being viewed.
// Settings and Family members are secondary pages reached from the gear / the switcher.
const NAV: { id: View; label: string; short: string; icon: string }[] = [
  { id: "home", label: "Home", short: "Home", icon: "home" },
  { id: "cases", label: "Cases", short: "Cases", icon: "case" },
  { id: "documents", label: "Documents", short: "Docs", icon: "file" },
  { id: "plan", label: "Action plan", short: "Plan", icon: "plan" },
  { id: "assistant", label: "Assistant", short: "Assistant", icon: "spark" },
];

type Workspace = { profile: ImmigrationProfile | null; profiles: ImmigrationProfile[]; accountSignal: string | null; plan: PlanResult | null; documents: SavedDocument[]; cases: TrackedCase[]; familyCases: TrackedCase[]; issues: CollectionIssue[] };
type ToastState = { message: string; tone: "success" | "error" };
type Notify = (message: string, tone?: ToastState["tone"]) => void;

async function loadWorkspace(targetId: string | null, previous?: Workspace): Promise<Workspace> {
  const query = targetId ? `?profileId=${encodeURIComponent(targetId)}` : "";
  const [profileResult, planResult, documentResult, caseResult, allCaseResult] = await Promise.allSettled([
    api<{ profile: ImmigrationProfile | null; profiles?: ImmigrationProfile[]; accountSignal?: string | null }>(`/api/profile${query}`),
    api<{ plan: PlanResult | null }>(`/api/plan${query}`),
    api<{ documents: SavedDocument[] }>(`/api/documents${query}`).then((data) => data.documents),
    api<{ cases: TrackedCase[] }>(`/api/cases${query}`).then((data) => data.cases),
    api<{ cases: TrackedCase[] }>("/api/cases?scope=all").then((data) => data.cases),
  ]);
  // Identity/session failures remain fatal; do not turn them into partial data.
  for (const result of [profileResult, planResult, documentResult, caseResult, allCaseResult]) {
    if (result.status === "rejected" && result.reason instanceof ApiError && result.reason.status === 401) throw result.reason;
  }
  if (profileResult.status === "rejected") throw profileResult.reason;
  if (planResult.status === "rejected") throw planResult.reason;
  const profileData = profileResult.value;
  const samePerson = previous?.profile?.id === profileData.profile?.id;
  const old = <K extends "documents" | "cases" | "familyCases",>(section: K): Workspace[K] | undefined =>
    (samePerson || section === "familyCases") && previous && !previous.issues.some((issue) => issue.section === section && !issue.stale) ? previous[section] : undefined;
  const documents = resolveCollection("documents", documentResult, old("documents"));
  const cases = resolveCollection("cases", caseResult, old("cases"));
  const familyCases = resolveCollection("familyCases", allCaseResult, old("familyCases"));
  return {
    profile: profileData.profile,
    profiles: profileData.profiles ?? (profileData.profile ? [profileData.profile] : []),
    accountSignal: profileData.accountSignal ?? null,
    plan: planResult.value.plan,
    documents: documents.data, cases: cases.data, familyCases: familyCases.data,
    issues: [documents.issue, cases.issue, familyCases.issue].filter((issue): issue is CollectionIssue => !!issue),
  };
}

export default function Home() {
  useKeyboard();
  const [conversations, setConversations] = useState<Record<string, ChatMessage[]>>({});
  const [announcement, setAnnouncement] = useState("");
  const [removeMember, setRemoveMember] = useState<ImmigrationProfile | null>(null);
  const [removingMember, setRemovingMember] = useState(false);
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [profile, setProfile] = useState<ImmigrationProfile | null>(null);
  const [profiles, setProfiles] = useState<ImmigrationProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [plan, setPlan] = useState<PlanResult | null>(null);
  const [documents, setDocuments] = useState<SavedDocument[]>([]);
  const [cases, setCases] = useState<TrackedCase[]>([]);
  const [familyCases, setFamilyCases] = useState<TrackedCase[]>([]);
  const [docCaseFilter, setDocCaseFilter] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileOpen, setProfileOpen] = useState(false);
  const [addingProfile, setAddingProfile] = useState(false);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [fatalError, setFatalError] = useState("");
  const [fatalSignIn, setFatalSignIn] = useState(false);
  const toastTimer = useRef<number | undefined>(undefined);
  const lastWorkspace = useRef<Workspace | undefined>(undefined);
  const [issues, setIssues] = useState<CollectionIssue[]>([]);
  const [addedMember, setAddedMember] = useState<{ id?: string } | null>(null);
  const { view, navigation, familyReturn, go } = useViewRouter(!loading && !fatalError && !!profile && !addingProfile, profile?.id);
  const coldConnectPending = useRef(Boolean(navigation.connect));
  useEffect(() => {
    if (profile) { coldConnectPending.current = false; return; }
    if (loading || fatalError || view !== "settings" || !navigation.connect || !coldConnectPending.current) return;
    coldConnectPending.current = false;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => { scrollToConnect(); });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [loading, fatalError, profile, view, navigation.connect]);

  const notify: Notify = (message, tone = "success") => {
    window.clearTimeout(toastTimer.current);
    setToast({ message, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), tone === "error" ? 7000 : 3400);
  };

  const applyWorkspace = (data: Workspace) => {
    // Clears prior-account reminders on a detected account change; never auto-schedules for the new account.
    syncAccountReminders(data.accountSignal);
    lastWorkspace.current = data;
    setIssues(data.issues);
    setProfile(data.profile);
    setProfiles(data.profiles);
    setActiveProfileId(data.profile?.id ?? null);
    setPlan(data.plan);
    setDocuments(data.documents);
    setCases(data.cases);
    setFamilyCases(data.familyCases);
    return data.profile?.id ?? null;
  };

  const isAuthFailure = (error: unknown): error is ApiError =>
    error instanceof ApiError && error.status === 401;

  const expireSession = (message: string) => {
    clearDateRemindersOnAuthError(401);
    window.clearTimeout(toastTimer.current);
    lastWorkspace.current = undefined;
    setConversations({});
    setAnnouncement("");
    setRemoveMember(null);
    setRemovingMember(false);
    setEditingMemberId(null);
    setDocCaseFilter(null);
    setProfileOpen(false);
    setAddingProfile(false);
    setSwitchingTo(null);
    setToast(null);
    setAddedMember(null);
    setIssues([]);
    setProfile(null);
    setProfiles([]);
    setActiveProfileId(null);
    setPlan(null);
    setDocuments([]);
    setCases([]);
    setFamilyCases([]);
    setFatalSignIn(true);
    setFatalError(message);
  };

  // Reloads the workspace for the active (or requested) profile. It never swaps the
  // on-screen person silently: a transient failure keeps the current data and says so;
  // only a profile that no longer exists (404) falls back to the primary profile, with
  // an explicit notice naming who is now shown.
  const refresh = async (requestedProfileId?: string | null): Promise<string | null> => {
    setFatalError(""); setFatalSignIn(false);
    const targetId = requestedProfileId !== undefined ? requestedProfileId : activeProfileId;
    try {
      return applyWorkspace(await loadWorkspace(targetId, lastWorkspace.current));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to load your workspace.";
      if (targetId && error instanceof ApiError && error.status === 404) {
        try {
          const data = await loadWorkspace(null);
          const loadedId = applyWorkspace(data);
          if (data.profile) notify(`That family member is no longer available, so you are now viewing ${profileLabel(data.profile, data.profiles.indexOf(data.profile))}.`, "error");
          return loadedId;
        } catch (fallbackError) {
          const fallbackMessage = fallbackError instanceof Error ? fallbackError.message : message;
          if (isAuthFailure(fallbackError)) {
            expireSession(fallbackMessage);
            return null;
          }
          setFatalError(fallbackMessage);
          return null;
        }
      }
      if (isAuthFailure(error)) {
        expireSession(message);
        return null;
      }
      if (profile) {
        notify(`Couldn’t refresh ${profileLabel(profile, profiles.indexOf(profile))}’s information. What you see may be out of date. ${message}`, "error");
        return profile.id ?? null;
      }
      setFatalSignIn(false);
      setFatalError(message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh(); }, 0);
    return () => { window.clearTimeout(timer); window.clearTimeout(toastTimer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switching loads the chosen profile first and only replaces what is on screen once that
  // profile has loaded. On failure the current profile stays visible and the error says so.
  const selectProfile = async (nextProfileId: string) => {
    if (nextProfileId === profile?.id) return true;
    if (!nextProfileId || switchingTo) return false;
    const chosenIndex = profiles.findIndex((item) => item.id === nextProfileId);
    const chosenLabel = chosenIndex >= 0 ? profileLabel(profiles[chosenIndex], chosenIndex) : "that family member";
    const currentLabel = profile ? profileLabel(profile, profiles.findIndex((item) => item.id === profile.id)) : "the current family member";
    setSwitchingTo(nextProfileId);
    try {
      const data = await loadWorkspace(nextProfileId, lastWorkspace.current);
      if (data.profile?.id !== nextProfileId) throw new Error("A different profile was returned.");
      applyWorkspace(data);
      const loadedIndex = data.profiles.findIndex((item) => item.id === nextProfileId);
      const loadedLabel = data.profile.displayName.trim() || (loadedIndex >= 0 ? profileLabel(data.profiles[loadedIndex], loadedIndex) : chosenLabel);
      setAnnouncement(`Now viewing ${loadedLabel}.`);
      return true;
    } catch (error) {
      if (isAuthFailure(error)) {
        expireSession(error.message);
        return false;
      }
      const reason = error instanceof Error ? ` (${error.message})` : "";
      notify(`Couldn’t switch to ${chosenLabel}${reason}. You are still viewing ${currentLabel}.`, "error");
      if (error instanceof ApiError && error.status === 404) void refresh(profile?.id ?? null);
      return false;
    } finally {
      setSwitchingTo(null);
    }
  };

  const openDocumentsForCase = (caseId: string) => {
    setDocCaseFilter(caseId);
    go("documents");
  };

  // Removing a member keeps the existing confirm-then-delete flow. If the person being
  // viewed is removed, the view falls back to the account holder the server returns.
  const handleDeleteProfile = async (target: ImmigrationProfile): Promise<boolean> => {
    if (!target.id || target.isPrimary || profiles.length <= 1) return false;
    const label = target.displayName || "this family member";
    try {
      const result = await api<{ profile: ImmigrationProfile | null; profiles: ImmigrationProfile[] }>(
        `/api/profile?profileId=${encodeURIComponent(target.id)}`,
        { method: "DELETE" },
      );
      const nextId = activeProfileId === target.id ? (result.profile?.id ?? null) : activeProfileId;
      setActiveProfileId(nextId);
      await refresh(nextId);
      notify(`${label} removed from your family members.`);
      return true;
    } catch (error) {
      if (isAuthFailure(error)) {
        expireSession(error.message);
        return false;
      }
      notify(error instanceof Error ? error.message : "Unable to remove this family member.", "error");
      return false;
    }
  };

  const toastNode = toast && <div className={`toast ${toast.tone}`} role={toast.tone === "error" ? "alert" : "status"}><span><Icon name={toast.tone === "error" ? "alert" : "check"} /></span>{toast.message}</div>;

  if (loading) return <LoadingScreen />;
  if (fatalError) return <ErrorScreen message={fatalError} signIn={fatalSignIn} onRetry={() => { setLoading(true); void refresh(); }} />;
  if (!profile && view === "settings") return <main className="onboarding-shell"><button type="button" className="secondary" onClick={() => go("home")}>Back to setup</button><SettingsPage memberCount={0} onManageFamily={() => go("home")} onConnect={() => go("settings", { connect: true })} /></main>;
  if (!profile) return <Onboarding onSettings={() => go("settings")} onSaved={(createdId) => { setLoading(true); void refresh(createdId ?? null); }} />;
  if (addingProfile) {
    return (
      <>
        <Onboarding
          mode="add"
          onCancel={() => setAddingProfile(false)}
          onSaved={(createdId) => {
            setAddedMember({ id: createdId });
            setAddingProfile(false);
            setLoading(true);
            // Adding someone is a management action: who you're viewing stays the same.
            void refresh(activeProfileId);
          }}
        />
        {toastNode}
      </>
    );
  }

  const profileList = pinPrimary(profiles.length ? profiles : [profile]);
  const colors = familyColors(profileList);
  const activeIndex = Math.max(0, profileList.findIndex((item) => item.id === profile.id));
  const person = personFor(profile, activeIndex);
  const primary = profileList.find((item) => item.isPrimary) ?? profileList[0];
  const editingIndex = editingMemberId ? profileList.findIndex((item) => item.id === editingMemberId) : -1;
  const editingMember = editingIndex >= 0 ? profileList[editingIndex] : null;
  const openFamily = () => go("family");
  const blockedView = unavailableView(view, issues);
  const addedProfile = addedMember?.id ? profiles.find((item) => item.id === addedMember.id) : undefined;
  const navButtons = (compact: boolean) => NAV.map((item) => <button type="button" key={item.id} className={view === item.id ? "active" : ""} aria-current={view === item.id ? "page" : undefined} onClick={() => go(item.id)}><Icon name={item.icon} size={compact ? 24 : 18} /><span>{compact ? item.short : item.label}</span></button>);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content" onClick={(event) => { event.preventDefault(); document.getElementById("main-content")?.focus(); }}>Skip to main content</a>
      <span className="visually-hidden" aria-live="polite">{announcement}</span>
      {/* Desktop: left sidebar (switcher on top, five tabs, Settings at the bottom).
          Phone: the same element is the top bar (switcher left, Settings gear right). */}
      <aside className="app-sidebar">
        <div className="app-sidebar-inner">
          <FamilySwitcher
            profiles={profileList}
            colors={colors}
            active={profile}
            familyCases={familyCases}
            familyCasesUnavailable={issues.some((issue) => issue.section === "familyCases")}
            switchingTo={switchingTo}
            onSelect={(id) => void selectProfile(id)}
            onManage={openFamily}
          />
          <nav className="primary-nav" aria-label="Primary navigation">{navButtons(false)}</nav>
          <button type="button" className={`settings-entry ${view === "settings" ? "active" : ""}`} aria-current={view === "settings" ? "page" : undefined} aria-label="Settings" onClick={() => go("settings")}><Icon name="gear" size={20} /><span>Settings</span></button>
        </div>
      </aside>

      <main id="main-content" tabIndex={-1} className="app-main">
        {!profile.isPrimary && profile.id !== primary.id && (
          <div className="viewing-bar" role="status" style={colorVars(colors[activeIndex])} data-testid="viewing-bar">
            <span className="viewing-dot" aria-hidden="true" />
            <span className="viewing-text">Viewing <b>{person.name}</b> ({relationshipLabel(profile)})</span>
            <button type="button" disabled={!!switchingTo || !primary.id} onClick={() => { if (primary.id) void selectProfile(primary.id); }}>Back to me</button>
          </div>
        )}

        <section className="workspace" aria-busy={switchingTo ? true : undefined}>
          {addedMember && <div className="workspace-notice" role="status">
            <p>{addedProfile ? `${profileLabel(addedProfile, profiles.indexOf(addedProfile))} was added. You are still viewing ${person.name}.` : "Family member added. Your current view has not changed."}</p>
            <div className="notice-actions"><button type="button" className="secondary" disabled={!!switchingTo} onClick={async () => {
              if (!addedMember.id) { openFamily(); return; }
              if (await selectProfile(addedMember.id)) { setAddedMember(null); go("plan"); }
            }}>{switchingTo === addedMember.id ? "Loading plan…" : addedMember.id ? "View their plan" : "View family members"}</button><button type="button" className="text-button" onClick={() => setAddedMember(null)}>Dismiss</button></div>
          </div>}
          {issues.length > 0 && <div className="workspace-notice warning" role="status">
            <p>Some information could not be loaded.</p>
            <ul>{issues.map((issue) => <li key={issue.section}>{({ documents: "Documents", cases: "Cases", familyCases: "Family cases" })[issue.section]}: {issue.stale ? "showing previously loaded information, which may be out of date." : "unavailable, not an empty list."}</li>)}</ul>
            <button type="button" className="secondary" onClick={() => void refresh()}>Try again</button>
          </div>}
          {blockedView && <div className="page"><h1>{NAV.find((item) => item.id === view)?.label ?? "Workspace"}</h1><p>This view needs the information listed above. Try again, or use another tab while it is unavailable.</p></div>}

          {!blockedView && view === "home" && <HomeView key={profile.id ?? "primary"} profile={profile} person={person} plan={plan} documents={documents} cases={cases} onNavigate={go} onEdit={() => setProfileOpen(true)} />}
          {!blockedView && view === "plan" && <PlanView key={profile.id ?? "primary"} profile={profile} person={person} plan={plan} documents={documents} cases={cases} onEdit={() => setProfileOpen(true)} onNavigate={go} onRefresh={async () => { await refresh(); }} notify={notify} />}
          {!blockedView && view === "documents" && <DocumentsView key={profile.id ?? "primary"} profileId={profile.id} profile={profile} person={person} documents={documents} cases={cases} caseFilter={docCaseFilter} onFilterConsumed={() => setDocCaseFilter(null)} onChanged={async () => { await refresh(); }} notify={notify} />}
          {!blockedView && view === "cases" && <CasesView key={profile.id ?? "primary"} profileId={profile.id} person={person} cases={cases} documents={documents} navigation={navigation}
            profiles={profileList} familyCases={familyCases}
            onMemberAdded={(member) => setProfiles((list) => [...list, member])}
            onShowCase={async (id, caseId) => {
              if (!await selectProfile(id)) return false;
              go("cases", { focusCaseId: caseId });
              return true;
            }}
            onChanged={async () => { await refresh(); }} onOpenDocuments={openDocumentsForCase} notify={notify} />}
          {view === "assistant" && <AssistantView key={profile.id ?? "primary"} profileId={profile.id} person={person} plan={plan} messages={conversations[profile.id ?? "primary"] ?? []}
            setMessages={(update) => { const id = profile.id ?? "primary"; setConversations((current) => ({ ...current, [id]: update(current[id] ?? []) })); }}
            onConnect={() => go("settings", { connect: true })} />}
          {view === "extension" && <ExtensionView key={profile.id ?? "primary"} profile={profile} person={person} onBack={() => go("plan")} onEdit={() => setProfileOpen(true)} notify={notify} />}
          {view === "settings" && <SettingsPage notificationProfiles={profileList} memberCount={profileList.length} onManageFamily={openFamily} onConnect={() => go("settings", { connect: true })} />}
          {view === "family" && (
            <FamilyMembersView
              profiles={profileList}
              colors={colors}
              onBack={() => go(familyReturn)}
              onAdd={() => setAddingProfile(true)}
              onEdit={(id) => { setEditingMemberId(id); go("member"); }}
            />
          )}
          {view === "member" && (editingMember ? (
            <MemberDetailsView
              key={editingMember.id}
              member={editingMember}
              index={editingIndex}
              color={colors[editingIndex]}
              canDelete={!editingMember.isPrimary && profileList.length > 1}
              onBack={() => go("family")}
              onSaved={async () => {
                await refresh(activeProfileId);
                notify("Details saved. The action plan has been recalculated.");
                go("family");
              }}
              onDelete={async () => {
                setRemoveMember(editingMember);
              }}
            />
          ) : <FamilyMembersView profiles={profileList} colors={colors} onBack={() => go(familyReturn)} onAdd={() => setAddingProfile(true)} onEdit={(id) => { setEditingMemberId(id); go("member"); }} />)}
        </section>
      </main>

      <nav className="bottom-nav" aria-label="Main navigation">{navButtons(true)}</nav>

      {profileOpen && (
        <ProfileDialog
          profile={profile}
          canDelete={!profile.isPrimary && profileList.length > 1}
          onDelete={async () => {
            setProfileOpen(false);
            setRemoveMember(profile);
          }}
          onClose={() => setProfileOpen(false)}
          onSaved={async () => {
            setProfileOpen(false);
            await refresh();
            notify("Details saved and action plan recalculated.");
          }}
        />
      )}
      {removeMember && <ActionSheet title="Remove family member?" onClose={() => { if (!removingMember) setRemoveMember(null); }}>
        <p>Remove {removeMember.displayName || "this family member"} from your family members, with their saved documents, cases, and completed tasks? This cannot be undone.</p>
        <button type="button" className="primary destructive" disabled={removingMember} onClick={async () => {
          setRemovingMember(true);
          if (await handleDeleteProfile(removeMember)) { setRemoveMember(null); setEditingMemberId(null); go("family"); }
          setRemovingMember(false);
        }}>{removingMember ? "Removing…" : "Remove"}</button>
      </ActionSheet>}
      {toastNode}
    </div>
  );
}

function colorVars(color: MemberColor) { return { "--member": color.strong, "--member-soft": color.soft } as React.CSSProperties; }
function MemberAvatar({ name, color, size }: { name: string; color: MemberColor; size?: "sm" | "lg" }) {
  return <span className={`avatar member-avatar${size ? ` ${size}` : ""}`} style={colorVars(color)} aria-hidden="true">{initials(name)}</span>;
}
// The account holder is always listed first; everyone else keeps the order they were added.
function pinPrimary(list: ImmigrationProfile[]) { return [...list].sort((a, b) => Number(!!b.isPrimary) - Number(!!a.isPrimary)); }
function casesFor(familyCases: TrackedCase[], item: ImmigrationProfile) {
  const itemId = item.id ?? "";
  return familyCases.filter((entry) => (entry.profileId || "") === itemId || (!entry.profileId && !!item.isPrimary));
}

// "Who am I looking at" is global context: one switcher, same place on every page.
// Choosing someone closes the panel and reloads the current page for that person;
// the panel never holds sign-out or edit/delete controls.
function FamilySwitcher({ profiles, colors, active, familyCases, familyCasesUnavailable = false, switchingTo, onSelect, onManage }: {
  profiles: ImmigrationProfile[];
  colors: MemberColor[];
  active: ImmigrationProfile;
  familyCases: TrackedCase[];
  familyCasesUnavailable?: boolean;
  switchingTo: string | null;
  onSelect: (id: string) => void;
  onManage: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [todos, setTodos] = useState<Record<string, number>>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);
  const outsideDismissRef = useRef(false);
  const headingId = useId();
  const profileKey = profiles.map((item) => item.id ?? "").join(",");

  useEffect(() => {
    if (!open) {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        if (!outsideDismissRef.current) triggerRef.current?.focus({ preventScroll: true });
        outsideDismissRef.current = false;
      }
      return;
    }
    wasOpenRef.current = true;
    outsideDismissRef.current = false;
    const onPointer = (event: MouseEvent | TouchEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        outsideDismissRef.current = true;
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); return; }
      if (event.key === "Tab") {
        const focusable = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled),[href],[tabindex]:not([tabindex="-1"])') ?? []);
        if (!focusable.length) return;
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && (document.activeElement === first || !panelRef.current?.contains(document.activeElement))) {
          event.preventDefault(); last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !panelRef.current?.contains(document.activeElement))) {
          event.preventDefault(); first.focus();
        }
      }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("touchstart", onPointer);
    document.addEventListener("keydown", onKey);
    (rootRef.current?.querySelector<HTMLElement>("[role=menuitemradio][aria-checked=true]") ?? rootRef.current?.querySelector<HTMLElement>("[role^=menuitem]"))?.focus();
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("touchstart", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // To-do counts for the one-line summaries: open actions inside their window
  // (the same "keep in view" count the action plan shows), loaded when the panel opens.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const today = localToday();
    void Promise.allSettled(profiles.filter((item) => item.id).map(async (item) => {
      const data = await api<{ plan: PlanResult | null }>(`/api/plan?profileId=${encodeURIComponent(item.id as string)}`);
      const groups = segmentPlan(data.plan?.items ?? [], today);
      return [item.id as string, groups.attention.length + groups.coming.length] as const;
    })).then((results) => {
      if (cancelled) return;
      const next: Record<string, number> = {};
      for (const result of results) if (result.status === "fulfilled") next[result.value[0]] = result.value[1];
      setTodos(next);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, profileKey]);

  const moveFocus = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)") ?? []);
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown" ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  const activeIndex = Math.max(0, profiles.findIndex((item) => item.id === active.id));
  const activeName = profileLabel(active, activeIndex);
  const activeRelationship = relationshipLabel(active);
  const pendingIndex = switchingTo ? profiles.findIndex((item) => item.id === switchingTo) : -1;
  const close = () => { setOpen(false); triggerRef.current?.focus(); };

  return <div className="switcher" ref={rootRef}>
    <button ref={triggerRef} type="button" className={`switcher-trigger ${open ? "open" : ""}`} aria-haspopup="dialog" aria-expanded={open} aria-label={`Viewing ${activeName} (${activeRelationship}). Switch who you’re viewing`} onClick={() => setOpen((value) => !value)}>
      <MemberAvatar name={active.displayName} color={colors[activeIndex]} />
      <span className="switcher-text"><strong>{pendingIndex >= 0 ? `Switching to ${profileLabel(profiles[pendingIndex], pendingIndex)}…` : activeName}</strong><small>{activeRelationship}<span className="switcher-stage"> · {profileStatusLabel(active)}</span></small></span>
      <Icon name="chevronDown" size={16} />
    </button>
    {open && <>
      <div className="switcher-backdrop" aria-hidden="true" onClick={close} />
      <div ref={panelRef} className="switcher-panel" role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <span className="sheet-handle" aria-hidden="true" />
        <div className="switcher-head">
          <p className="switcher-menu-label" id={headingId}>Switch who you’re viewing</p>
          <button type="button" className="switcher-close" aria-label="Close" onClick={close}><Icon name="close" size={18} /></button>
        </div>
        <div className="switcher-menu" role="menu" aria-labelledby={headingId} onKeyDown={moveFocus}>
          {profiles.map((item, idx) => {
            const isActive = item.id === active.id;
            return <button type="button" role="menuitemradio" aria-checked={isActive} key={item.id ?? idx} className={isActive ? "current" : ""} disabled={!!switchingTo} onClick={() => { setOpen(false); if (item.id && !isActive) onSelect(item.id); }}>
              <MemberAvatar name={item.displayName} color={colors[idx]} />
              <span className="switcher-item-text"><strong>{profileLabel(item, idx)} <span className="rel-tag">{relationshipLabel(item)}</span></strong><small>{familyCasesUnavailable ? "Case counts unavailable" : memberSummary(casesFor(familyCases, item).length, item.id && item.id in todos ? todos[item.id] : null)}</small></span>
              {isActive && <Icon name="check" size={18} />}
            </button>;
          })}
          <div className="switcher-divider" role="separator" />
          <button type="button" role="menuitem" className="switcher-manage" onClick={() => { setOpen(false); onManage(); }}><Icon name="gear" size={18} /><span>Manage family members</span><Icon name="chevron" size={16} /></button>
        </div>
      </div>
    </>}
  </div>;
}

// Account-holder settings: family members, the signed-in account and sign-out.
function SettingsPage({ memberCount, onManageFamily, onConnect, notificationProfiles = [] }: { notificationProfiles?: ImmigrationProfile[]; memberCount: number; onManageFamily: () => void; onConnect: () => void }) {
  const others = memberCount - 1;
  return <div className="page settings-page">
    <section className="page-intro"><div><h1>Settings</h1><p>Manage your family members and your signed-in account.</p></div></section>
    <button type="button" className="text-button" onClick={onConnect}>Connect your own AI ›</button>
    <section className="settings-card">
      <div><h2>Family members</h2><p>{others > 0 ? `You and ${others} family member${others === 1 ? "" : "s"}.` : memberCount === 0 ? "No profiles saved yet." : "Just you so far."} Add someone, or update a member’s details.</p></div>
      <div className="settings-actions"><button type="button" className="secondary" onClick={onManageFamily}><Icon name="users" /> Manage family members</button></div>
    </section>
    <section className="settings-card">
      <div><h2>Account</h2><p>Your files and records are visible only in your signed-in account. Other users cannot see them. Signing out ends the session for every family member in this account.</p></div>
      <div className="settings-actions"><AccountSignOut /></div>
    </section>
    <NotificationSettings profiles={notificationProfiles} />
    <AccountDeletion />
    <section id="connect"><p>Ask your own AI about the cases, dates and tasks you saved here.</p><AgentConnect /></section>
    <p className="legal-note">Immigrant OS provides general administrative information, not legal advice. It does not determine eligibility or replace a DSO, employer counsel, accredited representative, or immigration attorney.</p>
  </div>;
}

function PlanView({ profile, person, plan, documents, cases, onEdit, onNavigate, onRefresh, notify }: { profile: ImmigrationProfile; person: Person; plan: PlanResult | null; documents: SavedDocument[]; cases: TrackedCase[]; onEdit: () => void; onNavigate: (view: View) => void; onRefresh: () => Promise<void>; notify: Notify }) {
  const [busy, setBusy] = useState("");
  const items = plan?.items ?? [];
  const missing = plan?.missingFields ?? [];
  // Urgency segmentation (UX audit spec A): the hero is gated on the
  // "attention" segment, far-future items collapse to one-line Later rows,
  // and dateless ongoing reviews are folded away and never counted as open.
  const groups = segmentPlan(items, localToday());
  const infoNotes = groups.ongoing.filter((item) => item.severity === "info");
  const ongoingReviews = groups.ongoing.filter((item) => item.severity !== "info");
  const actionableItems = items.filter((item) => item.severity !== "info");
  const hero = groups.attention[0] ?? null;
  const inViewCount = groups.attention.length + groups.coming.length;
  const doneCount = groups.done.length;
  const nextFuture = [...groups.coming, ...groups.later]
    .filter((item) => item.opensAt)
    .sort((a, b) => (a.opensAt as string).localeCompare(b.opensAt as string))[0];
  const extensionEvents = extensionCalendarEvents(profile);
  const exportCalendar = () => {
    if (!profile.id) {
      notify("Save your details before exporting dates to your calendar.");
      return;
    }
    const calendar = calendarFile(profile.id, plan ?? { items: [] }, extensionEvents);
    if (calendar === null) {
      notify("No dates to export yet. Add a date to your plan or check whether your dated tasks are already marked done.");
      return;
    }
    const url = URL.createObjectURL(new Blob([calendar], { type: "text/calendar;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url; link.download = "immigrant-os-dates.ics"; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify("Calendar downloaded: a snapshot with calendar alarms and planning-window events where applicable. Your calendar app handles imported alarms; later edits do not auto-sync. Calendar export does not schedule app notifications. Supported app builds offer separate opt-in device reminders in Settings.");
  };

  const toggle = async (item: PlanItem) => {
    setBusy(item.id);
    try {
      await api("/api/actions", {
        method: "POST",
        body: JSON.stringify({ actionKey: item.id, completed: !item.completed, profileId: profile.id }),
      });
      await onRefresh();
      notify(item.completed ? "Action reopened." : "Action marked complete.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Unable to update action.", "error");
    } finally {
      setBusy("");
    }
  };

  const whose = person.isSelf ? "your" : person.possessive;
  const addDatesTitle = person.isSelf ? "Add your dates to see your plan" : `Add ${person.possessive} dates to see the plan`;
  const s = (count: number) => count === 1 ? "" : "s";
  const subtitle = inViewCount
    ? `${inViewCount} action${s(inViewCount)} to keep in view, built from ${whose} saved dates.${missing.length ? ` Add ${missing.length} more date${s(missing.length)} to complete the plan.` : ""}`
    : missing.length ? `The plan is built from the dates you save. ${missing.length} date${s(missing.length)} still missing.` : actionableItems.length && doneCount === actionableItems.length ? "Everything in this plan is marked complete." : items.length ? "Your dates are tracked. Nothing is inside its action window yet." : "Add more dates to see review tasks.";
  const monthYear = (value: string) => new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`));

  const sourceLinks = (item: PlanItem) => itemSources(item).length
    ? itemSources(item).map((source) => <a className="plan-source" key={source.url} href={source.url} target="_blank" rel="noreferrer">{source.label} <Icon name="external" /></a>)
    : item.sourceNote ? <p className="source-note">{item.sourceNote}</p> : null;

  const details = (item: PlanItem) => <details><summary>{item.severity === "info" ? "Why this note?" : "Why this date?"}</summary><ul>{item.basis.map((basis) => <li key={basis}>{basis}</li>)}</ul>{itemSources(item).map((source) => <p className="source-version" key={source.url}>{source.label} · {source.ruleVersion}</p>)}{item.sourceNote ? <p className="source-note">{item.sourceNote}</p> : null}<p className="action-limits">General administrative information only; not legal advice and not an eligibility determination.</p></details>;

  const infoRow = (item: PlanItem) => <article className="action-row info-row" key={item.id}><span className="info-icon" aria-hidden="true"><Icon name="info" size={18} /></span><div className="action-date"><b>Note</b><span>Informational</span></div><div className="action-copy"><div className="tag-row"><span className="tag ongoing">Note</span></div><h3>{item.title}</h3><p>{item.description}</p>{sourceLinks(item)}{details(item)}</div></article>;

  const row = (item: PlanItem) => item.severity === "info" ? infoRow(item) : <article className={`action-row ${item.completed ? "done" : ""}`} key={item.id}><button className="check-button" disabled={busy === item.id} onClick={() => toggle(item)} aria-label={item.completed ? `Mark “${item.title}” not done` : `Mark “${item.title}” done`} aria-pressed={item.completed}>{item.completed && <Icon name="check" size={14} />}</button><div className="action-date">{item.dueDate ? <><b>{month(item.dueDate)} {day(item.dueDate)}</b><span>{year(item.dueDate)}</span></> : <><b>Ongoing</b><span>No fixed date</span></>}</div><div className="action-copy"><TagRow item={item} /><h3>{item.title}</h3><p>{item.description}</p>{sourceLinks(item)}{details(item)}</div></article>;

  const laterRow = (item: PlanItem) => <article className="action-row later" key={item.id}><span className="check-placeholder" aria-hidden="true" /><div className="action-date">{item.dueDate ? <><b>{month(item.dueDate)} {day(item.dueDate)}</b><span>{year(item.dueDate)}</span></> : null}</div><div className="action-copy"><h3>{item.title}</h3><p className="later-starts">Starts {item.opensAt ? monthYear(item.opensAt) : ""} — nothing to do yet.</p>{details(item)}</div></article>;

  const missingCard = missing.length ? <section className="missing-card"><div className="missing-icon"><Icon name="alert" /></div><div><h2>{missing.length} date{s(missing.length)} missing from {whose} plan</h2><p>Some actions can’t be shown until these are saved.</p><ul>{missing.map((field) => <li key={field}>{field}</li>)}</ul><button onClick={onEdit}>Add missing dates <Icon name="arrow" /></button></div></section> : null;

  return <div className="page plan-page">
    <section className="page-intro"><div><h1>Action plan<span className="visually-hidden"> for {person.name}</span></h1><p>{subtitle}</p></div><div className="intro-actions"><button className="secondary" onClick={onEdit}><Icon name="edit" /> Edit details</button><button className="secondary" onClick={exportCalendar}><Icon name="download" /> Export calendar</button><button className="icon-action" onClick={() => window.print()} aria-label="Print action plan" title="Print action plan"><Icon name="print" /></button></div></section>

    {hero ? <>
      <section className={`next-action ${timing(hero).tone}`} aria-labelledby="next-action-title"><div className="next-date">{hero.dueDate ? <><span>{month(hero.dueDate)}</span><strong>{day(hero.dueDate)}</strong><small>{year(hero.dueDate)}</small></> : <span className="no-date">No fixed date</span>}</div><div className="next-copy"><p className="next-label">Next up</p><TagRow item={hero} /><h2 id="next-action-title">{hero.title}</h2><p>{hero.description}</p><div className="basis"><span>Based on</span>{hero.basis.map((value) => <b key={value}>{value}</b>)}</div>{sourceLinks(hero)}</div><button className="secondary complete-button" disabled={busy === hero.id} onClick={() => toggle(hero)}><Icon name="check" /> Mark done</button></section>
      {missingCard}
    </> : nextFuture || ongoingReviews.length ? <>
      <section className="next-action calm" aria-labelledby="next-action-title"><div className="next-date">{nextFuture?.opensAt ? <><span>{month(nextFuture.opensAt)}</span><strong>{day(nextFuture.opensAt)}</strong><small>{year(nextFuture.opensAt)}</small></> : <span className="no-date">No fixed date</span>}</div><div className="next-copy"><p className="next-label">All quiet</p><h2 id="next-action-title">Nothing needs attention right now</h2><p>{nextFuture ? <>Next: {nextFuture.title} — starts {monthYear(nextFuture.opensAt as string)}. {nextFuture.description}</> : "Ongoing reviews are listed below — open one whenever you want to check in."}</p></div></section>
      {missingCard}
    </> : missing.length ? <section className="plan-empty"><span className="plan-empty-icon"><Icon name="plan" /></span><h2>{addDatesTitle}</h2><p>Review tasks appear once these dates are saved. Each one shows where to find it.</p><ul>{missing.map((field) => <li key={field}>{field}</li>)}</ul><button className="primary" onClick={onEdit}><Icon name="plus" /> Add dates</button></section>
      : actionableItems.length ? <section className="all-done"><Icon name="check" /><h2>All caught up</h2><p>Every action in {whose} plan is marked done. New actions appear when {person.isSelf ? "you update your" : `you update ${person.possessive}`} dates.</p></section>
      : infoNotes.length ? <section className="next-action calm" aria-labelledby="next-action-title"><div className="next-date"><span className="no-date">No fixed date</span></div><div className="next-copy"><p className="next-label">All quiet</p><h2 id="next-action-title">Nothing needs attention right now</h2><p>Informational notes about {whose} saved profile are listed below.</p></div></section>
      : <section className="plan-empty"><span className="plan-empty-icon"><Icon name="plan" /></span><h2>Nothing to schedule yet</h2><p>Add more dates, such as a passport or work-permit expiration, to see review tasks here.</p><button className="primary" onClick={onEdit}><Icon name="edit" /> Edit details</button></section>}

    {profile.lifecycleStage === "VISITOR" && <ExtensionEntryCard profile={profile} onOpen={() => onNavigate("extension")} />}

    {items.length ? <p className="review-note"><Icon name="info" size={18} /><span>Dates come from what you entered. Before acting on one, check it against the official source under “Why this date?”.</span></p> : null}

    {groups.attention.length > 1 ? <section className="section-block"><div className="section-heading"><div><h2>Needs attention</h2></div><span>{groups.attention.length - 1} more</span></div><div className="action-list">{groups.attention.slice(1).map(row)}</div></section> : null}

    {groups.coming.length ? <section className="section-block"><div className="section-heading"><div><h2>Coming up</h2></div><span>{groups.coming.length} in window</span></div><div className="action-list">{groups.coming.map(row)}</div></section> : null}

    {groups.later.length ? <section className="section-block"><div className="section-heading"><div><h2>Later</h2></div><span>{groups.later.length} tracked</span></div><div className="action-list">{groups.later.map(laterRow)}</div></section> : null}

    {infoNotes.length ? <section className="section-block" aria-label="Notes"><div className="section-heading"><div><h2>Notes</h2></div><span>{infoNotes.length} informational</span></div><div className="action-list">{infoNotes.map(infoRow)}</div></section> : null}

    {ongoingReviews.length ? <section className="section-block"><details className="ongoing-details"><summary>Ongoing reviews · {ongoingReviews.length}</summary><div className="action-list">{ongoingReviews.map(row)}</div></details></section> : null}

    {groups.done.length ? <section className="section-block"><div className="section-heading"><div><h2>Completed</h2></div><span>{groups.done.length} done</span></div><div className="action-list">{groups.done.map(row)}</div></section> : null}

    <section className="quick-grid"><button className="quick-card" onClick={() => onNavigate("documents")}><span className="quick-icon"><Icon name="file" /></span><div><small>Documents</small><strong>{documents.length ? `${documents.length} saved document${s(documents.length)}` : "Add your first document"}</strong><p>PDF, JPEG, or PNG · {MAX_UPLOAD_LABEL} max</p></div><Icon name="arrow" /></button><button className="quick-card" onClick={() => onNavigate("cases")}><span className="quick-icon"><Icon name="case" /></span><div><small>USCIS receipts</small><strong>{cases.length ? `${cases.length} receipt${s(cases.length)} saved` : "Add a receipt number"}</strong><p>One entry for each filing</p></div><Icon name="arrow" /></button><button className="quick-card" onClick={() => onNavigate("assistant")}><span className="quick-icon"><Icon name="spark" /></span><div><small>Assistant</small><strong>Ask about {whose} plan</strong><p>Answers from saved dates and this checklist</p></div><Icon name="arrow" /></button></section>

    <p className="legal-note">Immigrant OS provides general administrative information, not legal advice. It does not determine eligibility or replace a DSO, employer counsel, accredited representative, or immigration attorney.</p>
  </div>;
}

// Entry point to the Extension of stay (Form I-539) workspace on visitor plans.
// Dates are computed locally from the saved I-94 date with the same pure logic as the server.
function ExtensionEntryCard({ profile, onOpen }: { profile: ImmigrationProfile; onOpen: () => void }) {
  let summary = "Confirm your I-94 admission class and date to view planning references and preparation topics.";
  let tone = "";
  if (!confirmedVisitor(profile.statusSubtype)) summary = visitorGateMessage(profile.statusSubtype);
  if (confirmedVisitor(profile.statusSubtype) && profile.i94ExpirationDate) {
    try {
      const t = buildExtensionTimeline(profile.i94ExpirationDate, null, localToday());
      summary = t.phase === "after-i94-date"
        ? `The I-94 date you entered (${longDay(t.deadlineDate)}) has passed. Open to review the official sources.`
        : `45-day suggestion reference: ${longDay(t.recommendedFileByDate)} · entered I-94 date: ${longDay(t.deadlineDate)}. Not a legal deadline.`;
      tone = t.phase === "after-i94-date" || t.phase === "after-recommended-date" ? "warn" : "";
    } catch { /* invalid stored date: keep the generic summary */ }
  }
  return <button type="button" className={`quick-card ext-entry ${tone}`} onClick={onOpen}><span className="quick-icon"><Icon name="calendar" /></span><div><small>Extension of stay · Form I-539</small><strong>Need to stay longer?</strong><p>{summary}</p></div><span className="ext-entry-cta">Start <Icon name="arrow" /></span></button>;
}
function longDay(value: string) { return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`)); }

// Plain-language "when" chip that replaces the raw critical/important/planning severity tags.
function TagRow({ item }: { item: PlanItem }) {
  const [showNote, setShowNote] = useState(false);
  const noteId = useId();
  const when = timing(item);
  const isEstimate = item.confidence === "preliminary" && !item.completed;
  return <div className="tag-row"><span className={`tag ${when.tone}`}>{when.label}</span>{isEstimate ? <button type="button" className="tag estimate" aria-expanded={showNote} aria-controls={noteId} onClick={() => setShowNote((value) => !value)}>Planning date</button> : null}{isEstimate && showNote ? <p id={noteId} className="estimate-note">A planning date worked out from your saved dates, not a date shown on a document. No notification is sent.</p> : null}</div>;
}

// Home: a short summary of the person being viewed, linking into the full tabs.
function HomeView({ profile, person, plan, documents, cases, onNavigate, onEdit }: { profile: ImmigrationProfile; person: Person; plan: PlanResult | null; documents: SavedDocument[]; cases: TrackedCase[]; onNavigate: (view: View, options?: NavigateOptions) => void; onEdit: () => void }) {
  const groups = segmentPlan(plan?.items ?? [], localToday());
  const upcoming = [...groups.attention, ...groups.coming];
  const missing = plan?.missingFields ?? [];
  const whose = person.isSelf ? "your" : person.possessive;
  const hasSavedDates = [profile.programEndDate, profile.eadEndDate, profile.i94ExpirationDate, profile.passportExpirationDate, profile.visaExpirationDate, profile.priorityDate, profile.greenCardSince, profile.greenCardExpirationDate].some(Boolean);
  const s = (count: number) => count === 1 ? "" : "s";
  return <div className="page home-page">
    <section className="page-intro"><div><p className="eyebrow">{new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" }).format(new Date())}</p><h1>{person.isSelf ? `${greeting()}, ${firstName(profile.displayName)}.` : `${person.possessiveCap} overview`}</h1><p>{profileStatusLabel(profile)}</p></div></section>

    <section className="home-card" aria-labelledby="home-cases">
      <div className="home-card-head"><h2 id="home-cases">Cases ({cases.length})</h2><button type="button" className="mini-link" onClick={() => onNavigate("cases")}>All <Icon name="chevron" size={16} /></button></div>
      {cases.length ? <ul className="home-list">{cases.slice(0, 3).map((item) => <li key={item.id} className="case-summary-row"><button type="button" className="home-case-link" aria-label={`Open ${item.nickname || item.formType || item.receiptNumber} in Cases`} onClick={() => onNavigate("cases", { focusCaseId: item.id })}><span className="home-list-title">{item.nickname || caseCategoryLabel(item.category) || (item.formType ? `Form ${item.formType}` : "Case")}</span><span className="home-list-sub"><span className="fc-receipt">Receipt ···{item.receiptNumber.slice(-4)}</span> · {item.lastCheckedAt ? item.statusText : <span className="tag soon">Not checked yet</span>}</span><Icon name="chevron" /></button><CopyCaseNumber number={item.receiptNumber} /></li>)}</ul>
        : <><p className="home-empty">No cases yet. Add the receipt number from a USCIS notice to keep its status here.</p><button className="primary" onClick={() => onNavigate("cases", { addCase: true })}>Add a receipt number</button></>}
    </section>

    <section className="home-card" aria-labelledby="home-plan">
      <div className="home-card-head"><h2 id="home-plan">Coming up ({upcoming.length})</h2><button type="button" className="mini-link" onClick={() => onNavigate("plan")}>All <Icon name="chevron" size={16} /></button></div>
      {upcoming.length ? <ul className="home-list">{upcoming.slice(0, 3).map((item) => <li key={item.id}><button type="button" onClick={() => onNavigate("plan")}><span className="home-list-title">{item.dueDate ? `${month(item.dueDate)} ${day(item.dueDate)} · ` : ""}{item.title}</span><span className="home-list-sub">{timing(item).label}</span></button></li>)}</ul>
        : missing.length ? <><p className="home-empty">{hasSavedDates ? `${missing.length} date${s(missing.length)} missing from ${whose} plan.` : "No dates saved yet. Add dates from your documents to build your plan."}</p><button type="button" className="primary" onClick={onEdit}>Add dates</button></>
        : <p className="home-empty">Nothing needs attention right now.</p>}
    </section>

    <section className="quick-grid home-quick">
      <button type="button" className="quick-card" onClick={() => onNavigate("assistant")}><span className="quick-icon"><Icon name="spark" /></span><div><small>Assistant</small><strong>Ask about {whose} plan</strong><p>Answers from saved dates and this checklist</p></div><Icon name="arrow" /></button>
      <button type="button" className="quick-card" onClick={() => onNavigate("documents")}><span className="quick-icon"><Icon name="file" /></span><div><small>Documents</small><strong>{documents.length ? `${documents.length} saved document${s(documents.length)}` : "Add a first document"}</strong><p>PDF, JPEG, or PNG · {MAX_UPLOAD_LABEL} max</p></div><Icon name="arrow" /></button>
    </section>

    <section className="home-card" aria-labelledby="home-connect">
      <div className="home-card-head"><h2 id="home-connect">Connect your own AI</h2></div>
      <p className="home-connect-note">Ask your own AI about the cases, dates and tasks you saved here.</p>
      <ConnectPromptPanel variant="inline" />
    </section>

    <p className="legal-note">Immigrant OS provides general administrative information, not legal advice. It does not determine eligibility or replace a DSO, employer counsel, accredited representative, or immigration attorney.</p>
  </div>;
}

// Dates shown in the family roster: only those the member's current stage uses (same fields as the edit form).
const STAGE_DATE_FIELDS: Record<LifecycleStage, [keyof ImmigrationProfile, string][]> = {
  F1: [["programEndDate", "Program ends"], ["i94ExpirationDate", "I-94 until"], ["eadEndDate", `${WORK_PERMIT_LABEL} expires`], ["passportExpirationDate", "Passport expires"]],
  H1B: [["i94ExpirationDate", "I-94 until"], ["visaExpirationDate", "Visa expires"], ["eadEndDate", `${WORK_PERMIT_LABEL} expires`], ["passportExpirationDate", "Passport expires"]],
  VISITOR: [["i94ExpirationDate", "I-94 until"], ["visaExpirationDate", "Visa expires"], ["passportExpirationDate", "Passport expires"]],
  GREEN_CARD: [["priorityDate", "Priority date"], ["eadEndDate", `${WORK_PERMIT_LABEL} expires`], ["passportExpirationDate", "Passport expires"]],
  LPR: [["greenCardExpirationDate", GREEN_CARD_EXPIRES_LABEL], ["greenCardSince", GREEN_CARD_SINCE_LABEL], ["eadEndDate", `${WORK_PERMIT_LABEL} expires`], ["passportExpirationDate", "Passport expires"]],
  CITIZENSHIP: [["greenCardSince", GREEN_CARD_SINCE_LABEL], ["eadEndDate", `${WORK_PERMIT_LABEL} expires`], ["passportExpirationDate", "Passport expires"]],
};
function keyDates(item: ImmigrationProfile) {
  return (STAGE_DATE_FIELDS[item.lifecycleStage] ?? [])
    .filter(([field]) => item[field])
    .slice(0, 2)
    .map(([field, label]) => `${label} ${fmtDate(item[field] as string)}`);
}

// "Family members": roster and details only. Tapping a member opens their details
// for editing; it never changes who is being viewed.
function FamilyMembersView({ profiles, colors, onBack, onAdd, onEdit }: {
  profiles: ImmigrationProfile[];
  colors: MemberColor[];
  onBack: () => void;
  onAdd: () => void;
  onEdit: (id: string) => void;
}) {
  const row = (item: ImmigrationProfile) => {
    const idx = profiles.indexOf(item);
    const name = profileLabel(item, idx);
    const dates = keyDates(item);
    return <li key={item.id ?? idx}>
      <button type="button" className="member-row" disabled={!item.id} onClick={() => { if (item.id) onEdit(item.id); }} aria-label={`Edit ${name}’s details`}>
        <MemberAvatar name={item.displayName} color={colors[idx]} />
        <span className="member-row-body">
          <strong>{name}</strong>
          <small>{relationshipLabel(item)} · {profileStatusLabel(item)}</small>
          <small className="member-meta">{dates.length ? dates.join(" · ") : "No key dates saved yet"}</small>
        </span>
        <span className="member-row-edit">Edit <Icon name="chevron" size={16} /></span>
      </button>
    </li>;
  };
  const self = profiles.filter((item) => item.isPrimary);
  const others = profiles.filter((item) => !item.isPrimary);
  return <div className="page family-page">
    <button type="button" className="back-link" onClick={onBack}><Icon name="back" size={18} /> Back</button>
    <section className="page-intro"><div><p className="eyebrow">Settings</p><h1>Family members</h1></div><div className="intro-actions"><button type="button" className="primary" onClick={onAdd}><Icon name="plus" /> Add a family member</button></div></section>
    <p className="family-note" data-testid="family-members-note"><Icon name="info" size={18} /><span>Manage each family member’s basic details here. To see someone’s cases, documents, or plan, use “Switch who you’re viewing” at the top left.</span></p>
    {self.length ? <section className="section-block"><div className="section-heading"><div><h2>You (account holder)</h2></div></div><ul className="member-list">{self.map(row)}</ul></section> : null}
    <section className="section-block"><div className="section-heading"><div><h2>Other family members ({others.length})</h2></div></div>
      {others.length ? <ul className="member-list">{others.map(row)}</ul> : <p className="home-empty">No other family members yet. Use “Add a family member” to add a spouse, child, or parent.</p>}
    </section>
  </div>;
}

// "Member details": edit one member's saved fields. Saving never changes who is being viewed.
function MemberDetailsView({ member, index, color, canDelete, onBack, onSaved, onDelete }: {
  member: ImmigrationProfile;
  index: number;
  color: MemberColor;
  canDelete: boolean;
  onBack: () => void;
  onSaved: () => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<ImmigrationProfile>({ ...member, relationship: member.relationship ?? "other" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const name = profileLabel(member, index);
  const save = async (event: FormEvent) => {
    event.preventDefault(); setSaving(true); setError("");
    try { await api("/api/profile", { method: "PUT", body: JSON.stringify({ ...draft, profileId: member.id }) }); await onSaved(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to save details."); setSaving(false); }
  };
  return <div className="page member-page">
    <button type="button" className="back-link" onClick={onBack}><Icon name="back" size={18} /> Family members</button>
    <section className="page-intro member-intro"><MemberAvatar name={member.displayName} color={color} size="lg" /><div><p className="eyebrow">Member details</p><h1>{name}</h1><p>{relationshipLabel(member)} · Changes here update this member’s action plan. They don’t change who you’re viewing.</p></div></section>
    <form className="settings-card member-form" onSubmit={save}>
      <StageTabs draft={draft} setDraft={setDraft} />
      {draft.lifecycleStage !== member.lifecycleStage && <p className="stage-change-note" role="status"><Icon name="info" size={16} /><span>Changing the stage resets the status choice. Dates saved for the old stage are kept but not shown here, and only dates used by the new stage appear in the plan.</span></p>}
      <ProfileFields draft={draft} setDraft={setDraft} nameLabel={member.isPrimary ? "Your name" : "Name"} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="secondary" onClick={onBack}>Cancel</button><button className="primary" disabled={saving}>{saving ? "Saving…" : "Save details"}</button></div>
    </form>
    <section className="danger-zone" aria-labelledby="danger-zone-title">
      <h2 id="danger-zone-title">Remove from family members</h2>
      {canDelete
        ? <><p>Removes {name} and their saved documents, cases, and completed tasks. You’ll be asked to confirm. This cannot be undone.</p><button type="button" className="secondary danger-text" disabled={saving} onClick={() => void onDelete()}><Icon name="trash" /> Remove {name}</button></>
        : <p>This is you, the account holder, so it can’t be removed.</p>}
    </section>
  </div>;
}

function StageTabs({ draft, setDraft }: { draft: ImmigrationProfile; setDraft: (profile: ImmigrationProfile) => void }) {
  return <div className="stage-tabs">{STAGE_OPTIONS.map((stage) => <button type="button" className={draft.lifecycleStage === stage.id ? "active" : ""} onClick={() => stage.id !== draft.lifecycleStage && setDraft({ ...draft, lifecycleStage: stage.id, statusSubtype: stageDefaults(stage.id, draft.displayName).statusSubtype, admissionBasis: stageDefaults(stage.id, draft.displayName).admissionBasis })} key={stage.id} aria-pressed={draft.lifecycleStage === stage.id}>{stage.label}<small>{stage.short}</small></button>)}</div>;
}

function DocumentsView({ profileId, profile, person, documents, cases, caseFilter, onFilterConsumed, onChanged, notify }: { profileId?: string; profile: ImmigrationProfile; person: Person; documents: SavedDocument[]; cases: TrackedCase[]; caseFilter: string | null; onFilterConsumed: () => void; onChanged: () => Promise<void>; notify: Notify }) {
  const [query, setQuery] = useState("");
  const [selectedType, setSelectedType] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<SavedDocument | null>(null);
  const [deleting, setDeleting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const typeRef = useRef<HTMLSelectElement>(null);
  // The file is picked first; the type is chosen afterwards on a pending card, so the user
  // sees which file they are labelling. Upload still happens in one POST with both values.
  const [pending, setPending] = useState<File | null>(null);
  const [kind, setKind] = useState("");
  const [linkCaseId, setLinkCaseId] = useState("");
  const [uploading, setUploading] = useState(false);
  const [filter, setFilter] = useState<string | null>(caseFilter);
  const [preview, setPreview] = useState<SavedDocument | null>(null);
  const profileParam = profileId ? `&profileId=${encodeURIComponent(profileId)}` : "";
  const keyDocs = keyDocuments(documents);
  const filterCase = filter ? cases.find((entry) => entry.id === filter) : undefined;
  const types = [...new Set(documents.map((entry) => entry.kind))];
  const showTypes = documents.length >= 5 && types.length >= 2;
  // Deleting the last file of a type must not leave an invisible active filter.
  const typeFilter = showTypes && types.includes(selectedType) ? selectedType : "";
  const searching = !!query.trim() || !!filter || !!typeFilter;
  const pinnedIds = new Set(keyDocs.map((slot) => slot.document.id));
  const matchingDocuments = documents.filter((entry) => (!filter || entry.caseId === filter) && (!typeFilter || entry.kind === typeFilter) && matchesDocument(entry, query, documentKindLabel(entry.kind), cases.find((item) => item.id === entry.caseId)));
  const visibleDocuments = matchingDocuments.filter((entry) => searching || !pinnedIds.has(entry.id));
  const showAllDocuments = () => { setQuery(""); setFilter(null); setSelectedType(""); };
  const downloadUrl = (entry: SavedDocument) => `/api/documents?download=${encodeURIComponent(entry.id)}${profileParam}`;

  useEffect(() => {
    if (caseFilter) {
      onFilterConsumed();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (file?: File) => {
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      notify(`${file.name} is ${formatBytes(file.size)}. Files can be up to ${MAX_UPLOAD_LABEL}; try a smaller scan or a PDF.`, "error");
      return;
    }
    setPending(file);
    setKind(guessDocumentKind(file.name));
    setLinkCaseId(filter ?? "");
    window.setTimeout(() => typeRef.current?.focus(), 0);
  };
  const cancel = () => { setPending(null); setKind(""); setLinkCaseId(""); };

  const upload = async (event: FormEvent) => {
    event.preventDefault();
    if (!pending || !kind) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.set("file", pending);
      form.set("kind", kind);
      if (linkCaseId) form.set("caseId", linkCaseId);
      if (profileId) form.set("profileId", profileId);
      await api("/api/documents", { method: "POST", body: form });
      const name = pending.name;
      cancel();
      await onChanged();
      notify(`${name} saved to ${person.possessive} documents.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Upload failed.", "error");
    } finally {
      setUploading(false);
    }
  };

  const remove = async (document: SavedDocument) => {
    setDeleting(true);
    try {
      await api(`/api/documents?id=${encodeURIComponent(document.id)}${profileParam}`, { method: "DELETE" });
      await onChanged();
      notify(`${document.filename} deleted.`); setDeleteTarget(null);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Delete failed.", "error");
    } finally { setDeleting(false); }
  };

  const picker = <input ref={fileRef} className="visually-hidden" type="file" accept="application/pdf,image/jpeg,image/png" tabIndex={-1} aria-hidden="true" onChange={(event) => pick(event.target.files?.[0])} />;

  return <div className="page"><section className="page-intro with-add"><div><h1>Documents<span className="visually-hidden"> for {person.name}</span></h1><p>Key documents are pinned first. Files are visible only in your account. Only you can download or delete them.</p></div>{!!documents.length && <button type="button" className="secondary" onClick={() => fileRef.current?.click()}>+ Add</button>}</section>
    {picker}
    {documents.length >= 5 && <SearchField value={query} onChange={setQuery} label="Search documents" />}
    {showTypes && <div className="filter-chips" role="group" aria-label="Document type">{["", ...types].map((type) => <button type="button" key={type} aria-pressed={typeFilter === type} onClick={() => setSelectedType(type)}>{type ? documentKindLabel(type) : "All"}</button>)}</div>}
    {searching && <p className="search-count" role="status">{matchingDocuments.length} of {documents.length} documents</p>}
    {!searching && keyDocs.length ? <section className="key-docs" aria-label="Key documents"><h2>Key documents</h2><div className="key-doc-grid">
      {keyDocs.map(({ kind: slotKind, label, document }) => {
        const content = <><FileBadge mimeType={document.mimeType} filename={document.filename} /><div><h3>{label}</h3><p className="document-name">{document.filename}</p><p>{formatDateTime(document.uploadedAt)}</p>{slotKind === "I-94" && profile.i94ExpirationDate ? <p>Admit until {fmtDate(profile.i94ExpirationDate)} — from your saved dates</p> : null}</div><Icon name="chevron" /></>;
        return <div className="pinned-document" key={slotKind}>{document.mimeType.startsWith("image/") ? <button type="button" className="key-doc-card" onClick={() => setPreview(document)}>{content}</button> : <a className="key-doc-card" href={downloadUrl(document)} download>{content}</a>}<button type="button" className="icon-action" aria-label={`Delete ${document.filename}`} onClick={() => setDeleteTarget(document)}><Icon name="trash" /></button></div>;
      })}
    </div></section> : null}
    {filter ? <div className="doc-filter-chip"><span>Showing documents linked to {filterCase ? `receipt ${filterCase.receiptNumber}` : "that case"}</span><button type="button" className="secondary" onClick={showAllDocuments}>Show all documents</button></div> : null}
    {pending
      ? <form className="upload-panel pending" onSubmit={(event) => void upload(event)} aria-labelledby="pending-title">
          <FileBadge mimeType={pending.type} filename={pending.name} />
          <div className="pending-file"><h2 id="pending-title">What is this document?</h2><p><b>{pending.name}</b> · {formatBytes(pending.size)}</p><p>Pick a PDF, JPEG, or PNG (up to {MAX_UPLOAD_LABEL}), then say what it is. Dates are not read from files, so also enter them in Edit details.</p></div>
          <label><span>Document type</span><select ref={typeRef} value={kind} required onChange={(event) => setKind(event.target.value)}><option value="" disabled>Choose a type…</option>{DOCUMENT_KIND_OPTIONS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
          {cases.length ? <label><span>Link to a case (optional)</span><select value={linkCaseId} onChange={(event) => setLinkCaseId(event.target.value)}><option value="">No case</option>{cases.map((entry) => <option key={entry.id} value={entry.id}>{entry.receiptNumber}{entry.formType ? ` · ${entry.formType}` : ""}</option>)}</select></label> : null}
          <div className="pending-actions"><button type="button" className="secondary" disabled={uploading} onClick={cancel}>Cancel</button><button type="button" className="secondary" disabled={uploading} onClick={() => fileRef.current?.click()}>Pick another file</button><button className="primary" disabled={uploading || !kind}><Icon name="upload" /> {uploading ? "Saving…" : "Save document"}</button></div>
        </form>
      : null}

    {!!visibleDocuments.length && <div className="section-heading document-heading"><h2>{searching ? "Documents" : `Other documents (${visibleDocuments.length})`}</h2></div>}
    {visibleDocuments.length ? <div className="document-list">{visibleDocuments.map((document) => {
      const linkedCase = cases.find((entry) => entry.id === document.caseId);
      const content = <><FileBadge mimeType={document.mimeType} filename={document.filename} /><div><h3>{documentKindLabel(document.kind)}</h3><p className="document-name">{document.filename}</p><p>{formatDateTime(document.uploadedAt)}{linkedCase ? ` · ${linkedCase.receiptNumber}` : ""}</p></div></>;
      return <article className="document-row" key={document.id}>{document.mimeType.startsWith("image/") ? <button type="button" className="document-open" onClick={() => setPreview(document)}>{content}</button> : <a className="document-open" href={downloadUrl(document)} download>{content}</a>}<a className="icon-action" href={downloadUrl(document)} download aria-label={`Download ${document.filename}`}><Icon name="download" /></a><button type="button" className="icon-action" onClick={() => setDeleteTarget(document)} aria-label={`Delete ${document.filename}`}><Icon name="trash" /></button></article>;
    })}</div> : searching ? <EmptyState icon="file" title={query.trim() ? `No matches for “${query}”` : typeFilter ? "No documents match these filters" : "No documents linked to this case yet"} copy={`Search checks ${person.possessive} file names, document types and linked cases.`} action={<>{query.trim() && <button className="secondary" onClick={() => setQuery("")}>Clear search</button>}{(filter || typeFilter) && <button className="secondary" onClick={showAllDocuments}>Show all documents</button>}</>} /> : !documents.length && !pending ? <EmptyState icon="file" title="No documents yet" copy={`Keep I-94s, USCIS notices and ID copies here. PDF, JPEG or PNG, up to ${MAX_UPLOAD_LABEL}.`} action={<button className="primary" onClick={() => fileRef.current?.click()}>Choose a file</button>} /> : null}
    {deleteTarget && <ActionSheet title="Delete this document?" onClose={() => { if (!deleting) setDeleteTarget(null); }}><p>{deleteTarget.filename} will be removed from Immigrant OS.</p><button className="primary destructive" disabled={deleting} onClick={() => void remove(deleteTarget)}>{deleting ? "Deleting…" : "Delete"}</button></ActionSheet>}
    <section className="security-strip"><Icon name="shield" /><div><strong>Use the minimum data needed.</strong><p>Do not upload Social Security cards, payment cards, or unrelated financial records. You can download or permanently delete each file.</p></div></section>
    {preview ? <DocPreviewDialog document={preview} profileParam={profileParam} downloadHref={downloadUrl(preview)} onClose={() => setPreview(null)} /> : null}
  </div>;
}

function DocPreviewDialog({ document: doc, profileParam, downloadHref, onClose }: { document: SavedDocument; profileParam: string; downloadHref: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    if (node) {
      if (typeof node.showModal === "function") { if (!node.open) node.showModal(); }
      else node.setAttribute("open", "");
    }
    return () => {
      if (node) {
        if (typeof node.close === "function" && node.open) node.close();
        else node.removeAttribute("open");
      }
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={ref} className="doc-preview native-modal" aria-label={doc.filename} onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="doc-preview-box">
      <img src={`/api/documents?download=${encodeURIComponent(doc.id)}&inline=1${profileParam}`} alt={doc.filename} />
      <p>{doc.filename}</p>
      <div className="preview-actions"><a className="secondary" href={downloadHref} download>Download</a><button type="button" className="secondary" onClick={onClose}>Close</button></div>
    </div>
  </dialog>;
}

// File-format badge (PDF / JPG / PNG) so rows with the same document type are still distinguishable.
function FileBadge({ mimeType, filename }: { mimeType: string; filename: string }) {
  const ext = mimeType === "application/pdf" ? "PDF" : mimeType === "image/png" ? "PNG" : mimeType === "image/jpeg" ? "JPG" : (filename.split(".").pop() ?? "").slice(0, 4).toUpperCase() || "FILE";
  return <span className={`document-icon ${ext === "PDF" ? "pdf" : "image"}`} aria-hidden="true"><Icon name={ext === "PDF" ? "file" : "image"} size={18} /><small>{ext}</small></span>;
}

const RELATIONSHIPS: [string, string][] = [["spouse", "Spouse"], ["child", "Child"], ["parent", "Parent"], ["other", "Other"]];

function CasesView({ profiles, familyCases, onMemberAdded, onShowCase, profileId, person, cases, documents, navigation, onChanged, onOpenDocuments, notify }: {
  profiles: ImmigrationProfile[];
  familyCases: TrackedCase[];
  onMemberAdded: (member: ImmigrationProfile) => void;
  onShowCase: (profileId: string, caseId: string) => Promise<boolean>;
  profileId?: string; person: Person; cases: TrackedCase[]; documents: SavedDocument[]; navigation: NavigateOptions; onChanged: () => Promise<void>; onOpenDocuments: (caseId: string) => void; notify: Notify }) {
  const [ownerId, setOwnerId] = useState(profileId);
  const [memberName, setMemberName] = useState("");
  const [relationship, setRelationship] = useState("other");
  const ownerRef = useRef<HTMLSelectElement>(null);
  const receiptOwner = (receipt: string) => {
    const match = cases.find((entry) => entry.receiptNumber === receipt)
      ?? familyCases.find((entry) => entry.receiptNumber === receipt);
    if (!match) return undefined;
    return profiles.find((member) => match.profileId ? member.id === match.profileId : member.isPrimary)?.id;
  };
  const [receiptNumber, setReceiptNumber] = useState("");
  const [formType, setFormType] = useState("");
  const [nickname, setNickname] = useState("");
  const [category, setCategory] = useState("");
  const [filedDate, setFiledDate] = useState("");
  const [saving, setSaving] = useState(false);
  // With cases already saved, the add form starts collapsed behind one button
  // so the case list is the first thing on the page.
  const [formOpen, setFormOpen] = useState(false);
  const showForm = formOpen;
  const [query, setQuery] = useState("");
  const [saveError, setSaveError] = useState("");
  const [memberError, setMemberError] = useState("");
  const memberRef = useRef<HTMLInputElement>(null);
  const receiptRef = useRef<HTMLInputElement>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const visibleCases = cases.filter((item) => matchesCase(item, query, caseCategoryLabel(item.category)));
  const openForm = (item?: TrackedCase) => {
    setOwnerId(item ? item.profileId || receiptOwner(item.receiptNumber) || profileId : profileId);
    setMemberName(""); setRelationship("other");
    setReceiptNumber(item?.receiptNumber ?? ""); setFormType(item?.formType ?? ""); setNickname(item?.nickname ?? ""); setCategory(item?.category ?? ""); setFiledDate(item?.filedDate ?? "");
    setMemberError(""); setSaveError(""); setFormOpen(true);
    requestAnimationFrame(() => {
      const owner = ownerRef.current;
      owner?.scrollIntoView({ block: "center", behavior: scrollBehavior() });
      owner?.focus({ preventScroll: true });
    });
  };
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (navigation.addCase) openForm();
      if (navigation.focusCaseId) { setQuery(""); requestAnimationFrame(() => focusCase(navigation.focusCaseId!)); }
    });
    return () => cancelAnimationFrame(frame);
  }, [navigation]);

  const revealField = (target: HTMLElement | null) => {
    requestAnimationFrame(() => {
      target?.scrollIntoView({ block: "center", behavior: scrollBehavior() }); target?.focus({ preventScroll: true });
      target?.dispatchEvent(new Event("formfocusreveal", { bubbles: true }));
    });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setMemberError(""); setSaveError("");
    if (!/^[A-Z]{3}\d{10}$/.test(receiptNumber)) {
      setSaveError("Receipt numbers are 3 letters and 10 digits, like IOE1234567890.");
      requestAnimationFrame(() => {
        receiptRef.current?.scrollIntoView({ block: "center", behavior: scrollBehavior() }); receiptRef.current?.focus({ preventScroll: true });
        receiptRef.current?.dispatchEvent(new Event("formfocusreveal", { bubbles: true }));
      });
      return;
    }
    if (ownerId === "new" && !memberName.trim()) {
      setMemberError("Enter the family member’s name.");
      revealField(memberRef.current);
      return;
    }
    setSaving(true);
    let savedCase: TrackedCase;
    let added = false;
    const index = profiles.findIndex((member) => member.id === ownerId);
    let name = index >= 0 ? profileLabel(profiles[index], index) : memberName.trim();
    let targetId = ownerId;
    try {
      if (ownerId === "new") {
        const { profile } = await api<{ profile: ImmigrationProfile }>("/api/profile", {
          method: "POST",
          body: JSON.stringify({ ...EMPTY_PROFILE, isPrimary: false, displayName: name, relationship }),
        });
        if (!profile?.id) throw new Error("Couldn’t confirm the new family member. Check Manage family members before retrying.");
        added = true;
        targetId = profile.id;
        name = profile.displayName || name;
        onMemberAdded(profile);
        setOwnerId(targetId);
      }
      const result = await api<{ case: TrackedCase }>("/api/cases", { method: "POST", body: JSON.stringify({ receiptNumber, formType, nickname, category: category || undefined, filedDate: filedDate || undefined, profileId: targetId }) });
      savedCase = result.case;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to save case.";
      setSaveError(added ? `${name} was added, but the case was not saved. You can retry saving the case. ${message}` : message);
      if (ownerId === "new" && !added) return;
      if (detailsRef.current) detailsRef.current.open = true;
      const target = /filed|date/i.test(message) ? document.getElementById("case-filed") : /category/i.test(message) ? document.getElementById("case-category") : receiptRef.current;
      revealField(target);
      return;
    } finally { setSaving(false); }
    setReceiptNumber(""); setFormType(""); setNickname(""); setCategory(""); setFiledDate(""); setFormOpen(false); setQuery("");
    if (targetId && targetId !== profileId) {
      const switched = await onShowCase(targetId, savedCase.id);
      if (switched) notify(`Case saved for ${name}`);
      else notify(`Case saved for ${name}. Couldn’t switch views. Refresh and select ${name} to see it.`, "error");
    } else {
      await onChanged();
      notify("Case saved");
      requestAnimationFrame(() => focusCase(savedCase.id));
    }
  };

  return <div className="page"><section className="page-intro with-add"><div><h1>Cases<span className="visually-hidden"> for {person.name}</span></h1><p>Check each case on the official USCIS site, then record the status you saw.</p></div><button type="button" className="secondary" disabled={showForm} onClick={() => openForm()}>+ Add</button></section>
    {cases.length >= 4 && <SearchField value={query} onChange={setQuery} label="Search cases" />}
    {query.trim() && <p className="search-count" role="status">{visibleCases.length} of {cases.length} cases</p>}
    {showForm ? <form className="case-form" data-keyboard-actions onSubmit={submit} noValidate>
      <div><label htmlFor="case-owner">Whose case is this?</label>
        <select ref={ownerRef} id="case-owner" disabled={saving} value={ownerId} onChange={(event) => setOwnerId(event.target.value)}>
          {profiles.map((member, index) => <option key={member.id} value={member.id}>{profileLabel(member, index)} ({relationshipLabel(member)})</option>)}
          <option value="new">Someone new — add a family member</option>
        </select>
      </div>
      {ownerId === "new" && <>
        <div><label htmlFor="case-member">Name</label><input ref={memberRef} id="case-member" aria-invalid={!!memberError} aria-describedby={memberError ? "case-member-error" : undefined} required maxLength={100} value={memberName} onChange={(event) => { setMemberName(event.target.value); setMemberError(""); }} />
          {memberError && <p className="form-error" role="alert" id="case-member-error">{memberError}</p>}
        </div>
        <div><label htmlFor="case-relationship">Relationship to you</label>
          <select id="case-relationship" value={relationship} onChange={(event) => setRelationship(event.target.value)}>
            {RELATIONSHIPS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
      </>}
      <div><label htmlFor="case-receipt">Receipt number</label><input ref={receiptRef} id="case-receipt" aria-invalid={!!saveError} aria-describedby={saveError ? "case-receipt-error case-receipt-hint" : "case-receipt-hint"} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="next" value={receiptNumber} onChange={(event) => {
        const receipt = normalizeReceipt(event.target.value);
        setReceiptNumber(receipt);
        const existing = receiptOwner(receipt);
        if (existing) setOwnerId(existing);
        else if (receipt !== receiptNumber && receiptOwner(receiptNumber) === ownerId) setOwnerId(profileId);
      }} placeholder="IOE1234567890" maxLength={20} required /><small id="case-receipt-hint">Receipt numbers are 3 letters and 10 digits, like IOE1234567890.</small></div>
      {saveError && <p className="form-error" role="alert" id="case-receipt-error">{saveError}</p>}
      <details ref={detailsRef}><summary>More details (optional)</summary><div>
      <div><label htmlFor="case-form-type">Form <em>(optional)</em></label><input id="case-form-type" aria-describedby="case-form-hint" list="case-form-options" value={formType} onChange={(event) => setFormType(event.target.value)} placeholder="I-765" /><datalist id="case-form-options">{COMMON_FORMS.map((form) => <option key={form} value={form} />)}</datalist><small id="case-form-hint">Shown on the notice as “Form Type”, e.g. I-765</small></div>
      <div><label htmlFor="case-nickname">Nickname <em>(optional)</em></label><input id="case-nickname" aria-describedby="case-nickname-hint" value={nickname} onChange={(event) => setNickname(event.target.value)} placeholder="Work permit renewal" /><small id="case-nickname-hint">Only you see this. To change a saved case, enter its receipt number again with the new details; fields you leave blank keep their saved values.</small></div>
      <div><label htmlFor="case-category">Case type <em>(optional)</em></label><select id="case-category" aria-describedby="case-category-hint" value={category} onChange={(event) => setCategory(event.target.value)}><option value="">Auto / keep saved type</option>{CASE_CATEGORY_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><small id="case-category-hint">For a new receipt, Auto uses the form. For a saved receipt, it keeps the saved case type.</small></div>
      <div><label htmlFor="case-filed">Filed on <em>(optional)</em></label><input id="case-filed" aria-describedby="case-filed-hint" type="date" value={filedDate} onChange={(event) => setFiledDate(event.target.value)} /><small id="case-filed-hint">The “Received Date” on the notice, if shown.</small></div>
      </div></details>
      <button data-form-action className="primary" disabled={saving}><Icon name="plus" /> {saving ? "Saving…" : "Save case"}</button>
      <button data-form-action type="button" className="secondary" onClick={() => setFormOpen(false)}>Cancel</button>
    </form> : null}

    <div className="case-list">{visibleCases.map((item) => <CaseCard key={item.id} item={item} profileId={profileId} onEdit={() => openForm(item)} docCount={documents.filter((entry) => entry.caseId === item.id).length} onChanged={onChanged} onOpenDocuments={onOpenDocuments} notify={notify} />)}</div>

    {!cases.length && !showForm && <EmptyState icon="case" title="No cases yet" copy="Add the receipt number from a USCIS notice. You check status on the USCIS site and record it here." action={<button className="primary" onClick={() => openForm()}>Add a receipt number</button>} />}
    {!!cases.length && !visibleCases.length && <EmptyState icon="case" title={`No matches for “${query}”`} copy={`Search checks ${person.possessive} receipt numbers, nicknames, forms and statuses.`} action={<button className="secondary" onClick={() => setQuery("")}>Clear search</button>} />}

    <section className="info-strip"><Icon name="shield" /><p><strong>How status checking works.</strong> Use “Check on USCIS” to open the official case-status page. Paste your receipt number there to check your status. Read the status there and copy it, then use “Record status” to paste it here. Your paste is read on this device; only the headline, date and message you confirm are saved, marked “Pasted by you”. You can also type the status instead. Immigrant OS does not connect to USCIS or check cases for you. Your status history builds up in one place, and every case shows how long it has been since its last check. Immigrant OS never asks for your USCIS account password.</p></section>
  </div>;
}

async function copyCaseText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const previous = document.activeElement;
    const field = document.createElement("textarea");
    field.value = text;
    field.readOnly = true;
    field.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
    document.body.appendChild(field);
    try {
      field.focus({ preventScroll: true });
      field.select();
      field.setSelectionRange(0, text.length);
      if (!document.execCommand("copy")) throw new Error("Copy failed");
    } finally {
      field.remove();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    }
  }
}

function CopyCaseNumber({ number }: { number: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function copy() {
    try {
      await copyCaseText(number);
      setState("copied");
    } catch {
      setState("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 1800);
  }
  const label = state === "copied" ? "Copied" : "Copy case number";
  const text = state === "copied" ? "Copied" : "Copy";
  return <button type="button" className="case-copy" aria-label={label} title={label} onClick={copy}>
    <Icon name={state === "copied" ? "check" : state === "failed" ? "alert" : "copy"} size={16} />
    {text}
  </button>;
}

async function copyCaseDetails(item: TrackedCase, notify: Notify) {
  try { await copyCaseText(caseFactsText(item)); notify(NUDGE_COPY["F.toastOk"]); }
  catch { notify(NUDGE_COPY["F.toastFail"]); }
}

function CaseCard({ item, profileId, onEdit, docCount, onChanged, onOpenDocuments, notify }: { item: TrackedCase; profileId?: string; onEdit: () => void; docCount: number; onChanged: () => Promise<void>; onOpenDocuments: (caseId: string) => void; notify: Notify }) {
  const [editingStatus, setEditingStatus] = useState(false);
  const [statusMode, setStatusMode] = useState<"paste" | "type">("paste");
  const [statusDraft, setStatusDraft] = useState("");
  const [savingStatus, setSavingStatus] = useState(false);
  const [statusError, setStatusError] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [showNudge, setShowNudge] = useState(false);
  const [history, setHistory] = useState<HistoryState<CaseEvent>>({ state: "idle", events: [] });
  const [sheet, setSheet] = useState<"actions" | "remove" | null>(null);
  const [removing, setRemoving] = useState(false);
  const [returnPrompt, setReturnPrompt] = useState(false);
  const profileParam = profileId ? `&profileId=${encodeURIComponent(profileId)}` : "";
  const statusUrl = "https://egov.uscis.gov/";
  const loadHistory = async () => {
    setHistory({ state: "loading", events: [] });
    setHistory(await requestHistory(() => api<{ events: CaseEvent[] }>(`/api/cases?history=${encodeURIComponent(item.id)}${profileParam}`)));
  };
  const remove = async () => {
    setRemoving(true);
    try {
      await api(`/api/cases?id=${encodeURIComponent(item.id)}${profileParam}`, { method: "DELETE" });
      await onChanged(); notify(`Receipt ${item.receiptNumber} removed.`); setSheet(null);
    } catch (error) { notify(error instanceof Error ? error.message : "Unable to remove case.", "error"); }
    finally { setRemoving(false); }
  };
  const record = (mode: "paste" | "type" = "paste") => { setStatusDraft(item.statusText === "Not checked" ? "" : item.statusText); setStatusError(""); setStatusMode(mode); setEditingStatus(true); };
  const saveStatus = async (event: FormEvent) => {
    event.preventDefault();
    if (!statusDraft.trim()) return;
    await sendStatus({ statusText: statusDraft.trim() });
  };
  // Pasted statuses send only the confirmed fields; the server records them as "user-pasted".
  const savePasted = (pasted: ConfirmedStatus) => { if (!savingStatus) void sendStatus({ pasted }); };
  const sendStatus = async (status: { statusText: string } | { pasted: ConfirmedStatus }) => {
    setSavingStatus(true); setStatusError("");
    try {
      await api("/api/cases", { method: "PATCH", body: JSON.stringify({ id: item.id, ...status, profileId }) });
      setEditingStatus(false); setStatusDraft(""); setReturnPrompt(false);
      setHistory({ state: "idle", events: [] });
      await onChanged();
      if (showHistory) void loadHistory();
      notify("Status saved");
    } catch (error) { setStatusError(error instanceof Error ? error.message : "Unable to record status."); }
    finally { setSavingStatus(false); }
  };
  const metaParts = [item.category ? caseCategoryLabel(item.category) : "", item.filedDate ? `Filed ${fmtDate(item.filedDate)}` : ""].filter(Boolean);
  return <article id={`case-${item.id}`} tabIndex={-1} className="case-card case-detail">
    <div className="case-top">
      <div className="case-form-badge">{item.formType || <Icon name="case" />}</div>
      <div className="case-head">
        <h2>{item.nickname || (item.formType ? `Form ${item.formType}` : "USCIS filing")}</h2>
        <div className="case-receipt-group">
          <span className="case-receipt-label">Receipt Number</span>
          <div className="case-receipt-row">
            <span className="case-receipt-number">{item.receiptNumber}</span>
            <CopyCaseNumber number={item.receiptNumber} />
          </div>
        </div>
        {metaParts.length > 0 && <p className="case-meta">{metaParts.join(" · ")}</p>}
      </div>
      <button type="button" className="icon-action" aria-label={`More actions for ${item.receiptNumber}`} onClick={() => setSheet("actions")}>⋯</button>
    </div>
    <div className="case-status-box">
      {(!item.lastCheckedAt || isStale(item)) && <span className="tag soon">{item.lastCheckedAt ? statusAge(item) : "Not checked yet"}</span>}
      <p className="case-status-text">{item.lastCheckedAt ? item.statusText : "No status recorded yet."}</p>
      {item.lastCheckedAt && <p className="case-status-label">{statusSourceLabel(item.statusSource, "card")} · {statusAge(item)}</p>}
      {editingStatus && statusMode === "paste" && <CaseStatusPaste receiptNumber={item.receiptNumber} saving={savingStatus} error={statusError} onSave={savePasted} onCancel={() => setEditingStatus(false)} onTypeInstead={() => { setStatusError(""); setStatusMode("type"); }} />}
      {editingStatus && statusMode === "type" && <form className="status-form" data-keyboard-actions onSubmit={(event) => void saveStatus(event)}>
        <label><span>Status you saw on USCIS</span><input autoFocus enterKeyHint="done" autoCapitalize="words" value={statusDraft} onChange={(event) => setStatusDraft(event.target.value)} placeholder="e.g. Case Was Received" maxLength={300} required /><small>Copy the bold headline from the USCIS page.</small></label>
        {statusError && <p className="form-error" role="alert">{statusError}</p>}
        <div data-form-action className="pending-actions"><button className="primary" disabled={savingStatus || !statusDraft.trim()}>{savingStatus ? "Saving…" : "Save status"}</button><button type="button" className="text-button" disabled={savingStatus} onClick={() => setEditingStatus(false)}>Cancel</button></div>
        <button type="button" className="text-button" disabled={savingStatus} onClick={() => { setStatusError(""); setStatusMode("paste"); }}>{PASTE_COPY.pasteInstead}</button>
      </form>}
    </div>
    <p className="case-status-label">Copy your case number above and paste it on the USCIS page.</p>
    <div className="case-actions"><a className="primary" href={statusUrl} target="_blank" rel="noreferrer" onClick={() => setReturnPrompt(true)}>Check on USCIS <Icon name="external" /></a><button type="button" className="secondary" onClick={() => record()}>Record status</button></div>
    <div className="case-tertiary"><button type="button" className="text-button" onClick={() => copyCaseDetails(item, notify)}>{NUDGE_COPY["F.button"]}</button><button type="button" className="text-button" aria-expanded={showHistory} onClick={() => { setShowHistory(!showHistory); if (!showHistory && (history.state === "idle" || history.state === "error")) void loadHistory(); }}>History</button><button type="button" className="text-button" onClick={() => onOpenDocuments(item.id)}>Documents ({docCount})</button><button type="button" className="text-button" aria-expanded={showNudge} aria-controls={`case-nudge-${item.id}`} onClick={() => setShowNudge(!showNudge)}>{NUDGE_COPY["T.button"]}</button></div>
    {returnPrompt && !editingStatus && <div className="case-return"><p>{PASTE_COPY.returnPrompt}</p><div><button type="button" className="primary" onClick={() => record("paste")}>{PASTE_COPY.returnButton}</button><button type="button" className="text-button" onClick={() => setReturnPrompt(false)}>Not now</button></div></div>}
    {showHistory && <div className="case-history" aria-live="polite">
      {history.state === "loading" || history.state === "idle" ? <p>Loading history…</p> : history.state === "error" ? <><p>{"Couldn't load history."}</p><button type="button" className="secondary" onClick={() => void loadHistory()}>Try again</button></> : history.events.length ? <ol className="event-list">{history.events.map((entry) => <li key={entry.id}><span className="event-date">{formatDateTime(entry.createdAt)}</span><CaseEventText text={entry.statusText} source={entry.source} formatDate={fmtDate} /><span className="event-source">{statusSourceLabel(entry.source, "history")}</span></li>)}</ol> : <p>No status history yet. Statuses you record will appear here.</p>}
    </div>}
    {showNudge && <CaseNudgePanel item={item} notify={notify} onEdit={onEdit} statusUrl={statusUrl} />}
    {sheet && <ActionSheet title={sheet === "remove" ? "Remove this case?" : item.receiptNumber} onClose={() => { if (!removing) setSheet(null); }}>
      {sheet === "actions" ? <><button className="secondary" onClick={() => { setSheet(null); requestAnimationFrame(onEdit); }}>Edit case details</button><button className="secondary danger-text" onClick={() => setSheet("remove")}>Remove case</button></> : <><p>This removes {item.receiptNumber} and its saved history from Immigrant OS. It does not change anything with USCIS. Files you uploaded stay in Documents, but they are no longer linked to this case.</p><button className="primary destructive" disabled={removing} onClick={() => void remove()}>{removing ? "Removing…" : "Remove"}</button></>}
    </ActionSheet>}
  </article>;
}

function CaseNudgePanel({ item, notify, onEdit, statusUrl }: { item: TrackedCase; notify: Notify; onEdit: () => void; statusUrl: string }) {
  const state = waitState(item.filedDate);
  const waitKey = state.kind === "days" ? (state.days === 1 ? "W.day1" : "W.days") : state.kind === "today" ? "W.today" : state.kind === "future-date" ? "W.future" : "W.missing";
  const waitLine = NUDGE_COPY[waitKey].replace("{days}", state.kind === "days" ? String(state.days) : "").replace("{filedDateFormatted}", state.kind === "missing-date" ? "" : fmtDate(item.filedDate!));
  const link = (label: keyof typeof NUDGE_COPY, href: string) => <a href={href} target="_blank" rel="noreferrer">{NUDGE_COPY[label]} <Icon name="external" /></a>;
  const body = (key: keyof typeof NUDGE_COPY) => <p>{NUDGE_COPY[key].split(/(\*\*.*?\*\*)/g).map((part, index) => part.startsWith("**") ? <strong key={index}>{part.slice(2, -2)}</strong> : part)}</p>;
  // Reuse the existing legal-help destination; assistant-mock's constant is private.
  const LEGAL_HELP_URL = "https://www.uscis.gov/scams-fraud-and-misconduct/avoid-scams/legal-services";
  return <section id={`case-nudge-${item.id}`} className="case-nudge" aria-labelledby={`case-nudge-title-${item.id}`}>
    <h3 id={`case-nudge-title-${item.id}`}>{NUDGE_COPY["N.title"]}</h3>
    <p>{waitLine}</p>
    {(state.kind === "missing-date" || state.kind === "future-date") && <button type="button" className="text-button" onClick={onEdit}>{NUDGE_COPY["A.editDetails"]}</button>}
    {missingFields(item).form && body("W.missingForm")}
    {body("N.cannotTell")}
    <ol start={0}>
      <li><h4>{NUDGE_COPY["S0.title"]}</h4>{body("S0.body")}<div className="case-nudge-links">{link("S0.link", statusUrl)}</div></li>
      <li><h4>{NUDGE_COPY["S1.title"]}</h4>{body("S1.body")}<div className="case-nudge-links">{link("S1.link1", NUDGE_LINKS.processingTimes)}{link("S1.link2", NUDGE_LINKS.inquiryTipSheet)}</div></li>
      <li><h4>{NUDGE_COPY["S2.title"]}</h4>{body("S2.body")}<div className="case-nudge-links">{link("S2.link", NUDGE_LINKS.contactCenter)}</div></li>
      <li><h4>{NUDGE_COPY["S3.title"]}</h4>{body("S3.body1")}{body("S3.body2")}<div className="case-nudge-links">{link("S3.link1", NUDGE_LINKS.expedite)}{link("S3.link2", NUDGE_LINKS.premium)}</div></li>
      <li><h4>{NUDGE_COPY["S4.title"]}</h4>{body("S4.body")}<div className="case-nudge-links">{link("S4.link1", NUDGE_LINKS.findRepresentative)}{link("S4.link2", NUDGE_LINKS.findSenators)}</div></li>
      <li><h4>{NUDGE_COPY["S5.title"]}</h4>{body("S5.body")}<div className="case-nudge-links">{link("S5.link1", NUDGE_LINKS.ombudsmanCaseAssistance)}{link("S5.link2", NUDGE_LINKS.ombudsmanForm7001)}</div></li>
    </ol>
    <CaseRecheckReminder />
    {body("S.special")}
    <details><summary>{NUDGE_COPY["O.summary"]}</summary>
      <h4>{NUDGE_COPY["O.wh.title"]}</h4>{body("O.wh.body")}<div className="case-nudge-links">{link("O.wh.link1", NUDGE_LINKS.whiteHouseHelp)}{link("O.wh.link2", NUDGE_LINKS.whiteHouseTerms)}</div>
      <h4>{NUDGE_COPY["O.foia.title"]}</h4>{body("O.foia.body")}<div className="case-nudge-links">{link("O.foia.link", NUDGE_LINKS.foia)}</div>
      <h4>{NUDGE_COPY["O.court.title"]}</h4>{body("O.court.body")}<div className="case-nudge-links">{link("O.court.link", LEGAL_HELP_URL)}</div>
    </details>
    {body("F.hint")}
    <button type="button" className="secondary" onClick={() => copyCaseDetails(item, notify)}>{NUDGE_COPY["F.button"]}</button>
    <p className="case-nudge-footer">{NUDGE_COPY["N.footer"]}</p>
  </section>;
}

function AssistantView({ profileId, person, plan, messages, setMessages, onConnect }: { profileId?: string; person: Person; plan: PlanResult | null; messages: ChatMessage[]; setMessages: (update: (current: ChatMessage[]) => ChatMessage[]) => void; onConnect: () => void }) {
  const [question, setQuestion] = useState("");
  const asking = messages.some((message) => message.pending);
  const [pendingVisible, setPendingVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const logEnd = useRef<HTMLDivElement>(null);
  const previousMessages = useRef(messages);
  useEffect(() => {
    if (!asking) return;
    const timer = window.setTimeout(() => setPendingVisible(true), 300);
    return () => window.clearTimeout(timer);
  }, [asking]);
  useEffect(() => {
    if (messages !== previousMessages.current) logEnd.current?.scrollIntoView({ block: "end", behavior: scrollBehavior() });
    previousMessages.current = messages;
  }, [messages]);
  useEffect(() => {
    const node = field.current;
    if (node) { node.style.height = "auto"; node.style.height = `${Math.min(node.scrollHeight, 112)}px`; }
  }, [question]);
  useEffect(() => {
    if (!focused || !window.matchMedia("(max-width: 860px)").matches) return;
    const viewport = window.visualViewport;
    const update = () => document.documentElement.style.setProperty("--kb", `${Math.max(0, window.innerHeight - (viewport?.height ?? window.innerHeight) - (viewport?.offsetTop ?? 0))}px`);
    update(); viewport?.addEventListener("resize", update); viewport?.addEventListener("scroll", update);
    return () => { viewport?.removeEventListener("resize", update); viewport?.removeEventListener("scroll", update); document.documentElement.style.removeProperty("--kb"); };
  }, [focused]);
  const suggestions = initialSuggestions(plan?.items ?? []);
  const chips = remainingSuggestions(suggestions, messages);

  const ask = async (value?: string, retryIndex?: number) => {
    const text = (value ?? question).trim();
    if (!text || asking) return;
    setPendingVisible(false);
    const keepFocus = document.activeElement === field.current;
    const pending: ChatMessage = { role: "assistant", text: "Looking at saved details…", pending: true };
    setMessages((current) => retryIndex === undefined ? [...current, { role: "user", text }, pending] : current.map((message, index) => index === retryIndex ? pending : message));
    setQuestion("");
    if (keepFocus) field.current?.focus({ preventScroll: true });
    try {
      const historyCount = messages.filter((message) => message.role === "assistant" && !message.errorQuestion && !message.pending).length;
      const response = await api<{ answer: string; sources: Source[]; limitations?: string; suggestions?: string[]; mode?: "llm" | "fallback" }>("/api/assistant", { method: "POST", body: JSON.stringify({ question: text, profileId, historyCount }) });
      setMessages((current) => current.map((message) => message.pending ? { role: "assistant", text: response.answer, sources: response.sources, limitations: response.limitations, suggestions: response.suggestions, mode: response.mode } : message));
    } catch {
      setMessages((current) => current.map((message) => message.pending ? { role: "assistant", text: "Couldn't get an answer. Check your connection and try again.", errorQuestion: text } : message));
    }
  };
  const mode = [...messages].reverse().find((message) => message.role === "assistant" && !message.errorQuestion && !message.pending)?.mode;
  return <div className="page assistant-page">
    <section className="assistant-intro"><div className="assistant-title"><h1>Assistant<span className="visually-hidden"> for {person.name}</span></h1><span className="tag">Beta</span><button type="button" className="text-button" onClick={onConnect}>Connect your own AI</button></div>
      <p>{mode === "llm" ? "AI answers from saved records — not legal advice or an eligibility assessment." : "A simple guide to saved records — not an AI chat or a legal eligibility assessment."}</p>
    </section>
    <p className="composer-context" data-testid="assistant-profile-context">Asking about <b>{person.isSelf && !person.named ? "your profile" : person.name}</b>{plan?.stageLabel ? <> · {plan.stageLabel}</> : null}<span className="visually-hidden">. Answers use only this profile; switch family members to ask about someone else.</span></p>
    <section className="chat-card"><div className="chat-log" aria-live="polite">
      {!messages.length ? <div className="suggestion-grid">{suggestions.map((suggestion) => <button type="button" onClick={() => void ask(suggestion)} key={suggestion}>{suggestion}<Icon name="arrow" /></button>)}</div> : messages.map((message, index) => message.pending && !pendingVisible ? null : <div className={`message ${message.role}${message.errorQuestion ? " error" : ""}`} key={index}><div><p>{message.text}</p>{message.sources?.map((source) => <a key={source.url} href={source.url} target="_blank" rel="noreferrer">{source.label} <Icon name="external" /></a>)}{message.limitations && <small>{message.limitations}</small>}{message.errorQuestion && <button type="button" className="secondary" disabled={asking} onClick={() => void ask(message.errorQuestion, index)}>Try again</button>}</div></div>)}
      <div className="chat-end" ref={logEnd} />
    </div><form className="composer" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
      {!question.trim() && !focused && !asking && chips.length > 0 && <div className="composer-chips" role="group" aria-label="Suggested questions">{chips.map((suggestion) => <button type="button" key={suggestion} onClick={() => void ask(suggestion)}><span>{suggestion}</span></button>)}</div>}
      <div className="composer-input"><textarea ref={field} rows={1} value={question} onChange={(event) => setQuestion(event.target.value)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void ask(); } }} placeholder="Ask a question" aria-label="Ask a question" enterKeyHint="send" autoComplete="off" /><button type="submit" disabled={asking || !question.trim()} aria-label="Send question">{asking ? <span className="spinner" aria-hidden="true" /> : <Icon name="send" />}</button></div></form></section>
  </div>;
}

function Onboarding({ mode = "initial", onCancel, onSettings, onSaved }: { mode?: "initial" | "add"; onCancel?: () => void; onSettings?: () => void; onSaved: (createdProfileId?: string) => void }) {
  const [draft, setDraft] = useState<ImmigrationProfile>({ ...EMPTY_PROFILE, isPrimary: mode === "initial", relationship: mode === "add" ? "other" : null });
  // No stage is preselected: the user picks one before the date fields and submit appear.
  const [stageChosen, setStageChosen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!stageChosen) { setError("Choose a stage in step 1 first."); return; }
    setSaving(true); setError("");
    try {
      const response = await api<{ profile?: ImmigrationProfile }>("/api/profile", {
        method: mode === "add" ? "POST" : "PUT",
        body: JSON.stringify(draft),
      });
      onSaved(response.profile?.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save profile.");
      setSaving(false);
    }
  };

  return <main className="onboarding-shell"><header><Brand /><span>Open beta · General information only</span>{onSettings && <button type="button" className="secondary" onClick={onSettings}>Settings</button>}{onCancel && <button type="button" className="secondary" onClick={onCancel}>Cancel</button>}</header><div className="onboarding-grid"><section className="onboarding-copy"><p className="eyebrow">Your dates, in one place</p><h1>{mode === "add" ? "Add a family member." : "Know what matters next."}</h1><p>Start with the dates you know. Save a personal checklist, track your receipts, and export dates to your calendar. Document upload is optional; you can add more details later.</p><div className="trust-list"><div><Icon name="plan" /><span><strong>Your saved dates</strong><small>Review the inputs and official guidance.</small></span></div><div><Icon name="shield" /><span><strong>A simple checklist</strong><small>Mark tasks done and pick up where you left off.</small></span></div><div><Icon name="spark" /><span><strong>Start small</strong><small>Choose your current stage; add details later.</small></span></div></div></section><form className="onboarding-card" onSubmit={save}><div className="step-label"><span>1</span><div><small>Step 1</small><strong>{mode === "add" ? "Where is this family member now?" : "Where are you now?"}</strong></div></div><div className="stage-grid">{STAGE_OPTIONS.map((stage) => { const selected = stageChosen && draft.lifecycleStage === stage.id; return <button type="button" className={selected ? "selected" : ""} aria-pressed={selected} onClick={() => { setStageChosen(true); setError(""); if (stage.id !== draft.lifecycleStage) setDraft({ ...draft, lifecycleStage: stage.id, statusSubtype: stageDefaults(stage.id, draft.displayName).statusSubtype, admissionBasis: stageDefaults(stage.id, draft.displayName).admissionBasis }); }} key={stage.id}><span><b>{stage.label}</b><small>{stage.short}</small></span></button>; })}</div><div className="step-label second"><span>2</span><div><small>Step 2</small><strong>Add the dates you know</strong><em className="step-hint">{stageChosen ? starterDateHint(draft) : "Choose a stage above to see which dates apply."}</em></div></div>{stageChosen && <ProfileFields draft={draft} setDraft={setDraft} nameLabel={mode === "add" ? "Their name" : "Your name"} namePlaceholder={mode === "add" ? "e.g. Mia, or “my spouse”" : "Name or nickname (optional)"} compact />}{error && <p className="form-error" role="alert">{error}</p>}<button className="primary wide" disabled={saving || !stageChosen}>{saving ? "Building your plan…" : !stageChosen ? "Choose a stage to continue" : mode === "add" ? "Add family member" : "Create my action plan"} <Icon name="arrow" /></button><p className="form-disclaimer">Your entries are saved to your signed-in account. Start without uploading documents. This checklist is not legal advice or an eligibility decision.</p></form></div></main>;
}

function ProfileDialog({ profile, canDelete, onDelete, onClose, onSaved }: { profile: ImmigrationProfile; canDelete?: boolean; onDelete?: () => Promise<void>; onClose: () => void; onSaved: () => Promise<void> }) {
  const [draft, setDraft] = useState<ImmigrationProfile>({ ...profile, relationship: profile.relationship ?? "other" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialogRef.current;
    const previous = document.activeElement as HTMLElement | null;
    if (node) {
      if (typeof node.showModal === "function") { if (!node.open) node.showModal(); }
      else node.setAttribute("open", "");
    }
    return () => {
      if (node) {
        if (typeof node.close === "function" && node.open) node.close();
        else node.removeAttribute("open");
      }
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  const save = async (event: FormEvent) => {
    event.preventDefault(); setSaving(true); setError("");
    try { await api("/api/profile", { method: "PUT", body: JSON.stringify({ ...draft, profileId: profile.id }) }); await onSaved(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to save profile."); setSaving(false); }
  };
  return <dialog ref={dialogRef} className="dialog-backdrop native-modal" aria-labelledby="profile-title" onCancel={(event) => { event.preventDefault(); onClose(); }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><form className="profile-dialog" onSubmit={save}><div className="dialog-head"><div><p className="eyebrow">Edit details</p><h2 id="profile-title">{profile.displayName.trim() ? `${profile.displayName.trim()}’s details` : profile.isPrimary ? "Your details" : "Profile details"}</h2><p className="dialog-sub">Change the stage or dates. The action plan updates when you save.</p></div><button type="button" className="icon-action" onClick={onClose} aria-label="Close"><Icon name="close" /></button></div><StageTabs draft={draft} setDraft={setDraft} />{draft.lifecycleStage !== profile.lifecycleStage && <p className="stage-change-note" role="status"><Icon name="info" size={16} /><span>Changing the stage resets the status choice. Dates saved for the old stage are kept but not shown here, and only dates used by the new stage appear in the plan.</span></p>}<ProfileFields draft={draft} setDraft={setDraft} nameLabel={profile.isPrimary ? "Your name" : "Name"} />{error && <p className="form-error" role="alert">{error}</p>}<div className="dialog-actions">{canDelete && onDelete && <button type="button" className="secondary danger-text" onClick={() => void onDelete()} disabled={saving}>Delete profile</button>}<button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={saving}>{saving ? "Saving…" : "Save and update plan"}</button></div></form></dialog>;
}

// Where-to-find hints describe where a date is printed. They are not advice about what the date means.
const HINTS = {
  name: "Only used to label this profile.",
  f1Stage: "Student (F-1) while in classes; OPT (F-1) or STEM OPT (F-1) once working on a work permit (EAD).",
  admission: "Look up your I-94 at i94.cbp.dhs.gov. “D/S” in the Admit Until field means duration of status.",
  programEnd: "“Program End Date” on page 1 of your Form I-20.",
  i94: "“Admit Until Date” on your most recent I-94 record (i94.cbp.dhs.gov).",
  ead: "“Card Expires” on the front of your work permit (EAD).",
  visa: "“Expiration Date” on the visa in your passport. Used for travel to a port of entry, not your authorized stay; adds an informational note only (no calendar due date).",
  h1bStatus: "H-1B if you hold the job; H-4 if you are the spouse or child of an H-1B worker.",
  gcStep: "The most recent step filed in your Green Card case.",
  priority: "“Priority Date” on your I-140 receipt or approval notice (Form I-797).",
  residentSince: "“Resident Since” on the front of your Green Card.",
  gcExpires: "“Card Expires” on the front of your Green Card.",
  passport: "“Date of expiration” on your passport’s photo page.",
};

function ProfileFields({ draft, setDraft, nameLabel, namePlaceholder = "Name or nickname (optional)", compact = false }: { draft: ImmigrationProfile; setDraft: (profile: ImmigrationProfile) => void; nameLabel: string; namePlaceholder?: string; compact?: boolean }) {
  const field = (key: keyof ImmigrationProfile, value: string | null) => setDraft({ ...draft, [key]: value });
  const statusSelect = (label: string, hint: string) => <SelectField label={label} hint={hint} value={draft.statusSubtype} onChange={(value) => field("statusSubtype", value)} options={(STAGE_STATUS_OPTIONS[draft.lifecycleStage] ?? []).map((code): [string, string] => [code, statusSubtypeLabel(code)])} />;
  return <div className={`profile-fields ${compact ? "compact" : ""}`}>
    <TextField className="span-2" label={nameLabel} hint={HINTS.name} value={draft.displayName} placeholder={namePlaceholder} autoComplete={draft.isPrimary ? "name" : undefined} onChange={(value) => field("displayName", value)} />
    {!draft.isPrimary && <SelectField label="Relationship" hint="Relationship to you" value={draft.relationship ?? "other"} onChange={(value) => field("relationship", value)} options={RELATIONSHIPS} />}
    {draft.lifecycleStage === "F1" && <>{statusSelect("Current F-1 stage", HINTS.f1Stage)}<SelectField label="What your I-94 shows" hint={HINTS.admission} value={draft.admissionBasis} onChange={(value) => field("admissionBasis", value)} options={[["DS_TRANSITION", "“D/S” (no end date)"], ["FIXED_DATE", "A specific end date"]]} /><DateField label="I-20 program end date" hint={HINTS.programEnd} value={draft.programEndDate} onChange={(value) => field("programEndDate", value)} />{draft.admissionBasis === "FIXED_DATE" && <DateField label="I-94 admit-until date" hint={HINTS.i94} value={draft.i94ExpirationDate} onChange={(value) => field("i94ExpirationDate", value)} />}{draft.statusSubtype !== "STUDENT" && <DateField label="Work permit (EAD) expires" hint={HINTS.ead} value={draft.eadEndDate} onChange={(value) => field("eadEndDate", value)} />}</>}
    {draft.lifecycleStage === "H1B" && <>{statusSelect("Status", HINTS.h1bStatus)}<DateField label="I-94 admit-until date" hint={HINTS.i94} value={draft.i94ExpirationDate} onChange={(value) => field("i94ExpirationDate", value)} /><DateField label="Visa expires" hint={HINTS.visa} value={draft.visaExpirationDate} onChange={(value) => field("visaExpirationDate", value)} /></>}
    {draft.lifecycleStage === "VISITOR" && <><SelectField label="Admission class on your current I-94" hint="Confirm the class on your I-94 and any later USCIS notice, not your visa. WT/WB cannot use I-539; unconfirmed classes do not unlock the helper." value={visitorAdmissionClass(draft.statusSubtype)} onChange={(value) => field("statusSubtype", value === "unconfirmed" ? "" : value)} options={VISITOR_ADMISSION_OPTIONS} /><DateField label="I-94 admit-until date" hint={HINTS.i94} value={draft.i94ExpirationDate} onChange={(value) => field("i94ExpirationDate", value)} /><DateField label="Visa expires" hint={HINTS.visa} value={draft.visaExpirationDate} onChange={(value) => field("visaExpirationDate", value)} /></>}
    {draft.lifecycleStage === "GREEN_CARD" && <>{statusSelect("Current step", HINTS.gcStep)}<DateField label="Priority date" hint={HINTS.priority} value={draft.priorityDate} onChange={(value) => field("priorityDate", value)} /><p className="review-note span-2"><Icon name="info" size={18} /><span>Already have a {STAGE_LABELS.LPR}? Change the stage to <strong>{STAGE_LABELS.LPR}</strong> and enter the card dates there: <strong>{GREEN_CARD_SINCE_LABEL}</strong> and <strong>{GREEN_CARD_EXPIRES_LABEL}</strong>. This stage is for people still applying, so it asks only for your current step and priority date.</span></p></>}
    {(draft.lifecycleStage === "LPR" || draft.lifecycleStage === "CITIZENSHIP") && <><DateField label={GREEN_CARD_SINCE_LABEL} hint={HINTS.residentSince} value={draft.greenCardSince} onChange={(value) => field("greenCardSince", value)} />{draft.lifecycleStage === "LPR" && <DateField label={GREEN_CARD_EXPIRES_LABEL} hint={HINTS.gcExpires} value={draft.greenCardExpirationDate} onChange={(value) => field("greenCardExpirationDate", value)} />}{draft.lifecycleStage === "LPR" && <SelectField label="Card validity" hint="Confirm your card category from your records. Dates alone do not establish card type; this app does not select a filing form." value={draft.statusSubtype} onChange={(value) => field("statusSubtype", value)} options={LPR_CARD_VALIDITY_OPTIONS} />}<label className="field"><span>Naturalization rule to review</span><select aria-describedby="naturalization-basis-hint" value={draft.naturalizationBasis} onChange={(event) => field("naturalizationBasis", event.target.value)}><option value="five_year">General 5-year rule</option><option value="three_year">3-year rule for spouses of U.S. citizens</option></select><small id="naturalization-basis-hint">Conditions apply; this selection does not determine eligibility. Review <a href="https://www.uscis.gov/n-400" target="_blank" rel="noreferrer">USCIS Form N-400 requirements</a>.</small></label></>}
    {draft.lifecycleStage !== "F1" && draft.lifecycleStage !== "VISITOR" && <DateField label="Work permit (EAD) expires, if you have one" hint={HINTS.ead} value={draft.eadEndDate} onChange={(value) => field("eadEndDate", value)} />}
    <DateField label="Passport expires" hint={HINTS.passport} value={draft.passportExpirationDate} onChange={(value) => field("passportExpirationDate", value)} />
  </div>;
}

function TextField({ label, hint, value, placeholder, onChange, className, autoComplete }: { label: string; hint: string; value: string; placeholder?: string; onChange: (value: string) => void; className?: string; autoComplete?: string }) {
  const id = useId();
  return <label className={`field ${className ?? ""}`}><span>{label}</span><input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} autoComplete={autoComplete} aria-describedby={`${id}-hint`} /><small id={`${id}-hint`}>{hint}</small></label>;
}

function SelectField({ label, hint, value, options, onChange }: { label: string; hint: string; value: string; options: [string, string][]; onChange: (value: string) => void }) {
  const id = useId();
  return <label className="field"><span>{label}</span><select value={value} onChange={(event) => onChange(event.target.value)} aria-describedby={`${id}-hint`}>{options.map(([code, text]) => <option key={code} value={code}>{text}</option>)}</select><small id={`${id}-hint`}>{hint}</small></label>;
}

function DateField({ label, hint, value, onChange, required = false }: { label: string; hint: string; value: string | null; onChange: (value: string | null) => void; required?: boolean }) {
  const id = useId();
  return <label className="field"><span>{label}</span><input type="date" value={value ?? ""} onInput={(event) => onChange(event.currentTarget.value || null)} required={required} aria-describedby={`${id}-hint`} /><small id={`${id}-hint`}>{hint}</small></label>;
}

function EmptyState({ icon, title, copy, action }: { icon: string; title: string; copy: string; action?: React.ReactNode }) { return <div className="empty-state"><span><Icon name={icon} /></span><h2>{title}</h2><p>{copy}</p>{action}</div>; }
function LoadingScreen() { return <main className="center-screen"><Brand /><span className="large-spinner" aria-hidden="true" /><p role="status">Loading your immigration workspace…</p></main>; }
// When the session has ended, "Sign in" is the main action; for other failures it is "Try again".
function ErrorScreen({ message, signIn, onRetry }: { message: string; signIn: boolean; onRetry: () => void }) {
  return <main className="center-screen error-screen"><span className="error-mark"><Icon name="alert" /></span><h1>{signIn ? "Please sign in again" : "Workspace unavailable"}</h1><p>{message}</p>
    {signIn ? <><a className="primary" href="/auth/login">Sign in</a><button type="button" className="secondary" onClick={onRetry}>Try again</button></> : <><button type="button" className="primary" onClick={onRetry}>Try again</button><a href="/auth/login">Sign in</a></>}</main>;
}
function Brand({ mobile = false }: { mobile?: boolean }) { return <div className={mobile ? "brand mobile-brand" : "brand"}><span className="brand-mark" aria-hidden="true"><img src="/favicon.svg" alt="" /></span><span>Immigrant <b>OS</b></span></div>; }

class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "ApiError"; }
}

async function api<T = { ok: boolean }>(url: string, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers);
  if (options?.body && !(options.body instanceof FormData)) headers.set("content-type", "application/json");
  const response = await fetch(url, { ...options, headers, cache: "no-store" });
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) {
    clearDateRemindersOnAuthError(response.status);
    throw new ApiError(apiFailureMessage(response.status, payload.error), response.status);
  }
  return payload;
}

function stageDefaults(stage: LifecycleStage, displayName: string): ImmigrationProfile {
  return {
    ...EMPTY_PROFILE,
    displayName,
    lifecycleStage: stage,
    statusSubtype: stage === "H1B" ? "H1B" : stage === "GREEN_CARD" ? "PERM" : stage === "VISITOR" ? "" : stage === "F1" ? "STUDENT" : "",
    admissionBasis: stage === "F1" ? "DS_TRANSITION" : stage === "VISITOR" ? "FIXED_DATE" : "",
  };
}
function greeting() { const hour = new Date().getHours(); return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"; }
function firstName(name: string) { return name.trim().split(/\s+/)[0] || "there"; }
type Person = { name: string; possessive: string; possessiveCap: string; isSelf: boolean; named: boolean };
// Who is on screen, for headings: "Mia’s documents", "Viewing Mia’s plan", or "Your documents"
// for an unnamed primary profile.
function personFor(item: ImmigrationProfile, idx: number): Person {
  const named = item.displayName.trim();
  const isSelf = !!item.isPrimary;
  if (named) return { name: named, possessive: `${named}’s`, possessiveCap: `${named}’s`, isSelf, named: true };
  if (isSelf) return { name: "your primary profile", possessive: "your", possessiveCap: "Your", isSelf, named: false };
  const label = profileLabel(item, idx);
  return { name: label, possessive: `${label}’s`, possessiveCap: `${label}’s`, isSelf, named: false };
}
function profileLabel(item: ImmigrationProfile, idx: number) { return item.displayName.trim() || (item.isPrimary ? "You" : `Family member ${idx + 1}`); }
function initials(name: string) { return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "IO"; }
function month(value: string) { return new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`)).toUpperCase(); }
function day(value: string) { return new Date(`${value}T12:00:00Z`).getUTCDate(); }
function year(value: string) { return new Date(`${value}T12:00:00Z`).getUTCFullYear(); }
type Timing = { label: string; tone: "past" | "soon" | "upcoming" | "later" | "ongoing" | "done" };
function timing(item: Pick<PlanItem, "dueDate" | "completed">): Timing {
  if (item.completed) return { label: "Done", tone: "done" };
  if (!item.dueDate) return { label: "Ongoing", tone: "ongoing" };
  const days = Math.round((Date.parse(`${item.dueDate}T12:00:00Z`) - Date.parse(`${localToday()}T12:00:00Z`)) / 86_400_000);
  if (days === 0) return { label: "Today", tone: "soon" };
  if (days === 1) return { label: "Tomorrow", tone: "soon" };
  if (days < 0) return { label: `Passed ${distance(-days)} ago · check this`, tone: "past" };
  return { label: `In ${distance(days)}`, tone: days <= 30 ? "soon" : days <= 90 ? "upcoming" : "later" };
}
function distance(days: number) {
  if (days < 60) return `${days} day${days === 1 ? "" : "s"}`;
  if (days < 730) return `${Math.round(days / 30.44)} months`;
  return `${Math.round(days / 365.25)} years`;
}
// Suggestions only; the Form field stays free text.
const COMMON_FORMS = ["I-765", "I-485", "I-131", "I-140", "I-130", "I-539", "I-129", "I-90", "I-751", "N-400"];
const fmtDate = (value: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`));
function daysSince(iso?: string | null): number | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;
  return Math.max(0, Math.floor((Date.now() - then) / 86400000));
}
function statusAge(item: TrackedCase): string {
  const d = daysSince(item.lastCheckedAt);
  if (!item.lastCheckedAt || d === null) return "Not checked yet";
  if (d === 0) return "Checked today";
  if (d === 1) return "Checked yesterday";
  return `Checked ${d} days ago`;
}
function isStale(item: TrackedCase): boolean {
  const d = daysSince(item.lastCheckedAt);
  return d === null || d > 30;
}
// Key-document slots for the file hub and person pages: the most recent file of
// each kind that matters at a glance, in a fixed order. Lists arrive newest
// first, so find() returns the latest upload of that kind.
const KEY_DOCUMENT_SLOTS: { kind: string; label: string }[] = [
  { kind: "I-94", label: "Most recent I-94" },
  { kind: "Passport", label: "Passport" },
  { kind: "Green Card", label: STAGE_LABELS.LPR },
  { kind: "EAD", label: WORK_PERMIT_LABEL },
  { kind: "USCIS notice", label: "Latest USCIS notice" },
];
function keyDocuments(documents: SavedDocument[]): { kind: string; label: string; document: SavedDocument }[] {
  const out: { kind: string; label: string; document: SavedDocument }[] = [];
  for (const slot of KEY_DOCUMENT_SLOTS) {
    const document = documents.find((entry) => entry.kind === slot.kind);
    if (document) out.push({ kind: slot.kind, label: slot.label, document });
  }
  return out;
}
// Pre-selects a type from obvious file names ("passport.pdf", "I-797C.png"); the user can change it.
function guessDocumentKind(filename: string) {
  const name = filename.toLowerCase().replace(/[\s_.]+/g, "-");
  if (/passport/.test(name)) return "Passport";
  if (/(^|-)i-?20(?!\d)/.test(name)) return "Form I-20";
  if (/(^|-)i-?94(?!\d)/.test(name)) return "I-94";
  if (/(^|-)ead(-|$)|i-?766|work-?permit/.test(name)) return "EAD";
  if (/(^|-)i-?797|receipt|approval|notice/.test(name)) return "USCIS notice";
  if (/green-?card|i-?551|permanent-?resident/.test(name)) return "Green Card";
  if (/visa/.test(name)) return "Visa";
  return "";
}
function formatBytes(bytes: number) { return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`; }
function formatDateTime(value: string) { const date = new Date(value.endsWith("Z") ? value : `${value.replace(" ", "T")}Z`); return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(date); }

function localToday() { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`; }
