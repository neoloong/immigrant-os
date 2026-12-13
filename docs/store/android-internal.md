# Android internal-only preparation — December 12, 2026

No Play Console access, account verification, key generation, signing, AAB build, upload or release occurred. The reported console gate has not been checked. The existing Android scaffold and the locally synced notification plugin are not evidence of Play readiness.

Prepared without console access: shared account-deletion/support pages and tests; data-safety draft; synthetic screenshot scenario; asset-size checklist; native Gradle/plugin registration from `npx cap sync`. Remote URL and the sole navigation host remain unchanged. Notification scheduling explicitly chooses inexact alarms. The notification plugin declares `SCHEDULE_EXACT_ALARM`, so the app manifest now removes that permission with `tools:node="remove"`. The expected remaining permissions from the app and notification plugin are `INTERNET`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED` and `WAKE_LOCK`; inspect the final merged release manifest before any upload. No merged release artifact was built here.

Next steps requiring an authorized operator environment:

1. Inspect the actual Play verification/account gate and identify the developer account type. Do not buy another account or assume the gate is cleared.
2. Choose the package identity and Play App Signing arrangement, including custody/backups of the separate upload key. Decide who owns recovery. Generate keys and configure secrets only with explicit authorization, outside this repository. [Google app signing](https://support.google.com/googleplay/android-developer/answer/9842756)
3. Verify current SDK/target API requirements and the existing Gradle/JDK toolchain locally. Build and test the authorized release AAB; none exists from this task. Do not commit keystores, passwords, signing properties, local SDK paths or build output.
4. Prepare the 512 × 512 icon, 1024 × 500 feature graphic, genuine phone screenshots, support/privacy/deletion URLs, content rating, reviewer access and reconciled Data safety form.
5. Complete the verification gate before arranging an internal release. The operator selects testers and obtains their consent; no one was contacted. Internal testing is not the closed-test production-access requirement. Where applicable, at least 12 opted-in closed testers for 14 continuous days and Google's production-access review remain necessary. [Google testing requirements](https://support.google.com/googleplay/android-developer/answer/14151465)

Re-check all store requirements at the actual submission date. This document grants no release, signing or spending authorization.
