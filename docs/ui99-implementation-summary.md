# UI 99 implementation summary — 2026-12-11

Status: implemented locally; acceptance and commit blocked by sandbox test/browser restrictions. No UI score is claimed.

Polish follow-up: all ten screenshot findings addressed in the uncommitted diff; see the **Polish round** below for current results. Earlier implementation/validation sections remain the historical record.

Branch: `fix/ui-99-2026-12-11`. Baseline/current HEAD: `bd9031159a13bd89cfcceb49ffcea1f51b18a2bd`. Implementation commit: **none**. The brief permits committing when green; `npm test` is not green because six Miniflare suites cannot bind a local listener. Changes remain reviewable in this checkout. No merge, push or deployment.

Read in full: the implementation brief, design, MiniMax independent review, visual audit, code audit, repository AGENTS.md/CLAUDE.md and project state. Codex was the sole writer; no other agent/provider was invoked. No credentials, token files or environment files were read. No production data, account login, USCIS request, native plugin or audience change was involved. The original `~/Projects/immigrant-os` checkout was not touched.

## Files changed

- `app/layout.tsx`, `app/globals.css`: viewport, safe-area tokens/surfaces, dynamic-height fallbacks, mobile layout, forms, touch targets, contrast, overlays, print and reduced-motion behavior.
- `app/page.tsx`: case workflow, search, Home deep links/actions, document deduplication/layout, Assistant memory/composer/retry, Settings connect entry, confirmation sheets, compact headers, scroll memory and switch announcement.
- `app/ui-interactions.tsx`: shared search field, native dialog action sheet, keyboard tracking, reduced-motion scrolling and card focus/highlight.
- `app/icon.tsx`: search icon within the existing icon system.
- `app/agent-settings.tsx`: location comment only; connection/token logic unchanged.
- `app/extension-view.tsx`, `app/manifest.ts`: visible brand spacing.
- `lib/public-pages.ts`: shared public template export, compact login, privacy margins, public safe-area/type/target styles.
- `lib/agent-onboarding.ts`: shared template for `/agents`; all connect instructions now name Settings.
- `lib/http-boundary.ts`: existing HTML 404 now uses the shared template; routing/auth/JSON behavior unchanged.
- `lib/assistant-deterministic.ts`: display-format saved dates, document dates, case timestamps and future planning windows; connection instructions now name Settings.
- `lib/ui-search.ts`, `lib/ui-history.ts`: tested search normalization/matching and explicit history failure state.
- `tests/ui99.test.mjs`, `tests/ui99-render.test.mjs`: 15 new tests, including real component server rendering and a synthetic multi-profile Worker regression.
- Existing assertion updates: `tests/assistant-qa.test.mjs`, `tests/assistant-round1.test.mjs`, `tests/assistant-routing.test.mjs`, `tests/branded-login.test.mjs`, `tests/profile-switcher.test.mjs`, `tests/promotion-round1.test.mjs`.
- `docs/project_state.md`, this report: assignment/result and limitations.

`capacitor.config.ts`, `wrangler.jsonc`, package manifest/lockfile, auth/session code, schemas and migrations are unchanged. `ASSISTANT_LLM_ENABLED` remains unchanged/off.

## Spec disposition

| Item | Result |
| --- | --- |
| §0 tokens/type/contrast/light mode | Implemented. Four safe-area tokens are the only environment reads. Body/controls 16px, secondary scale 14px; readonly connection prompt remains a textarea at 16px. Light mode locked. Contrast calculations below. |
| §1 atomic safe-area package | Implemented in app and shared public template: cover metadata, solid top/tab bars, side insets, page/composer/toast formulas, onboarding/loading/error, profile dialog, switcher/action/confirm sheets, document preview, footer, desktop sidebar padding and vh/dvh pairs. Geometry/device acceptance is **not verified**. |
| Viewing-bar magic number | Removed. Followed review M6: kept DOM/desktop location; mobile sticky offset is `--sat + --topbar-h`. Also explicitly restored `top:0` after the legacy `inset:auto` shorthand. Row is 44px to fit the 44px hit region without overlapping neighboring controls. |
| §2 Assistant | Implemented compact title/Beta, per-person context, three initial suggestions, fixed mobile textarea/send control, 1–4 line sizing, Enter/Shift+Enter, composing-input guard, keyboard/tab behavior and visualViewport listener cleanup. Errors have retry that replaces the error without adding another user bubble. Pending feedback starts after 300ms. Messages/pending replies survive tab/person switches in app memory and disappear on reload/sign-out. Mode-aware header added per M4. First-screen/keyboard geometry remains unverified. |
| §2b Connect | Moved to Settings `#connect`; Settings row and Assistant entry scroll there. Component connection logic/privacy sentence retained. Public guide/discovery and deterministic answer updated. |
| Assistant post-answer chip row | **Deferred per review C/F.** Existing per-answer server suggestions remain usable; no new composer chip row. |
| §3 forms/receipt | Implemented styled 48px status input, deliberate user-triggered focus, helper, inline status error, receipt attrs/normalization/validation, inline save error and optional-field disclosure. Server date/category errors reveal the optional fields and focus the relevant field. |
| Login email/code | Implemented compact titles/form, code step hidden email when prefilled, 56px/22px OTP field, expiry notice, real resend POST, alternate email link and no marketing card on code step. An old code-page bookmark without prefill keeps an editable email field. **Deviation:** removed both automatic focuses and did not add a focus script: existing login CSP forbids scripts, and the owner brief explicitly prohibits the autofocus trap. OTP autocomplete/inputmode remain. Native keyboard visibility and y≤400/y≤470 targets remain unverified. |
| §4 targets/legibility | Implemented 44px controls/links/sheet close, 48px primary CTAs, 56px tab rows, 24px tab icons, 11px tab labels, 12px relationship tags, 14px secondary type and existing 44px completion-circle hit regions. All-page measured target/overlap audit is **not done**, because Chrome could not launch. |
| §5 public consistency | Implemented actual privacy cascade fix and shared header/wrap/footer for landing/login/privacy/agents/HTML 404. Prose width 720px and long-value wrapping. Contrary to review claims, `/agents` and the HTML 404 were independent templates; code reality required converting both. |
| §6 Cases hierarchy/workflow | Implemented primary official USCIS link with unchanged receipt URL/target/rel, secondary Record status, tertiary History/Documents, copy/edit/remove menu, fresh/stale/not-checked states and correct human/API provenance. Manual return banner appears immediately on link click; no polling or fetching. Add/edit form hidden initially, receipt first, optional details disclosure, inline errors, close/highlight after saving. Order preserved. |
| Case removal | Confirm sheet truthfully explains history removal and uploaded-file unlinking; files remain. Verified against `lib/workspace.ts`. |
| §7 Home case deep links | Implemented in-memory focus id, filter clearing, scroll/focus and transient highlight; reduced motion uses instant scroll/static highlight. Actual browser interaction is unverified. |
| §8 Cases/Docs search | Implemented ≥4/≥5 initial thresholds, current-person-only case/document matching, receipt separator normalization, clear, counts and no-results states. Linked-case document filtering preserved. Unit-tested logic. |
| §8 document layout | Implemented compact pinned rows, nonduplicated Other documents list, dates allowed to wrap, upload panel behind + Add, preview/download behavior and delete confirmation. Preview retains a Download action for pinned images. |
| Docs type chips/document ⋯ | **Deferred per review C/F.** Retained explicit download/delete controls at 44px; deletion still requires a sheet. |
| §9 headers/first screen | Short headings and hidden person labels, no repeated tab eyebrows, compressed mobile spacing and actions. Full Assistant compliance sentence wraps naturally; not clamped/truncated to force a two-line measurement. All first-screen targets and desktop comparisons remain **unverified**. |
| §10 tab bar | Implemented opaque bar, five equal columns, tint/weight active state, no filled active pill, safe padding, keyboard/print hiding. 320px truncation measurement remains unverified. |
| §11 empty states | Implemented one primary action for Home no-cases/no-dates, Cases and Docs; Docs empty state has no duplicate upload card. Home keeps existing missing-date wording when some dates are saved, avoiding a false “No dates saved” claim. |
| §12 history errors | Implemented explicit loading/error/loaded-empty/loaded-with-events states and retry. Tested failed request followed by successful retry; failure is never silently treated as empty history. |
| §13 default-to-self | Preserved existing null cold-start selection and server primary-first behavior. New test creates Alex/self + Mia/spouse + Leo/child, visits each person's APIs and verifies unscoped cold-start returns Alex. No client selection storage. Review M1 wins: first-created profile is self; the proposed older-nonself-before-self API fixture is impossible. No schema change. No-primary fallback hides the viewing bar. Shell force-quit and real sign-in/reload remain unverified. |
| §14 routing/scroll | Hash routes/back stack/refresh-keeps-place **deferred as designed**. Implemented in-memory scroll map keyed by profile/view, active-tab scroll-to-top, Assistant memory and case focus. Refresh returns to Home. |
| §15 brand/dates/family/Plan | Visible brand fixed including JSX logo and manifest. Generated deterministic dates use shared app formatting (Chinese answers retain localized dates); no UTC day shift for saved calendar dates. Switch toast replaced by live announcement. Plan family statuses wrap; mobile toolbar is two columns and hides Print. Onboarding mark matches public serif/italic I treatment. |
| §16 scope constraints | Unchanged five-tab/family IA, no real-time USCIS/reminder/LLM claims, no paid calls or plugins, no navigation allowlist change, no zoom disabling or overflow-x masking. I-765→OPT inference remains a separately identified data issue. Dynamic Type and dark mode remain unsupported. |
| §R/S acceptance | Static/unit/Worker/real-component markup evidence only. No screenshots, metrics-after geometry, framed overlays, desktop diff, print PDF, simulator or real-device evidence. No 99–100 claim. Deployment was prohibited; device acceptance therefore remains a later authorized step. |

## Validation

- Initial offline install using the user npm cache: `ENOTCACHED` for `zod-validation-error`.
- Registry `npm ci`: failed DNS (`ENOTFOUND registry.npmjs.org`, then npm “Exit handler never called”).
- Copied only the dependency cache from the sibling `immigrant-os-r2` worktree into this checkout; no writes to that worktree.
- Cached normal `npm ci --offline`: failed in Capacitor assets' legacy Sharp lifecycle script; it attempted a GitHub libvips download and DNS failed. No successful GitHub contact occurred. To avoid that external download, used `npm ci --offline --ignore-scripts --no-audit --no-fund`: **passed**, 712 packages. Native asset-tool lifecycle scripts were not validated.
- `npm test`: build + artifact validation **passed**; **281 pass, 6 fail, 0 skipped** (287 reported results). Every remaining failure is `listen EPERM: operation not permitted 127.0.0.1`, before the affected Miniflare suite can execute its nested checks: access-auth, auth, case-aware-plan, case-center, connect-oneclick and workspace. These suites were not weakened or skipped. This is not a green full-suite result.
- New tests: **15/15 passed** (10 static/unit/Worker tests, 5 tests rendering the actual React components).
- `npx tsc --noEmit`: **passed**.
- Focused ESLint: **0 errors**, one existing-pattern `@next/next/no-img-element` warning for authenticated document preview. Preview intentionally retains its protected image endpoint.
- `git diff --check`: **passed**. Protected config/package files unchanged.
- Local Chrome headless probe on a data URL exited **134**, with no DOM or diagnostic output. No usable browser/screenshot evidence was produced. Did not work around sandbox restrictions or contact the deployed app.

Updated existing assertions, without weakening their purpose: English/Chinese date output now expects display dates; unrelated-date checks use the same new display format; discovery expects Settings; viewing-bar wording and no-primary fallback match the new rendering; uniform login HTML comparison replaces **all** occurrences of the submitted synthetic email because the code-step lead and resend form now repeat it. Eligibility-independent response equality remains enforced. Assistant context/scoping assertions remain intact.

## Contrast

WCAG sRGB relative-luminance calculation, foreground `--faint: #59635e`:

| Background | Ratio |
| --- | ---: |
| White `#ffffff` | 6.23:1 |
| Paper `#f6f7f6` | 5.80:1 |
| Green-soft `#e8f3ed` | 5.48:1 |
| Warn-soft `#fcf1e9` | 5.61:1 |

All four exceed 4.5:1. These are token/background calculations, **not** a measured audit of every rendered text node.

## Exact new/changed strings beyond design.md

Most new text is copied from the design. The additions or amendments below are from the review or plain UI state labels:

- `Remove family member?`
- `Removing…`
- `Deleting…`
- `An AI assistant answering from {person.possessive} saved records — not a legal eligibility assessment.` (review M4; only after an LLM-mode response)
- `Files you uploaded stay in Documents, but they are no longer linked to this case.` (review M10)
- `We sent a 6-digit code to {email}. Codes expire after 10 minutes.` (design sentence plus preserved expiry fact, review M5)
- `Create on the signed-in Settings page under Connect your own AI assistant.` (discovery location correction)
- `On the Settings page, open Connect your own AI assistant.` (deterministic answer's first sentence; remaining existing instructions unchanged)
- `Sign in to Immigrant OS and open the Settings page.` (guide location correction)
- `Sign in to Immigrant OS, open the Settings page, and in the Connect section under Advanced create a token manually.` (guide location correction; remaining existing instructions unchanged)
- `Revoke tokens in the Settings page’s Connect section; create a replacement when a token expires.` (guide location correction)
- Chinese deterministic connection answer changes only `在助手页面打开连接自己的 AI 助手。` to `在设置页面打开连接自己的 AI 助手。` to preserve the existing bilingual behavior.

Existing 404 wording, removal body, status provenance, error fallbacks and missing-date copy were reused. Brand replacements and formatted date values are mechanical changes, not new product claims.

## Remaining risks / next acceptance step

A listener-capable environment must rerun the unchanged full suite and complete browser measurements before committing under the brief's condition. Check actual WKWebView keyboard behavior, OTP focus/autofill, external USCIS link destination/return, safe-area environment values, long names/receipts, all target sizes, no overflow at all specified widths, full Assistant transcript scrolling and desktop/print regressions. The new HTML 404 and agents template preserve routing and security headers, but their visual layout needs the same browser pass. Real-device testing requires a separately authorized deployment; none was performed.

Requested destination: `~/ui99/impl-summary.md`. Copy failed with `cp: /Users/chao/ui99/impl-summary.md: Operation not permitted`. The sandbox has no approval path. This workspace report is the deliverable; the required out-of-workspace summary location remains blocked.

## Polish round — 2026-12-11

Read `~/ui99/brief-polish.md` and `~/ui99/shots-report.md` in full. Work stayed in this checkout's existing uncommitted diff. Codex was the sole writer; assignment cleared. No commit, push, deployment, native plugin, allowNavigation change, zoom restriction, account login, production traffic, real data or provider change.

| Finding | Change |
| --- | --- |
| 1. Rendered viewport missing cover | Vinext 0.0.50 resolves the layout's viewport object, but `dist/shims/metadata.js` `ViewportHead` serializes width/height/scale/scalability only; it ignores `viewportFit`. `metadata.other.viewport` now supplies the complete string. Explicit `width: undefined` and `initialScale: undefined` override vinext's merged defaults, so its viewport renderer emits no additional viewport tag. Theme color remains white. No dependency patch, runtime plugin, DOM mutation or duplicate meta. |
| 2. Back to me | Actual button box now has `min-height:44px`, with no vertical margin or expanded pseudo-element target. |
| 3. Composer overlap | `--tabbar-h` is 57px including the 1px border; buttons remain 56px via `calc(var(--tabbar-h) - 1px)`. Bar height and composer offset both equal 57px + bottom safe inset (91px at a 34px inset). |
| 4. Case buttons | Content-aware unequal grid columns, 14px type, 8px side padding, 6px icon gap, nowrap labels and a nonshrinking icon. Both controls retain 48px minimum height and the primary retains its filled treatment. At card content widths ≤299px (including the 320px phone), controls stack at full width; at 393/430px they fit alongside each other. New browser measurements remain outstanding. |
| 5. Search icon | Magnifier is positioned inside the bordered input with 42px left padding. Clear is inset inside the right edge, retaining its 44px target; native WebKit cancel decoration is suppressed to avoid duplicate clear controls. |
| 6. Settings | Removed the eyebrow above the Settings H1. |
| 7. Document trash | Both pinned and other document rows use the neutral `icon-action` styling. Delete confirmation retains its destructive styling and behavior; row controls remain 44px. |
| 8. Login code copy | The lead uses the existing conditional message once: “If your email is authorized for Immigrant OS, we sent a 6-digit sign-in code. It expires in 10 minutes.” Removed the repeated green notice and unconditional “We sent … to” sentence. This removes a block above the code field. Hidden/editable email POST fields, code attributes, verify action, resend POST and alternate-email link remain. |
| 9. Plan family cases | Primary title uses nickname, then form type, then category, then “USCIS case”. Person is a separate secondary line. Title/person/status can wrap; no ellipsis or clamping added. |
| 10. Plan source link | Explicit `plan-source` inline-flex styling gives every rendered Plan source link a 44px minimum height, including action rows. |

### Rendered viewport evidence

Invoking the installed, unmodified vinext renderer with the original viewport object reproduces:

```html
<meta name="viewport" content="width=device-width, initial-scale=1"/>
```

After the compatibility change, the built Worker returns HTTP 200 for a synthetic dispatch-authenticated app request, with exactly one viewport meta:

```html
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
```

`tests/rendered-html.test.mjs` asserts this in the actual production Worker response, along with preview metadata and absence of zoom restrictions. New `tests/viewport-render.test.mjs` compiles the actual layout (only CSS/font loading stubbed), passes it through vinext's unbundled `resolveAppPageHead`, `MetadataHead` and `ViewportHead`, and asserts the rendered HTML contains exactly one cover viewport and the white theme color. This exercises the source rendering path used by dev, not merely a source-text assertion. A live dev HTTP request remains unverified: `npm run dev` exits with `listen EPERM 127.0.0.1` in this sandbox. Remove the compatibility path when a future vinext version supports `viewportFit` natively; the rendered tests guard against duplicate or missing tags on upgrades.

### Login honesty and regression evidence

Reviewed the request-code handler before changing copy: it checks eligibility only for code creation/email delivery; unknown addresses, silently throttled addresses and delivery failures still receive the same generic JSON/HTML outcome. That behavior is unchanged. Moved the existing message constant into `public-pages.ts` and re-exported it from `branded-login.ts`; its exact text and JSON response are unchanged. The verify page uses it for both prefilled and bookmark entry. Tests still compare eligible/ineligible JSON and full HTML (normalizing only the submitted email), check that unknown addresses receive no code/email, and now additionally require one expiry statement, conditional wording, no duplicate notice and the resend POST. No anti-enumeration assertions were removed.

### Polish validation and remaining acceptance

- `npm ci --offline --ignore-scripts --no-audit --no-fund --cache .sites-runtime/npm-cache`: passed, 712 packages. Reused the existing cache; native asset-tool lifecycle scripts remain unvalidated as recorded above.
- Final `npm test`: build and artifact validation passed; **284 passed, 6 failed, 0 skipped**. All six failures are existing Miniflare listener EPERM startup failures (access-auth, auth, case-aware-plan, case-center, connect-oneclick, workspace). Full-suite acceptance remains blocked.
- Focused rendered viewport, UI component, UI unit and branded-login checks: **28/28 passed**. Includes actual component assertions for case/person hierarchy, Settings, document action styling and search semantics.
- `npx tsc --noEmit`: passed. `git diff --check`: passed. Package manifest/lockfile, Wrangler and Capacitor config unchanged.
- Dev server: listener EPERM. Headless Chrome probe: exit 134 before rendering. No new screenshots, DOM geometry or real-device measurements are claimed. The pre-polish 27 screenshots in the coordinator's report are baseline evidence only.

Coordinator follow-up: rerun the full suite and screenshot/measurement harness outside the sandbox. Check actual dev HTTP has exactly one cover viewport, case labels at 320/393/430, 44px Back to me/source/clear/delete targets, composer bottom equal to tab-bar top with simulated insets, search containment, and wrapping with long case/person names. Real Safari/WKWebView safe-area and keyboard acceptance remains a separate device check. All authorized code and available validation are complete; no deployment was attempted.
