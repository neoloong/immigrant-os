# Internal store preparation — December 12, 2026

This is preparation for operator review, not a submission or assurance of acceptance. No console, production data, signing secret, tester invitation, paid service or store record was accessed. The app remains free open beta; do not add advertising or user-count claims.

- [Privacy labels and Data safety draft](privacy-data-safety.md)
- [Synthetic screenshot plan](screenshots.md)
- [Android internal-only preparation](android-internal.md)
- [Reviewer path decision and next steps](../app-review-demo-path.md)
- [Local notification implementation and device checks](../native-notifications.md)
- [Deletion scope, failure handling and recovery](../account-deletion.md)

## Submission risks and operator decisions

Apple decides whether the app offers enough utility under 4.2. Local reminders do not guarantee acceptance of a remote website shell. Immigration records and uploads may be sensitive; 5.1.1(ix)'s legal-entity expectation makes individual-developer submission a material unresolved risk. The operator must decide the submitting entity and, if needed, seek review guidance; this task makes no legal classification. [Apple review guidelines](https://developer.apple.com/app-store/review/guidelines/)

The account-deletion code follows the in-app entry plus confirmation design, but actual delivery, recovery and a new shell still require acceptance testing. A public web deletion resource is prepared at `/delete-account`; it is not live from this branch. [Apple deletion guidance](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion), [Google deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111)

No working reviewer account or built-in demo exists yet. The operator must arrange private review access or obtain prior Apple approval for a suitable demo mode. See the reviewer design rather than submitting placeholder credentials.

Google identity/account verification and the existing console gate remain unknown. For personal accounts created after November 13, 2023, the cited production-access process includes at least 12 testers opted into a closed test continuously for 14 days, followed by an application for production access. Internal testing alone does not satisfy it. Whether this account falls in that category must be checked by the operator. [Google testing requirements](https://support.google.com/googleplay/android-developer/answer/14151465)

Only the operator can authorize release/migrations and audience decisions, choose the submitting entity, arrange private reviewer access, confirm iPad support, approve final privacy declarations after analytics verification, and handle Play verification, signing and tester arrangements. None was requested or performed here.
