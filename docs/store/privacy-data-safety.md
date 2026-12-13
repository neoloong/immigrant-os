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

Source manifests declare app `INTERNET` (remote HTTPS shell) and plugin `POST_NOTIFICATIONS` (optional notification permission), `RECEIVE_BOOT_COMPLETED` (restore local schedules after reboot) and `WAKE_LOCK` (notification delivery support). These permissions are expected to remain in the merged app. The plugin also declares `SCHEDULE_EXACT_ALARM`; the app explicitly removes it with `tools:node="remove"` and uses inexact scheduling. Permission declarations alone do not prove additional off-device collection or finalize a Data safety answer. Inspect the actual merged release manifest and device behavior before submission; no Android build or console check occurred here.

## Providers and unresolved items

Cloudflare hosts D1/R2 and the Worker. Resend handles sign-in and deletion email delivery (recipient email and one-time code/email content). A user may explicitly connect an AI provider; that provider receives permitted profile/case/task/document-metadata records through MCP. Token revocation prevents future calls, not downstream retention. Determine each store's service-provider or user-initiated transfer exception from actual contracts and behavior; do not automatically mark “not shared.” No sale of data is implemented.

Cloudflare Web Analytics is injected. Public-page CSP blocks scripts; signed-in behavior remains unverified. **Analytics, tracking and linked/unlinked usage declarations are unresolved.** Audit signed-in web and native network traffic, beacon fields, IP/device handling and provider settings before submitting either form. Do not select “no data collected,” “no analytics” or “no tracking” from this draft. Provider logs, backups and any independent email retention also need operator verification.

The remote shell uses HTTPS; no end-to-end encryption is provided. Verify all shipped transfer paths before certifying a store encryption-in-transit response. No new location, contacts, advertising-ID, camera, microphone or push-token collection was added. Uploads use the existing file picker. Do not infer absence of all OS/hosting diagnostics from the absence of an app analytics dependency.

## Deletion responses to prepare

After authorized deployment and acceptance testing, the intended entry is Settings → Delete account, requiring a fresh email deletion code and typed DELETE. Intended web resource: `https://immigrantos.com/delete-account`; privacy: `https://immigrantos.com/privacy`; support: `https://immigrantos.com/support`. None was remotely checked in this task.

Deletion removes every account's active server record listed above and every object in its owner prefix, including beta registration, all family members, sessions and tokens. Anonymous aggregate usage totals remain. Storage errors return an honest error; metadata/sessions stay available for retry. The new operational tables are deleted too after success. See [deletion implementation](../account-deletion.md).

No button can erase copies already downloaded, imported into calendars, held in other browsers/devices, received by connected AI providers, or retained in backups. Current-device notification cleanup is attempted only after confirmed server deletion; other devices need separate cleanup. There is no promised backup-erasure or retention timetable. The operator must decide and document actual backup/provider handling before a final declaration, without inventing a duration.
