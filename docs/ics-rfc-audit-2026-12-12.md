# M4-1 independent calendar serialization audit — 2026-12-12

Audited `/Users/chao/Projects/immigrant-os-ics` at `9f873b2`. Codex was the sole writer. The patch fixes three serialization defects and adds 12 tests. **This is not a claim of complete RFC conformance: cross-person UID collisions and component-free empty exports remain known defects. Real Apple/Google import remains unverified**, including alarm delivery, local-time/DST behavior, and re-import handling.

## Scope and references

Read `AGENTS.md`, `docs/project_state.md`, `lib/calendar.ts`, both export callers (`app/page.tsx:560`, `lib/mcp.ts:165`), `lib/rules.ts`, `lib/workspace.ts:244`, `lib/extension.ts:455`, and the existing calendar/extension/MCP tests. `PlanResult` contains action items but no profile identity. `CalendarEvent` extras contain an action ID, date, text, and source. Both callers pass the plan and extras without profile identity.

Normative reference: [RFC 5545](https://www.rfc-editor.org/rfc/rfc5545.html), especially [content lines](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.1), [TEXT](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.3.11), [components](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.6), [VEVENT](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.6.1), [VALARM](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.6.6), [UID](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.8.4.7), [TRIGGER](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.8.6.3), and [DTSTAMP](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.8.7.2).

## Results

PASS means the stated bounded check passed; FIXED means a reproduced defect is repaired and covered by a failing-before/passing-after regression. UNVERIFIED means acceptance is not established; where there is a **confirmed remaining defect**, it is explicitly distinguished from an unperformed client test.

| Check | Status | Code/test evidence |
| --- | --- | --- |
| CRLF, including final terminator | FIXED | `calendarFile` already joined/folded with CRLF; bare CR inside input TEXT survived. New TEXT regression checks that removing CRLF leaves no CR/LF. CR, LF and CRLF input line breaks now serialize as escaped newlines. |
| VCALENDAR / VEVENT / VALARM nesting | PASS for nonempty exports | New output-side component reader checks balanced nesting, no VEVENT inside VEVENT, and alarms only under events. Due + window + extra fixture produces three events. Empty component cardinality is separately unresolved below. |
| VERSION and PRODID | PASS | Reader requires exactly one `VERSION:2.0` and the existing `PRODID:-//Immigrant OS//Action plan//EN`. |
| 75-octet folding and continuation prefix | PASS | Existing code iterates Unicode code points and counts encoded bytes, including the folding space. New tests sweep 76 starting offsets with ASCII, two-/three-/four-byte characters and a long URL. Physical lines stay at most 75 UTF-8 bytes; fatal UTF-8 decoding and exact unfolded values detect corruption. Explicit 75/76-byte boundaries pass. Original content may itself start with a space, so a continuation can legitimately contain two adjacent spaces. |
| TEXT backslash, semicolon, comma, colon, newline | FIXED | Backslash/separator escaping already worked; colon stays literal. Bare CR is now normalized. Summary, event description, window summary and alarm descriptions round-trip special characters and embedded component-like text without creating components. |
| UID presence, stability, distinct actions/windows | PASS within an action-ID namespace | Every tested event has one UID. IDs including percent, colon, Unicode and separators remain distinct. Text/window-date edits preserve UIDs; due/window namespaces cannot collide. Existing tests preserve exact historical UIDs. Rule IDs incorporate due dates, so changing a due date can create a new UID; this is a snapshot export. |
| UID uniqueness across people | UNVERIFIED — confirmed defect remains | Two synthetic VISITOR profiles with different IDs and the same entered date produce identical plan and extra UIDs. Neither caller supplies identity; details below. No global-uniqueness claim. |
| DTSTAMP UTC | PASS | Every event has one `YYYYMMDDTHHMMSSZ` value, parsed and checked against the export execution interval. All events in a snapshot share the stamp. |
| All-day dates / exclusive DTEND | FIXED at upper boundary; ordinary dates PASS | Tests cover leap day, non-leap century, month/year rollover, DST calendar dates and year 0099. The old `9999-12-31` event emitted invalid `DTEND;VALUE=DATE:+01000001`. It now omits DTEND/DURATION, retaining the RFC one-day default. Ordinary next-day ends remain unchanged. |
| Planning-window selection and dates | PASS for valid input; invalid input FIXED | A valid strictly earlier `opensAt` produces a separate one-day event. Equal/later/missing/invalid windows are excluded. Completed/dateless/invalid-due actions produce no windows. Extras never emit windows, even if plan-shaped fields are supplied. Existing planning-preference text and sources remain unchanged. |
| Invalid/missing due and extra dates | FIXED | Canonical date shape plus ISO round-trip validation now prevents exceptions and normalized impossible dates. Sixteen inputs cover null/undefined/empty, impossible days/months, noncanonical formats, timestamp, whitespace, injected CRLF and extended year. Invalid entries are omitted without suppressing valid siblings or reserving their UIDs. No rule/date calculation was changed. |
| VALARM ACTION/TRIGGER/DESCRIPTION | PASS structurally | Exactly one `ACTION:DISPLAY`, relative START trigger and escaped description per alarm. Due/extra triggers remain `-P6DT15H` and `PT9H`; windows use `PT9H`. Parent DTSTART is present, no repeat pair is emitted. Client timing/delivery remains unverified. |
| Duplicate events | PASS | Existing and new tests verify first occurrence wins per UID across plans/extras. Distinct actions on the same day remain distinct. |
| Empty/completed/dateless-only plans | PASS selection; UNVERIFIED conformance — confirmed defect remains | Zero invented events or alarms; valid extras still export. With no surviving events, output is a header-only VCALENDAR. RFC §3.6 requires at least one component. This is not reported as a valid RFC object. |
| Real Apple/Google import | UNVERIFIED | No client import or live calendar test was performed. Local serialization tests do not establish interoperability or notification delivery. |

## Fix proof

After finalizing the tests, temporarily replaced **only** `lib/calendar.ts` with `git show HEAD:lib/calendar.ts`, ran `node --test tests/calendar-rfc.test.mjs`, then restored the fixed bytes in a `finally` block. Result: **6 pass / 6 fail, exit 1**. The failures were:

- TEXT round-trip: `only CRLF delimiters` fails on the surviving bare CR.
- Final four-digit date: invalid DTEND remains present.
- Invalid due dates: `RangeError: Invalid time value`.
- Invalid extra dates: `Cannot read properties of null (reading 'replace')`.
- Invalid windows: `2027-02-29` incorrectly emits a window.
- Invalid first duplicate: old DTSTART is `20270229` instead of the later valid occurrence's `20280301`.

Direct old-output evidence additionally showed `2028-02-30` serialized as `DTSTART;VALUE=DATE:20280230` followed by `DTEND;VALUE=DATE:20280302`, and `9999-12-31` serialized with `DTEND;VALUE=DATE:+01000001`. These are serialization defects, not changes to immigration date rules.

## Remaining defects and scope boundary

Cross-person reproduction used the real `buildPlan` and `extensionCalendarEvents` functions with synthetic profiles `audit-person-a` and `audit-person-b`, both VISITOR with I-94 date `2028-03-01`. Both exports contain these same UIDs:

```text
visitor-i94-end%3A2028-03-01@immigrantos
i539-recommended-file-by%3A2028-01-16@immigrantos
i539-deadline%3A2028-03-01@immigrantos
```

A proper correction needs stable profile identity passed through both export callers, a collision-safe UID namespace, and updates to the exact UID expectations in `tests/agent-mcp.test.mjs`. The no-UI/write whitelist prevents completing that path here. A scope clarification was requested; no expansion was assumed. Random per-export IDs would lose stability and are not a substitute.

Empty output is exactly the four existing header lines plus `END:VCALENDAR`, with CRLF terminators. Fixing this properly requires an explicit no-export result handled by web and MCP callers, rather than an unhandled exception, an empty downloaded file, or a fabricated calendar component. The current return contract and caller behavior are preserved within this bounded patch. These two defects need a separately authorized caller/integration change.

## Validation

- `node --test tests/calendar-rfc.test.mjs tests/calendar.test.mjs tests/extension-calendar.test.mjs`: **22/22 pass**, exit 0, no skips or TODO tests (12 new + 10 existing).
- `npx tsc --noEmit`: **exit 0**.
- `git diff --check`: **exit 0**.
- `npm test`: **exit 1 during the build prerequisite; the full test runner never started**. Exact sandbox error:

```text
Error: EPERM: operation not permitted, open '/Users/chao/Projects/immigrant-os-ics/node_modules/.vite-temp/vite.config.ts.timestamp-1797104700333-631771abeca74.mjs'
```

  `node_modules` is an existing symlink to `/Users/chao/Projects/immigrant-os/node_modules`, outside this task's writable root. No symlink/dependency workaround or permission bypass was attempted. This is not the historical Miniflare listener failure and is not a full-suite pass; rerun `npm test` with a writable dependency cache.
- `npm ci` was **not run** because this task explicitly forbids package installs. Existing dependencies were used; no dependency or lockfile change.

## Exact files changed

1. `lib/calendar.ts` — bare-CR escaping, serialization-only date validation, and upper DATE boundary handling.
2. `tests/calendar-rfc.test.mjs` — new bounded RFC/output regression checks; no external parser dependency.
3. `docs/ics-rfc-audit-2026-12-12.md` — this audit.
4. `docs/project_state.md` — one concise completion line, assignment cleared.

No UI/CSS/auth/rules/official-source content edits; no commit, push, merge, deployment, audience change, package installation, production access, or external messages/publication. Real Apple/Google import remains unverified.

ICS-RFC-DONE
