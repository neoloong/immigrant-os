# Self-service account deletion — December 12, 2026

Implemented locally, not deployed. `/delete-account` and `/support` are public static pages. The former links to existing sign-in and gives exact Settings steps; branded sign-in returns to `/`, with no new return URL parameter. Settings is available even before profile creation.

## Authorization and confirmation

`POST /api/account-deletion/code` and `POST /api/account-deletion` require the signed, database-backed browser session. Dispatch headers alone and MCP bearer tokens cannot delete an account. The owner comes only from that session. Extra fields (including owner/email) are rejected. The Worker keeps its existing Access gate; deployment must preserve the audience and existing auth configuration.

Deletion uses its own `account_deletion_codes` table, HMAC namespace and email wording. Codes expire after ten minutes, allow five atomic verification attempts, and are bound to the requesting session. Database-backed limits allow five sends in fifteen minutes and require a minute between sends; failed mail delivery invalidates the code without resetting the throttle. A code never authenticates a sign-in. The final request also requires the exact word `DELETE`. JSON-only requests use the existing branded-login origin check (including its same-origin fetch-metadata handling for `Origin: null`). No code, token, email address or internal exception is logged by this feature.

## Scope inventory

| Table | Removal predicate and scope |
| --- | --- |
| profiles | owner: every family member, including primary and dates |
| documents | owner: every metadata row, including legacy empty profile IDs |
| tracked_cases | owner: every saved case |
| case_status_events | owner: all history, including orphaned case events |
| completed_actions | owner: all task records, including stale keys |
| sessions | owner: all sessions, not just the current browser |
| agent_tokens | owner: active, expired and revoked tokens |
| login_codes | email: all sign-in verification records |
| waitlist | email: beta registration regardless of status |
| assistant_usage | owner: daily counts; anonymous `*global*` totals are retained |
| account_deletion_codes | owner: deletion challenge, attempts and send counters |
| document_uploads | owner: upload markers; deletion refuses while one exists |

R2: list every page under `SHA256(owner) + '/'`, merge keys with all owner document metadata, and delete each object. This catches orphaned uploads left without a database row. Already absent objects are harmless. An unexpected key outside that prefix fails closed rather than risking another account's file. No other R2 object-key format is written by current code.

## Failure and concurrent work

R2 cleanup finishes before a single transactional D1 batch removes the account. A list/delete failure or database failure returns an error, keeps database records and sessions, and does not clear cookies. Some objects can already be gone; copy says so. Retry repeats the idempotent storage sweep. Ordinary failures release the deletion claim. Success clears the session and email-prefill cookies; old sessions and agent tokens no longer resolve.

A database-backed busy claim serializes deletion confirmations. Session and MCP requests capture their original credential in request-local AsyncLocalStorage. Every D1 mutation rechecks that exact credential and the deletion claim inside the same batch transaction. Thus a delayed write cannot resurrect data after its session/token is removed. Uploads register a durable marker before R2 put; the claim atomically refuses when a marker exists. The claim also prevents new upload markers. No global in-memory lock is used.

A Worker terminated mid-operation or a database outage during claim release can leave a busy claim or upload marker. This is deliberately fail-closed, not a success. There is no timed lock takeover: a slow R2 put could otherwise outlive the takeover and recreate an object. The user sees retry/support guidance. **Before deployment, the operator needs a recovery procedure and access to request execution evidence**: confirm the original request has ended, reconcile the recorded object key and document metadata, then remove only that completed upload marker or release only that abandoned deletion claim. Never release a live operation or log its personal data. This task did not inspect or repair production state.

Fresh independent registration/sign-in requests remain separate account-creation actions; the UI asks users to close other tabs and finish uploads. The app cannot delete an upstream identity-provider account, external copies, or backups through this endpoint.

## Boundaries and release checks

Browser drafts/localStorage, downloads, calendar imports and connected-AI copies require separate cleanup. No backup retention or erasure timetable is asserted. Privacy retains its December 12, 2026 effective date.

Migration `0011_account_deletion.sql` and matching lazy initialization create two tables. No remote migrations ran. Deploy schema and Worker together only after operator authorization. Validate actual mail delivery, two synthetic accounts, physical-device Settings, interrupted-operation recovery and existing auth mode before release. Credentials and real records are unnecessary for the local suite.
