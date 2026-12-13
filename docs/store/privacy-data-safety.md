# App Privacy / Data safety draft — December 12, 2026

Candidate mappings for the actual code in this branch, **not completed store forms**. Records sent to the app's server count as collection even if the app merely organizes them. Optional features do not automatically qualify for omission from disclosures. Classifications and provider exceptions need operator confirmation against the shipped app. [Apple privacy definitions](https://developer.apple.com/app-store/app-privacy-details/), [Google Data safety guidance](https://support.google.com/googleplay/android-developer/answer/10787469)

## Storage-to-declaration inventory

All owner/email-scoped server data is linked to an account. Primary purposes are app functionality and account management/security. The default in-product assistant is deterministic; no paid LLM was enabled. This task did not inspect the live runtime or any real records.

| Table / location | Fields and candidate Apple categories | Candidate Google categories | Collection / optionality / purpose |
| --- | --- | --- | --- |
| profiles | Nickname and family relationship; entered status/admission class and dates. Name, Other User Content/Other Data; assess Sensitive Info treatment | Name, Other personal info; assess government/immigration identifiers if content requires | Server, linked; profile choices are needed for personalized views, names/dates optional; functionality |
| documents | Filename, type, size, case link, object key and timestamp. Other User Content; Photos/Videos for uploaded images | Files and docs; Photos where applicable | Server, linked; optional uploads; functionality |
| R2 objects | User PDF/JPEG/PNG contents, potentially identity or other sensitive material. Evaluate actual supported content categories, not only filenames | Files/docs, photos, and sensitive personal categories represented in uploaded contents | Server, linked via metadata/hash prefix; optional; functionality |
| tracked_cases | Receipt, form, category, label, filed date, saved status/source and checked timestamp. User ID/Other User Content; assess Sensitive Info | User IDs / Other personal info | Server, linked; optional; functionality |
| case_status_events | Status text, source, case/profile IDs and timestamp. Other User Content | Other personal info / App interactions | Server, linked; optional with case tracking; functionality |
| completed_actions | Profile and action key, completion time. Product Interaction/Other User Content | App interactions | Server, linked; optional; functionality |
| sessions | Owner email, random session ID, creation/expiry. Email Address, User ID | Email address, User IDs | Server, linked; needed for sign-in; account management/security |
| login_codes | Email, keyed code hash, attempts, creation/expiry. Email Address, User ID/security records | Email address, User IDs | Server, linked; needed for email sign-in; account management/security |
| waitlist | Registration email, optional name/note, status and timestamps. Email Address, Name, Other User Content | Email address, Name, Other personal info | Server, linked by email; registration email required, other fields optional; account management |
| agent_tokens | Owner, token hash, label, permissions, expiry/revocation/last-used. User ID, Product Interaction/Other User Content | User IDs, App interactions | Server, linked; optional connection; functionality/security |
| assistant_usage | Owner/day/count/update; unlinked aggregate `*global*` row. Product Interaction | App interactions | Server counters used only if paid LLM is enabled; not enabled by this branch; verify live configuration before declaring absence |
| account_deletion_codes (new) | Owner, keyed code/session hashes, attempt/send counters, expiry, busy flag and claim timestamp. Email Address, User ID/security records | Email address, User IDs | Server, linked; on deletion request; account management/security |
| document_uploads (new) | Owner, upload ID, R2 key and creation timestamp until operation finishes or account deletion sweeps an expired marker. Email Address/User ID, Other User Content metadata | Email address/User IDs, Files/docs metadata | Server, linked; optional upload safety; functionality/security |
| Browser localStorage | Previous statement drafts and UI preferences; may contain sensitive text | Assess personal/user content if transmitted; local-only storage alone is not server collection | Legacy drafts remain local; server deletion does not erase them; inspect older browser copies separately |
| Local notifications (new) | Generic text, notification ID and timestamp on device; no name, email, case number, profile ID or document label | No additional off-device collection by this module | Optional; OS-local scheduling from already-loaded records; no push token/server or notification analytics |
| Synthetic demo | None shipped | None shipped | No demo route, demo accounts or demo collection implemented |

The candidate categories above are deliberately conditional where arbitrary uploads or free text can contain several types of personal data. Do not declare that immigration information is harmless because a store's category name is broad.

## Android permission inventory

Source manifests declare app `INTERNET` (remote HTTPS shell) and plugin `POST_NOTIFICATIONS` (optional notification permission), `RECEIVE_BOOT_COMPLETED` (restore local schedules after reboot) and `WAKE_LOCK` (notification delivery support). These permissions are expected to remain in the merged app. The plugin also declares `SCHEDULE_EXACT_ALARM`; the app explicitly removes it with `tools:node="remove"` and uses inexact scheduling. Permission declarations alone do not prove additional off-device collection or finalize a Data safety answer. The local release merged manifest was inspected in this preparation: those four Android permissions remain, plus AndroidX’s signature-only `com.neoloong.immigrantos.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`. `SCHEDULE_EXACT_ALARM` is absent. Device behavior still needs acceptance; no console check occurred.

## Providers and unresolved items

Cloudflare hosts D1/R2 and the Worker. Resend handles sign-in and deletion email delivery (recipient email and one-time code/email content). A user may explicitly connect an AI provider; that provider receives permitted profile/case/task/document-metadata records through MCP. Token revocation prevents future calls, not downstream retention. Determine each store's service-provider or user-initiated transfer exception from actual contracts and behavior; do not automatically mark “not shared.” No sale of data is implemented.

Cloudflare Web Analytics is injected. Public-page CSP blocks scripts; signed-in behavior remains unverified. **Analytics, tracking and linked/unlinked usage declarations are unresolved.** Audit signed-in web and native network traffic, beacon fields, IP/device handling and provider settings before submitting either form. Do not select “no data collected,” “no analytics” or “no tracking” from this draft. Provider logs, backups and any independent email retention also need operator verification.

The remote shell uses HTTPS; no end-to-end encryption is provided. Verify all shipped transfer paths before certifying a store encryption-in-transit response. No new location, contacts, advertising-ID, camera, microphone or push-token collection was added. Uploads use the existing file picker. Do not infer absence of all OS/hosting diagnostics from the absence of an app analytics dependency.

## Deletion responses to prepare

Deletion is implemented in Settings → Delete account, requiring a fresh email deletion code and typed DELETE. The dispatcher reports production deployment. Unauthenticated curl GETs at 2026-12-13 06:40:15 UTC (December 12 Pacific) returned HTTP 200 for `https://immigrantos.com/delete-account`, `https://immigrantos.com/privacy` and `https://immigrantos.com/support`; the response bodies describe the live deletion steps. An initial Python urllib GET to deletion received 403. No authenticated deletion or mail delivery was exercised; public page availability does not prove end-to-end deletion.

Successful deletion removes the requesting account's active server records listed above and every object in its owner prefix, including beta registration, all family members, sessions and tokens. Anonymous aggregate usage totals remain. Storage errors return an honest error; metadata/sessions stay available for retry. The new operational tables are deleted too after success. See [deletion implementation](../account-deletion.md).

No button can erase copies already downloaded, imported into calendars, held in other browsers/devices, received by connected AI providers, or retained in backups. Current-device notification cleanup is attempted only after confirmed server deletion; other devices need separate cleanup. There is no promised backup-erasure or retention timetable. The operator must decide and document actual backup/provider handling before a final declaration, without inventing a duration.

## Play form candidates — current source, not submission-ready

Collected: **yes**. For all server categories below, storage is persistent rather than solely ephemeral processing. HTTPS is configured for the shell and server calls; candidate encryption-in-transit answer is **yes, pending all-provider/network verification**. No end-to-end encryption claim. Deletion-request availability: **yes**, in-app and at the public URL above, subject to the documented external-copy/backup limitations. The global encryption response and final sharing/category answers remain blocked by the signed-in beacon audit and provider verification. [Play definitions](https://support.google.com/googleplay/android-developer/answer/10787469).

| Play category | Collected / optional | Shared candidate | Purposes | Transit / deletion |
| --- | --- | --- | --- | --- |
| Email address | Yes; required for account sign-in | Cloudflare/Resend provider processing; exemption must be verified | Account management, security/fraud prevention | HTTPS candidate; account deletion covers app records, provider copies unresolved |
| User IDs | Yes; required sessions, optional case IDs/agent tokens | Cloudflare; optional AI transfers; exceptions conditional | Account management, app functionality, security | HTTPS candidate; account deletion/revoke tokens, downstream copies separate |
| Name | Yes; optional nickname/registration name | Cloudflare; optional AI | App functionality, account management | HTTPS candidate; account deletion |
| Other personal info | Yes; profile/status/relationship/date choices for personalized use; dates/case details optional | Cloudflare; optional AI | App functionality | HTTPS candidate; account deletion |
| Files and docs | Yes; optional PDF/image uploads and metadata | Cloudflare; AI gets permitted metadata, not file bytes through current MCP tools | App functionality | HTTPS candidate; file or account deletion; failed/stalled upload reconciliation limits documented |
| Photos | Yes when voluntarily uploaded; optional | Cloudflare; actual file contents are not returned by current MCP | App functionality | HTTPS candidate; file/account deletion |
| Other user-generated content | Yes; optional free text/labels/registration note | Cloudflare; optional AI where fields exposed | App functionality, account management | HTTPS candidate; account deletion |
| App interactions | Yes; optional task completion/history/token use; security counters required with relevant actions | Cloudflare; optional AI for exposed tasks; beacon unresolved | App functionality, security; analytics only if audit confirms | HTTPS candidate; linked records deleted; anonymous aggregate usage may remain |
| Device or other IDs, diagnostics, approximate location | Unresolved provider/beacon behavior, not an app feature claim | Unresolved | Audit hosting logs/beacon fields and purposes | Do not certify absence or retention before audit |
| Other sensitive categories inside uploads | Conditional on actual supported content and Play definitions | Cloudflare processor assessment | User-directed storage | Inventory government identifiers and any financial/health material; do not assume “files” exhausts disclosures |

“Shared candidate” is deliberately not a final yes/no. Cloudflare hosting and Resend delivery may fit the service-provider exception only if actual terms and use qualify. User-connected AI may fit a clear user-initiated transfer exception only where the user reasonably expects that specific transfer; otherwise disclose sharing for the affected categories. Family data also requires the user's authority/consent. Audit Web Analytics independently from Cloudflare storage: the hosting exception does not settle analytics. Paid LLM remains off per dispatcher and code defaults; enabling it requires a new inventory/form review. No invented provider-log, email or backup retention period is supplied.
