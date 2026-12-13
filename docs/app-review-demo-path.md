# Reviewer access and synthetic demo design — December 12, 2026

## Decision in this round

No demo route, reviewer credential mechanism or authentication exception was added. The safe next implementation is a separate read-only synthetic preview, followed by an operator-provisioned account when reviewers need to exercise writes. A preview alone is not claimed to satisfy review access.

The actual app has one large client entry (`app/page.tsx`). Home, Plan, Cases, Documents, family switching, setup and editing share authenticated loading and mutation handlers. Settings mounts token creation and now deletion/reminder controls. A query parameter that swaps only the initial records would still leave live fetch/write paths. Rendering a separate imitation of those views would be misleading about core functionality. Extracting the reusable display layer and testing the no-network contract is a distinct change; this round keeps the account-deletion review surface bounded.

## Chosen next design: public synthetic preview

1. Extract display components and an explicit read-only data interface from the existing views. Keep production loaders and mutation handlers in their authenticated container.
2. Build a separate `/demo` entry with bundled, fixed synthetic fixtures. No cookies, server identity, D1/R2 access, query-supplied owners or imports of token/deletion services. Set a CSP that disallows network requests; official-source links can navigate deliberately in a separate browser context.
3. Display “Synthetic example · Read only” throughout. Show Home, a sourced action plan, family switching, saved cases/status history, document metadata and an explanation of Settings connections. Do not generate a token, request notification permission, upload, send email or save anything. Use inert explanations for unavailable operations, not fake success messages.
4. Test all navigation and controls with a network trap, including reload/deep links. Assert zero API/auth/MCP traffic and that no real user state is read even when a signed-in user opens the demo. Verify every field is synthetic and that no real receipt or document can enter it.
5. Ask Apple whether this limited preview is acceptable for the intended review, or extend an isolated sandbox to expose all required features. A read-only preview cannot demonstrate deletion, uploading or token use fully. Keep a real synthetic reviewer account plan available.

The local fixture script in `scripts/store-synthetic-fixture.mjs` is preparation only, not a deployed demo or a login mechanism.

## Alternative: controlled reviewer account

Use the existing email-code sign-in without adding passwords or reusable codes. The operator must provision a dedicated mailbox/account containing only synthetic records and arrange secure reviewer access to incoming one-time codes through the store's private review instructions. The current app has no reviewer-password support, so simply supplying an email address is insufficient. Do not put mailbox credentials, email codes, session cookies, tokens or a master bypass into this repository or public copy.

If a controlled mailbox is not workable for reviewers, scope a dedicated, expiring credential flow with secret storage, rate limits, revocation and an isolated synthetic owner; obtain operator approval before provisioning it. Do not whitelist a guessable email, query value or code as authentication. Prepare a replacement account if reviewers exercise account deletion. Keep real family data completely outside reviewer access.

## Draft reviewer notes (not submitted)

“Immigrant OS organizes records users enter. Case status is manual; the built-in assistant uses fixed responses. There is no live USCIS synchronization. Account deletion is under Settings and requires a fresh email code plus typed confirmation. Supported new native builds offer opt-in local date reminders. Review access must be supplied privately before submission. No built-in demo is included in this build.”

Only amend the final two sentences when an actual reviewer path is provisioned and tested. Apple permits a demo-mode alternative with prior approval and expects full functionality; this design is not an approval. [Apple review guidelines, 2.1](https://developer.apple.com/app-store/review/guidelines/#app-completeness)

## Operator approvals and residual risks

The operator decides the mailbox/account arrangement, any production provisioning and the private submission instructions. A demo-mode exception requires Apple's prior agreement. Google also needs a workable app-access path; no reviewer access is currently verified. A read-only preview remains useful for cautious prospective users but leaves write operations unreviewable. Do not submit an inaccessible app or claim that this document is a finished reviewer path.
