# Local date reminders — December 12, 2026

Implemented and synced locally; no native build, signing, deployment or upload performed. Existing TestFlight 1.1(3) does not contain this plugin. A **new shell build** and a separately authorized web deployment are required.

## Feasibility against the installed shell

The repo pins Capacitor core/iOS/Android/CLI 8.6.0. Installed `@capacitor/local-notifications` 8.3.1 declares peer support for core >=8.0.0; plugin version numbers do not track core minor versions. No other dependency was added.

Inspected Capacitor 8.6.0 `ios/Capacitor/Capacitor/JSExport.swift`: `exportJS` creates `window.Capacitor.Plugins[plugin.jsName]` methods calling `nativePromise`, injected at document start into the main frame. The registered LocalNotificationsPlugin exposes the methods used here. Thus the existing remote main-frame site can call the installed bridge without shipping a second JS runtime or changing navigation allowlists. This is source verification, not a claim of an on-device run.

The shell still loads exactly `https://immigrantos.com` with cleartext disabled and only that host allowed inside the WebView. No new origin, bridge exception, CSP exception, push backend or credential is required. `server.url` is documented as a development/live-reload feature; keeping it for a production remote shell is an existing architectural risk. Compromise of the trusted remote site could exercise installed native plugins. [Capacitor 8 configuration](https://capacitorjs.com/docs/v8/config)

## Behavior and data

Settings shows an unavailable message in web browsers and old shells. Only a native iOS/Android bridge with all required plugin methods enables the controls. Permission is checked and, if undecided, requested only after tapping Schedule or refresh. Denial does not prevent normal use. On iOS the plugin requests the OS notification authorization; no custom purpose string or push entitlement was added. Android scheduling explicitly sets `isExactNotification: false`. The plugin declares `SCHEDULE_EXACT_ALARM`; the app manifest explicitly removes it using `tools:node="remove"`. The plugin also contributes `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED` and `WAKE_LOCK`, which remain alongside the app’s `INTERNET` permission. No exact-alarm settings request is made by app code. Verify the final merged release manifest before release; no Android build was run here. [Capacitor 8 Local Notifications](https://capacitorjs.com/docs/v8/apis/local-notifications)

The pure scheduling function uses only user-entered passport and visa expiry dates across loaded family profiles. It schedules generic reminders at local 9 a.m., seven calendar days before and on each saved date, ignoring invalid/past instants and merging duplicates. It keeps the earliest 60 notifications, below the iOS pending limit. The Settings count reports omitted later reminders. There are no eligibility calculations, I-94 assumptions, case-time calculations or filing instructions.

The native payload contains a reserved integer ID, timestamp, generic title/body and inexact scheduling flag. No name, owner, profile ID, receipt, document label, email, token or status is copied into notifications. The module performs no fetch; it uses records the app already loaded. No push server, APNs/FCM token, analytics call or new server collection was added. The OS holds the local schedule; lock-screen text is visible according to device settings.

Reminders are snapshots. Refresh after editing dates or changing time zones; this is not background synchronization. Absolute scheduled instants can display at another local hour after travel. Delivery may be delayed or suppressed. The queue serializes replace/cancel operations; failures never claim success. Disabling removes pending and delivered notifications only in this feature's reserved ID range. Sign-out attempts cleanup and offers an explicit fallback if native cleanup fails. Account deletion attempts cleanup only after the server confirms successful deletion; failed or unconfirmed deletion preserves current reminders. If native cleanup fails, successful deletion navigates to the public device-reminder cleanup guidance. Web deletion and other devices cannot clear a phone's local schedule.

## Local verification

- `npx cap sync`: exit 0; registered one plugin for iOS and Android; generated SPM/Gradle/plugin metadata updated.
- No Xcode build, simulator run, Android build, signing or store tooling used.
- Pure tests cover invalid/past dates, leap day, year rollover, DST/calendar arithmetic, ordering, deduplication, privacy of payloads and the 60-item cap.
- Mocked bridge tests cover web/old-shell absence, explicit permission prompting, denial, schedule/cancel scope, partial/failing scheduling and serialized cleanup. They do not establish actual notification delivery.

## Required device acceptance before release

Use a new unsigned/development shell with synthetic data and an operator-approved local test host arrangement; never change the production audience for a test. Verify the remote main frame sees LocalNotifications, grant/deny/re-enable permissions, schedule a short test reminder, inspect lock-screen content, then test refresh, cancellation, sign-out and deletion cleanup. Test foreground/background, restart, travel/time-zone changes, denied permissions, app reinstall and a second account on the same device. Confirm no exact-alarm settings flow on Android. Re-test old TestFlight/web unavailable behavior.

Native reminders add utility, but Apple still decides whether the remote shell meets guideline 4.2. One plugin is not an acceptance guarantee. [Apple minimum functionality](https://developer.apple.com/app-store/review/guidelines/#minimum-functionality)
