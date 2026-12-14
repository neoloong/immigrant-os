# Internal store preparation — December 12, 2026 (updated December 14, 2026)

This is preparation for operator review, not a submission or assurance of acceptance. No console, authenticated production data, signing secret, tester invitation, paid service or store record was accessed. Public deletion/support/privacy pages were checked by unauthenticated GET. The app remains free; do not add advertising or user-count claims. “Open beta” describes the current website access model only — it is **not** Play closed testing, and the two must not be used interchangeably.

- [Privacy labels and Data safety draft](privacy-data-safety.md)
- [Synthetic screenshot plan](screenshots.md)
- [Android build summary](android-internal.md)
- [Signing and custody](android-signing.md)
- [Play English listing](play-listing.md)
- [Closed test plan](closed-test-plan.md)
- [Play Console checklist](play-console-checklist.md)
- [Reviewer path decision and next steps](../app-review-demo-path.md)
- [Local notification implementation and device checks](../native-notifications.md)
- [Deletion scope, failure handling and recovery](../account-deletion.md)

## Submission risks and operator decisions

Apple decides whether the app offers enough utility under 4.2. Local reminders do not guarantee acceptance of a remote website shell. Immigration records and uploads may be sensitive; 5.1.1(ix)'s legal-entity expectation makes individual-developer submission a material unresolved risk. The operator must decide the submitting entity and, if needed, seek review guidance; this task makes no legal classification. [Apple review guidelines](https://developer.apple.com/app-store/review/guidelines/)

The account-deletion code follows the in-app entry plus confirmation design, but actual delivery, recovery and a new shell still require acceptance testing. The public `/delete-account`, `/support` and `/privacy` pages returned HTTP 200 in this preparation; authenticated end-to-end acceptance remains pending. [Apple deletion guidance](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion), [Google deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111)

No working reviewer account or built-in demo exists yet. The operator must arrange private review access or obtain prior Apple approval for a suitable demo mode. See the reviewer design rather than submitting placeholder credentials.

Play phone verification was completed by the owner personally on 2026-12-12 22:37 PT (both numbers verified); Create app is unlocked and the apps list is empty; the appeal was cancelled. This preparation did not access the console. For personal accounts created after November 13, 2023, the cited production-access process includes at least 12 testers opted into a closed test continuously for 14 days, followed by an application for production access. Internal testing alone does not satisfy it. Whether this account falls in that category must be checked by the operator. [Google testing requirements](https://support.google.com/googleplay/android-developer/answer/14151465)

Only the operator can authorize release/migrations and audience decisions, choose the submitting entity, arrange private reviewer access, confirm iPad support, approve final privacy declarations after analytics verification, and handle signing and tester arrangements. None was requested or performed here.
