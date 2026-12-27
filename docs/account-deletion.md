# Self-service account deletion — December 12, 2026

Implemented locally, not deployed. `/delete-account` and `/support` are public static pages. The former links to existing sign-in and gives exact Settings steps; branded sign-in returns to `/`, with no new return URL parameter. Settings is available even before profile creation.

## Authorization and confirmation

`POST /api/account-deletion/code` and `POST /api/account-deletion` require the signed, database-backed browser session. Dispatch headers alone and MCP bearer tokens cannot delete an account. The owner comes only from that session. Extra fields (including owner/email) are rejected. The Worker keeps its existing Access gate; deployment must preserve the audience and existing auth configuration.

Deletion uses its own `account_deletion_codes` table, HMAC namespace and email wording. Codes expire after ten minutes, allow five atomic verification attempts, and are bound to the requesting session. Database-backed limits allow five sends in fifteen minutes and require a minute between sends; failed mail delivery invalidates the code without resetting the throttle. A code never authenticates a sign-in. The final request also requires the exact word `DELETE`. JSON-only requests use the existing branded-login origin check (including its same-origin fetch-metadata handling for `Origin: null`). No code, token, email address or raw exception message is logged by this feature.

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
| document_uploads | owner: upload markers; deletion refuses while an unexpired marker exists |

R2: list every page under `SHA256(owner) + '/'`, merge keys with all owner document metadata, and delete keys in batches of at most 1000. This catches orphaned uploads left without a database row. Already absent objects are harmless. An unexpected key outside that prefix fails closed rather than risking another account's file. No other R2 object-key format is written by current code.

## Confirmation email (added December 27, 2026)

After the final D1 transaction commits, the Worker sends one confirmation to the deleted account's own sign-in address: completion time in UTC, the shared deletion scope list, that it cannot be undone, and `/support`. The address comes from the session that authorized the deletion; the primary profile nickname is read before erasure for the greeting. No request field or separate route can trigger or redirect it. The send runs in `waitUntil`, so it neither delays nor changes the deletion response.

There is one attempt and no automatic retry. A failure writes `account_deletion_confirmation_mail_failed completed_at=<ISO time> reason=<status or error type>` to the Worker error log, deliberately without the address or name, since retaining them would keep data the user just deleted. If the Worker is terminated mid-send, neither the email nor the log line is guaranteed. `wrangler.jsonc` does not enable persisted Workers Logs, so check the live retention setting before relying on this trace.

## Failure and concurrent work

R2 cleanup finishes before a single transactional D1 batch removes the account. A list/delete failure or database failure returns an error, keeps database records and sessions, and does not clear cookies. Some objects can already be gone; copy says so. Retry repeats the idempotent storage sweep. Ordinary failures release the deletion claim. Success clears the session and email-prefill cookies; old sessions and agent tokens no longer resolve.

A database-backed busy claim with an ISO UTC `claimed_at` timestamp serializes deletion confirmations. The lease expires after ten minutes. Stale claims permit ordinary writes, a rate-limited new code, or a retry with a still-valid code; code expiry, session binding and attempt/send limits remain enforced. Session and MCP requests capture their original credential in request-local AsyncLocalStorage. Every D1 mutation rechecks that exact credential and the deletion claim inside the same batch transaction. Thus a delayed write cannot resurrect data after its session/token is removed. Uploads register a durable marker before R2 put; the claim atomically refuses when a marker with an ISO UTC `created_at` within the last fifteen minutes exists. The upload metadata transaction also checks marker freshness; an expired upload that resumes is rejected and its object cleanup is attempted. The claim also prevents new upload markers. No global in-memory lock is used.

A terminated Worker or failed marker/claim release no longer blocks the account indefinitely when its timestamp is present. Deletion sweeps the whole owner R2 prefix, including objects behind expired markers. Each deletion invocation rechecks its exact claim and lease before every storage call and in the final D1 transaction; release matches the exact claim timestamp so an old invocation cannot clear a replacement claim. A missing claim timestamp fails closed as malformed state. Saved uploads still return success if marker housekeeping fails; the marker then ages out for deletion.

D1 and R2 are not one transaction. A storage operation already in flight cannot be cancelled by the D1 fence. In particular, a put stalled beyond fifteen minutes could finish after a deletion sweep; the resumed handler attempts object cleanup, but if it is killed or cleanup fails an orphan can remain. Expiry is recovery for abandoned requests, not a guarantee of atomic cross-service erasure. Operator acceptance must exercise interruption and reconciliation before release. This task did not inspect or repair production state.

Fresh independent registration/sign-in requests remain separate account-creation actions; the UI asks users to close other tabs and finish uploads. The app cannot delete an upstream identity-provider account, external copies, or backups through this endpoint.

## Boundaries and release checks

Browser drafts/localStorage, downloads, calendar imports and connected-AI copies require separate cleanup. No backup retention or erasure timetable is asserted. Privacy retains its December 12, 2026 effective date.

Migration `0011_account_deletion.sql` and matching schema/lazy initialization create two tables, including `claimed_at` and required upload `created_at`. This edit assumes 0011 has not been applied anywhere, as specified for the fix round. Existing disposable local databases made from the earlier 0011 must be recreated; an unexpected applied database needs a separately reviewed additive migration, not a claim that `CREATE TABLE IF NOT EXISTS` upgrades columns. No remote migrations ran. Deploy schema and Worker together only after operator authorization. Validate actual mail delivery, two synthetic accounts, physical-device Settings, interrupted-operation recovery and existing auth mode before release. Credentials and real records are unnecessary for the local suite.
