# UI99 round 3 implementation

Date: 2026-12-11. Worktree: `/Users/chao/Projects/immigrant-os-ui99c`. Branch: `fix/ui-99c-2026-12-11`. Starting HEAD: `6e1b852`. Work remains uncommitted.

Read the complete round-three brief, design cautions/rubric and project state. Codex was the sole writer. No commit, push, deployment, production request, login code, real account data, credentials, native plugin, Capacitor configuration, audience change, LLM enablement or USCIS synchronization was involved.

## 1. Code-step keyboard layout

`lib/public-pages.ts` now renders code input → Sign in → Resend code / Use a different email → bilingual spam hint → optional Google divider/button. Both secondary actions retain their 44px minimum targets. The verify-only class reduces the top, heading, lead, card, field and links spacing. The page remains normal scrollable document flow; no fixed positioning or JavaScript was introduced, and CSP is unchanged.

The conditional sent message remains verbatim, including the ten-minute expiry. Numeric input mode, one-time-code autocomplete, escaped hidden email and the no-email variant remain intact. The existing no-autofocus behavior is preserved. The English spam hint drops only the now-inaccurate word “below”: “If it has expired, request a new code.” The Chinese text is unchanged.

The email step already put its secondary links ahead of first-time guidance. Its links now also precede the optional Google divider, using the same inexpensive ordering fix; all first-time and open-beta guidance remains.

Tests check rendered order across all four email-prefill/Google combinations, escaping, uniform message/expiry, no script, target CSS and scrollable layout constraints. Actual iPhone keyboard/accessory-bar geometry remains for simulator acceptance.

## 2. Private hash routes and history

Added pure parsing/formatting in `lib/ui-routes.ts` and client integration in `app/use-view-router.ts`. The old replace-only Connect helper was removed from `app/ui-interactions.tsx`; Settings now uses the shared navigation callback in `app/page.tsx`.

| View | Canonical hash |
|---|---|
| Home | `#/home` |
| Action plan | `#/plan` |
| Documents | `#/documents` |
| Cases | `#/cases` |
| Assistant | `#/assistant` |
| Settings | `#/settings` |
| Family members | `#/family` |
| Extension helper | `#/extension` |
| Settings, Connect section | `#connect` |
| Member details | Unrouted; hash stays `#/family` |

`#/settings/connect` is accepted and normalized to the legacy-compatible `#connect`. Empty or unknown hashes, including `#access`, normalize to `#/home`. Parsing uses an exact allowlist, so arbitrary payloads/IDs are never interpreted as routes.

History semantics:

- A usable workspace activates routing. Loading, initial onboarding, add-member onboarding and fatal screens do not rewrite hashes or redirect. A changed hash applies when the workspace becomes usable.
- Initial normalization uses `replaceState`, retaining the existing query/path/history state and adding no entry.
- User navigation to another hash uses `pushState`. Browser Back/Forward reads the destination and clears transient focus/add-case options. Popstate/hashchange pairs are deduplicated.
- Tapping the active tab scrolls to the top without adding an entry. Retapping Settings clears its Connect anchor with replacement. Same-view focusCase/addCase requests do not add entries. Repeated Connect requests do not add duplicate entries.
- Member details add no history entry and store no person ID in the hash or history state. Their explicit Back button returns to the family list; browser Back leaves the family route for the previous route. Forward/reload returns to the family list, never a remembered member detail.
- Family entry remembers the previous view in memory for its explicit return button. Existing in-session person switching remains independent of tab navigation.
- Scroll positions are in-memory and scoped by person/view. Native scroll restoration is disabled while routing is active and restored on cleanup. Destination scrolling runs after render; pending frame callbacks are canceled when superseded. Connect scroll and active-tab scroll respect reduced motion; remembered-position restoration is immediate.
- No active person, name or case identifier is persisted in URLs, browser storage or new history state. Cold start still requests the primary profile without an ID; refreshing `#/cases` shows self's cases.

Android shell hardware Back will now walk web history (standard SPA behavior). The iOS shell is unchanged visually. Neither shell has been exercised in this session.

## 3. Verified residuals

### a. Onboarding key date

The generic optional-date hint was still present. Added `lib/ui-onboarding.ts`, used by step 2 and updated as the stage/subtype changes. Choices were checked against `ProfileFields` and `lib/rules.ts`:

| Stage | Suggested starting date |
|---|---|
| F-1 student | I-20 program end date |
| F-1 OPT / STEM OPT | Work permit (EAD) expiration date |
| H-1B / H-4 | I-94 admit-until date |
| Visitor | I-94 admit-until date |
| Green-card process | Priority date |
| Permanent resident | Green Card expiration date |
| Citizenship | Resident Since date on the Green Card |

New copy template: “Start with {date} — just this one is enough to start. All dates are optional; you can skip them and add details later.” No required field or eligibility/date computation was added.

### b. New-member entry

The prior result was toast-only. A persistent, dismissible, in-flow banner now uses the returned createdId. Adding a person refreshes the currently selected person and does not switch. “View their plan” explicitly loads that ID and switches only after a matching successful response. A failed list refresh does not lose the entry. A missing/deleted member or failed switch keeps the current person, reports the existing switch error and leaves the entry dismissible. If the API gives no createdId, “View family members” is the safe fallback.

New copy: “{Name} was added. You are still viewing {current name}.” / “Family member added. Your current view has not changed.” Actions: “View their plan”, “Loading plan…”, “View family members”, “Dismiss”. The banner lasts within the session until dismissed or successfully used; it is not browser-storage persistence.

`app/globals.css` gives notices safe-area-aware horizontal margins and 44px actions. They occupy normal flow above content and do not overlay the tab bar or Assistant composer. Management notices are hidden for print.

### c. Partial workspace failure

The original `Promise.all` made every endpoint load-bearing. `loadWorkspace` now settles the five requests together; profile and plan failures remain fatal on cold start with existing Retry. Authentication failures are not treated as successful partial responses. The existing core-refresh-failure behavior retains old workspace data and reports the refresh error.

Documents/cases/family-cases failures use tested pure resolution logic in `lib/ui-workspace.ts`. Successful collections apply normally. Failed collections retain old data only for the same person and only if it had actually loaded before. A placeholder from an earlier failure never becomes “previously loaded” data.

Persistent notice copy:

- “Some information could not be loaded.”
- “{Documents/Cases/Family cases}: showing previously loaded information, which may be out of date.”
- Or “{section}: unavailable, not an empty list.”
- “Try again” retries loading.
- Where necessary: “This view needs the information listed above. Try again, or use another tab while it is unavailable.”

The deliberately conservative minimum is to block the dependent view when no prior data exists, instead of rewriting every existing summary/card. Home depends on documents/cases; Plan on all three collections; Cases and Documents on documents/cases. Other views remain usable. The family switcher says “Case counts unavailable” when its family-case fetch failed rather than showing false zero counts. Stale-data warnings remain visible in print; their retry button does not print.

### d. I-765 inference

Changed only the new-row form inference in `lib/workspace.ts` from OPT to EAD. Explicit categories still win, existing saved categories survive later blank/omitted category updates, and no migration/backfill was added. A real built-Worker test with synthetic in-memory SQLite checks new EAD inference, explicit OPT/green-card grouping and preservation on update.

## 4. Regression scope and files

The previously fixed Plan print behavior was verified in current code and the existing round-two behavioral test: every family-case row remains rendered, extras use `family-case-collapsed`, and hiding is limited to `@media screen and (max-width:860px)`. It was not redone. Print bars/composer hiding, safe-area token definitions, input sizing, search and confirm-sheet rules remain covered by the existing full suite. No browser print PDF or pixel comparison is claimed.

Changed/new files:

- `app/page.tsx`, `app/use-view-router.ts`, `app/ui-interactions.tsx`, `app/globals.css`
- `lib/public-pages.ts`, `lib/workspace.ts`, `lib/ui-routes.ts`, `lib/ui-workspace.ts`, `lib/ui-onboarding.ts`
- `tests/ui99-round3.test.mjs` (15 new tests)
- `tests/ui99-round2.test.mjs`, `tests/ui99.test.mjs`, `tests/profile-switcher.test.mjs` (updated prior route/scroll source expectations to the shared router)
- `docs/project_state.md`, this report

## Validation and remaining acceptance

- `npm ci --offline --no-audit --no-fund`: passed, 712 packages, lockfile unchanged.
- `npm test`: production build and artifact validation passed. Final test results: **349 reported tests; 343 pass, 6 fail, 0 skipped**. All six failures are existing Miniflare suite initialization failures: `listen EPERM: operation not permitted 127.0.0.1` in Access auth, session auth, case-aware plan, case center, one-click connect and workspace. Their nested tests cannot run here. The brief's 362/362 baseline came from an environment able to run those nested tests; this report does not claim a full green suite.
- Focused round-three + round-two + profile-switcher tests: **38/38 pass**, including **15/15 new tests**. They exercise actual hooks/handlers with synthetic browser history and dependency-aware effect cleanup, plus real workspace loading with fault-injected fetches. They are not browser-layout tests.
- `npx --no-install tsc --noEmit`: passed.
- Targeted ESLint: zero errors; only the existing document-preview `<img>` warning.
- `git diff --check`: passed.
- Fresh local headless Chrome probe on `about:blank`: exited 134 before rendering. No production page was opened. Browser geometry/screenshots and print PDF could not be verified here.

Logs: `/tmp/ui99-round3-ci.log`, `/tmp/ui99-round3-full.log`, `/tmp/ui99-round3-focused.log`, `/tmp/ui99-round3-tsc.log`, `/tmp/ui99-round3-lint.log`, `/tmp/ui99-round3-chrome.log`.

Simulator acceptance should check iPhone 17 numeric keyboard plus accessory bar with both secondary links tappable, 320px wrapping and the no-email/error/Google variants; Back/Forward and Connect scroll at long positions; refresh `#/cases` after viewing another person; Android hardware Back; add-member success/refresh failure/deletion; and a Plan print PDF showing all family cases. No visual score or device acceptance is claimed. No implementation item was deferred; print was verified and intentionally left unchanged. Environment-blocked validation must be rerun outside this sandbox.

Requested destination: copying this completed report to `/Users/chao/ui99/round3-impl-summary.md` was denied with `Operation not permitted`; that directory is outside this session’s writable roots. This repository copy is the delivered report. No approval escalation is available.

ROUND3-IMPL-DONE


## Round 3b — simulator defects and review follow-up

Implemented the full `~/ui99/brief-round3b.md` on the existing uncommitted round-3 diff in the same worktree. Codex was the sole writer. No commit, push, deploy, production access, login codes, real data, credentials, plugins, provider change, allowNavigation change or zoom restriction.

### Landscape safe areas

Kept the existing sidebar layout above 860px. This is the smaller change and preserves the existing mobile/desktop breakpoint, including the Assistant `--kb` and `kb-open` media checks. A screen-only >=861px block now uses `--sidebar-w:calc(248px + var(--sal))` and sidebar left padding `calc(12px + var(--sal))`. At the supplied 874x402 landscape viewport, the rail begins at x=74 and the main starts at x=310, safely beyond the 62px left inset while keeping the sidebar's usable width unchanged.

The main reserves top/right/bottom safe areas; its page gutters no longer count the global left/right insets again. The sticky viewing bar stays within that main and uses the top inset. In-flow notices retain their normal 16px margins inside it. The landscape Assistant composer remains in normal page flow, protected by the same main insets; its portrait fixed-position and `--kb` rules are unchanged. Toast width is bounded by both safe edges and retains the existing safe right/bottom positions. Centered ActionSheets use all four inset bounds and an inset-aware maximum width.

Checked existing profile-dialog/backdrop, document-preview and onboarding formulas: they already reserve all relevant insets. The sidebar switcher dropdown now inherits the shifted rail origin; its existing 72dvh limit also fits the supplied landscape screen (top 80px + height <=289.44px < safe bottom 382px). Public landing, privacy and login headers/main content use `.wrap` with `max(20px,var(--sal/--sar))`; footer and onboarding bottom padding already include `--sab`. No public-page changes were needed for 3b.

All new desktop inset formulas reduce to the prior dimensions when env=0. The block excludes print and leaves portrait/mobile rules unchanged. CSS formula regressions cover the sidebar/main, viewing bar, toast, sheet, dialogs, public wrappers and onboarding. Pixel equivalence and simulator rendering are not claimed from these source/geometry checks.

### Form actions above the keyboard accessory strip

Added reusable opt-in focus handling in `app/form-focus.ts`, wired through `useKeyboard`, and the pure `formFocusScrollDelta` helper in `lib/ui-keyboard.ts`. Case and record-status forms opt in; the measured action targets include both Save and Cancel. Removed the status field's immediate center-scroll, which only considered the input.

On coarse-pointer phone-sized screens (<=860px wide or <=500px high), focus schedules one correction after at least 450ms and 120ms of viewport resize quiet, bounded to one second. The helper measures action bottoms against `visualViewport.offsetTop + height - 56px`. The 56px reserve allows 44px for a native accessory strip plus 12px spacing: WKWebView versions may or may not subtract that strip from the reported viewport. It conservatively leaves the reserve even when already subtracted.

The correction keeps the focused field below the sticky header/viewing bar. If an expanded form cannot fit field and actions simultaneously, it limits the movement to preserve the field; the user can scroll to later actions. Matching scroll margins support native field scrolling. Motion follows the existing reduced-motion preference. Touch movement, wheel, pointer interaction, blur, submit or unmount cancels pending work; later viewport events cannot restart a completed/canceled correction. Stale/disconnected focus and pinch zoom are ignored. Inline validation errors keep their existing field/error scroll without an action correction overriding it. Fine-pointer desktop, Cases search and Assistant composer are excluded; no changes to composer `--kb` calculation.

### Review nits

- #1: router state lazily reads the allowlisted hash on the client, using Home only when `window` is absent. The first ready render uses the requested destination; URL normalization still waits for workspace readiness.
- #2: active-tab retaps cancel pending restore work and skip the next restore effect. Their smooth scroll runs uninterrupted; reduced-motion retaps remain instant. Connect options still clear, and normal navigation still restores saved positions.
- #4: previously loaded `familyCases` can survive a person switch because they came from `scope=all`. Cases/documents remain same-person-only. Never-loaded placeholders remain unavailable, stale warnings remain visible, and auth/core failures remain fatal.
- #3/#5/#6 intentionally unchanged as requested.

### Validation and remaining simulator acceptance

- `npm ci --offline --no-audit --no-fund`: passed, 712 packages; lockfile unchanged.
- Focused `node --test tests/ui99-round3b.test.mjs tests/ui99-round3.test.mjs tests/ui99-round2.test.mjs tests/ui99.test.mjs tests/profile-switcher.test.mjs`: **69/69 passed**. Includes 18 new 3b checks plus three added router checks; updated workspace regression proves cross-person family reuse and placeholder rejection.
- `npx --no-install tsc --noEmit`: passed.
- `npm test`: build and artifact validation passed; **370 reported tests, 364 passed, 6 failed, 0 skipped**. Failures are the same Miniflare `listen EPERM: operation not permitted 127.0.0.1` startup failures in Access auth, session auth, case-aware plans, case center, one-click connect and workspace. Coordinator rerun outside the sandbox remains required.
- Targeted ESLint: zero errors; only the existing document-preview `<img>` warning.
- `git diff --check`: passed.

Logs: `/tmp/ui99-round3b-{ci,focused,tsc,full,lint}.log`.

Additional/updated 3b files: `app/globals.css`, `app/page.tsx`, `app/ui-interactions.tsx`, `app/form-focus.ts`, `app/use-view-router.ts`, `lib/ui-keyboard.ts`, `lib/ui-workspace.ts`, `tests/ui99-round3.test.mjs`, `tests/ui99-round3b.test.mjs`, `docs/project_state.md`, this summary. Prior round-3 changes retained.

No new browser/simulator rendering was performed in this sandbox. Coordinator should rerun the supplied iPhone 17 landscape inset matrix and portrait accessory-bar cases, SE3, public pages/onboarding, dialogs/toasts/composer, status Save/Cancel, collapsed/expanded add-case forms, invalid receipt scrolling, manual-scroll cancellation, Cases search and Assistant keyboard behavior. Confirm >=861px env=0 screenshots remain identical and rerun the full suite outside the sandbox. No visual score or device acceptance is claimed.

ROUND3B-DONE

## Round 3c — second-tap keyboard re-arm (2026-12-11)

Implemented the follow-up from `~/ui99/brief-round3c.md` in the same worktree, preserving the prior uncommitted changes.

### Second tap and cancellation

`app/form-focus.ts` now tracks primary pointer down/up on an opt-in form field. A stationary release on the same, still-focused field re-arms one correction even when there is no new focus event. Pointer movement over 8 CSS pixels, any touchmove or wheel event, pointer cancellation, blur or submit invalidates the gesture and pending correction. Returning a dragged pointer to its starting position cannot turn it back into a tap. A later deliberate tap can re-arm normally. Unmount removes every listener and timer.

Native events remain passive and are not prevented or stopped; focus is not moved on a re-tap. The existing minimum 450ms delay runs from pointerup, with viewport resize settling bounded to one second. The handler measures current geometry before scrolling and does nothing when the actions are already clear. These checks cover the code path for Paste/AutoFill without claiming simulator confirmation that the native menu remains usable.

### Validation error and action visibility

Local receipt validation and API validation now request a correction in the next animation frame, after scheduling the rendered error and focusing the relevant field. The explicit bubbling `formfocusreveal` event also works when focus has stayed on the receipt through submission. It uses the same delay, exclusions and cancellation as ordinary focus/tap handling.

`lib/ui-keyboard.ts` measures the visible inline error as well as the field and Save/Cancel. When the group fits between the sticky header and the existing 56px keyboard accessory reserve, the correction clears all of it. When later actions cannot fit, the field and full error remain readable and actions require manual scrolling. If even the field and error cannot fit together (for example, an expanded form with a distant API-error field), the error takes priority over the field and actions. An error taller than the available space is aligned at its top for manual reading. A negative correction can bring an error back below the sticky header. No resize loop or forced return after manual scrolling was added.

### Validation

- `npm ci --offline --no-audit --no-fund`: passed, 712 packages; lockfile unchanged.
- Focused `node --test tests/ui99-round3b.test.mjs tests/ui99-round3.test.mjs tests/ui99-round2.test.mjs tests/ui99.test.mjs tests/profile-switcher.test.mjs`: **93/93 passed**, including 24 additional re-arm/cancel/error regressions in the existing keyboard test file.
- `npx --no-install tsc --noEmit`: passed.
- `npm test`: build/artifact validation passed; **394 reported tests, 388 passed, 6 failed, 0 skipped**. All six failures are the known Miniflare `listen EPERM: operation not permitted 127.0.0.1` startup failures in Access auth, session auth, case-aware plans, case center, one-click connect and workspace. This does not replace the coordinator's prior unrestricted 398/398 result or claim a newly green full suite.
- Targeted ESLint: zero errors, only the existing document-preview `<img>` warning.
- `git diff --check`: passed.

Logs: `/tmp/ui99-round3c-{ci,focused,tsc,full,lint}.log`.

Round 3c edits: `app/form-focus.ts`, `lib/ui-keyboard.ts`, the two validation-focus paths in `app/page.tsx`, `tests/ui99-round3b.test.mjs`, `docs/project_state.md`, and this summary.

Simulator acceptance remains: rerun shot 10 with the second receipt tap and Paste/AutoFill, invalid receipt with field/error/Save/Cancel fitting together, expanded-form error priority, and manual scroll both before pointerup and during the delayed correction. No simulator/device result is claimed. No commit, push, deploy, production access, audience change, provider change or plugin/config change.

ROUND3C-DONE
