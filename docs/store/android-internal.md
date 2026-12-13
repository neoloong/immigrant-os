# Android internal preparation — December 12, 2026

Local unsigned release build completed; see [full evidence](../../ANDROID-LEAD-REPORT.md). Package `com.neoloong.immigrantos`, versionCode 1, versionName 1.0, min SDK 24, compile/target SDK 36, Capacitor 8.6.0 remote shell at `https://immigrantos.com`.

Merged release manifest contains INTERNET, POST_NOTIFICATIONS, RECEIVE_BOOT_COMPLETED, WAKE_LOCK and the AndroidX app-specific signature permission DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION. SCHEDULE_EXACT_ALARM is absent. Reminders are inexact. Android cloud backup and device-to-device transfer are disabled across API 24–36 (`android:allowBackup="false"`, `android:fullBackupContent="false"`, `android:dataExtractionRules="@xml/data_extraction_rules"`). No signed build, device acceptance or Play upload occurred.

Target 36 matches the currently published phone target requirement; recheck at submission. [Android target API guidance](https://developer.android.com/google/play/requirements/target-sdk).

Prepared: [secret-free signing config/custody](android-signing.md), [privacy draft](privacy-data-safety.md), [English listing](play-listing.md), [artwork and screenshot checklist](screenshots.md), [closed-test plan](closed-test-plan.md). Public deletion/support/privacy GETs returned 200. The dispatcher reports phone verification succeeded manually; no console recheck occurred here and the appeal draft is void.

Remaining gates: operator custody/key approval; signed bundle and device testing; genuine screenshots; workable private reviewer access; signed-in analytics/provider audit and final privacy answers; real consenting testers and production-access review. Google decides app quality, policy compliance and production access; local reminders do not guarantee that a remote shell is accepted. Preserve the current Sites audience. Git commits do not deploy the app.
