# Android lead report

> **Historical document — December 12, 2026 preparation. Superseded in part on December 14, 2026.** The build evidence in section 2 (AAB size/hash, test counts) and the "skipped" emulator statement in section 2 no longer describe the current tree. See [Current build evidence — December 14, 2026](docs/store/android-internal.md) and the `2026-12-14 Android ready` entry in `docs/project_state.md`. The original December 12 content is kept below as the historical record and is labelled where it is superseded.

Completed internal preparation on `feat/android-prep-2026-12-12`, base `20e030b456781719e00d3c05f9630186e1bdb893`, in `/Users/chao/Projects/immigrant-os-android-prep`. Work dated December 12, 2026 Pacific (December 13 UTC). This is not a submission-ready or device-accepted release.

## 1. Signing scheme and configuration

[Signing runbook](docs/store/android-signing.md) recommends Google-managed Play App Signing with a separate operator-owned upload key, encrypted vault/offline backup, password-manager custody and explicitly designated recovery authority. It distinguishes upload-key reset from app signing-key recovery and includes future interactive keytool command shape without passwords.

Gradle uses four `ANDROID_UPLOAD_*` environment variables. As of December 14, 2026, none supplied makes a release build fail closed unless the operator opts in explicitly with `-PallowUnsignedRelease=true`; partial configuration, blank `ANDROID_UPLOAD_STORE_FILE`/`ANDROID_UPLOAD_KEY_ALIAS` (passwords are not trimmed), relative keystore paths, or nonexistent/non-file keystore paths fail closed immediately at configuration time without logging any variable value; all four valid inputs configure the upload signing path. `.gitignore` covers keystores/JKS/PKCS12/PFX/PEPK/BKS/PEM, `google-services.json`, and local signing properties. `git check-ignore -v` confirmed coverage across all patterns without creating a key.

Validation (December 12, 2026 — historical): unsigned build passed. Five fail-closed configuration probes (partial config, blank alias, relative path, missing absolute file, and directory path) all failed as expected (exit 1) with their exact error messages and zero value leakage in Gradle output. No signing material was read or generated. Fully configured signing is intentionally untested; custody is undecided. On December 14 the release gate was tightened to fail closed by default; see [Signing and custody](docs/store/android-signing.md).

## 2. Actual release bundle and checks

From `android/`, exact build command:

```sh
JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ANDROID_HOME="$HOME/Library/Android/sdk" ./gradlew --no-daemon :app:bundleRelease
```

Exit 0, BUILD SUCCESSFUL in 38s, 155 tasks executed. Existing Homebrew OpenJDK 21.0.13.0.3 was selected explicitly because system Java discovery did not find it. Gradle 8.14.3 / Android Gradle Plugin 8.13.0. No toolchain installation or key generation. Warnings include existing flatDir metadata/deprecation notices; build/lint completed.

- Artifact: `android/app/build/outputs/bundle/release/app-release.aab` (ignored, not committed).
- Size (December 12 artifact, historical): **3,027,611 bytes**. The December 14, 2026 rebuild was **2,972,968 bytes** (SHA-256 `6b71a853e1925f7f5bb924dae8c8e4742df516db0d49963977e9795fa4afe229`); see [Current build evidence — December 14, 2026](docs/store/android-internal.md).
- SHA-256 (December 12 artifact, historical): `619e5cdea7f41cd46bbff3ac9e42c5663553b19060286758d757cbe63abdf964`.
- Package: `com.neoloong.immigrantos`; versionCode **1**, versionName **1.0**.
- min SDK **24**, target SDK **36**, compile SDK **36**.
- `/opt/homebrew/opt/openjdk@21/bin/jarsigner -verify android/app/build/outputs/bundle/release/app-release.aab` reports **jar is unsigned** (also “no manifest,” referring to JAR signature metadata, not absence of the Android manifest).
- Source and packaged Capacitor config agree on HTTPS `https://immigrantos.com`, cleartext false and only that navigation host. Capacitor 8.6.0 and local-notifications 8.3.1 are locked; generated plugin registration includes LocalNotificationsPlugin.

Inspected `android/app/build/intermediates/merged_manifest/release/processReleaseMainManifest/AndroidManifest.xml` (byte-for-byte identical to `bundle_manifest/release/processApplicationManifestReleaseForBundle/AndroidManifest.xml` and verified inside `app-release.aab`):

| Requested permission | Result |
| --- | --- |
| android.permission.INTERNET | Present |
| android.permission.POST_NOTIFICATIONS | Present |
| android.permission.RECEIVE_BOOT_COMPLETED | Present |
| android.permission.WAKE_LOCK | Present |
| android.permission.SCHEDULE_EXACT_ALARM | Absent |
| com.neoloong.immigrantos.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION | Present; declared signature-only by AndroidX |

`android.permission.DUMP` is a receiver access guard in the manifest, not a requested uses-permission. Android OS cloud backup and device-to-device transfer are explicitly disabled across API 24–36 (`android:allowBackup="false"`, `android:fullBackupContent="false"`, `android:dataExtractionRules="@xml/data_extraction_rules"` excluding all 9 credential-encrypted, external, and device-protected storage domains for both `<cloud-backup>` and `<device-transfer>`, with `base/res/xml/data_extraction_rules.xml` verified inside `app-release.aab`). Server/provider backup handling still requires operator assessment before privacy certification. No exact-alarm permission was reintroduced.

[Current Android target guidance](https://developer.android.com/google/play/requirements/target-sdk) states API 36 for new phone apps; recheck at submission. A successful local bundle does not prove store compatibility or device behavior.

Local verification (Node 22.22.0 / npm 11.14.1), December 12, 2026:

- `npm ci --no-audit --no-fund`: exit 0, 713 packages installed; existing dependency deprecation warnings, no lockfile changes.
- `npm test`: exit 0, build/artifact validation passed; **525 tests passed, 0 failed, 0 skipped, 0 cancelled** (392 top-level results). Superseded on December 14, 2026, where `npm test` on the merged tree was **687/687** with 0 failed and 0 skipped.
- `npx tsc --noEmit`: exit 0.
- `git diff --check`: passed.

Local ignored logs: `outputs/android-prep/{npm-ci,npm-test,tsc,bundle-release,partial-signing}.log`. No test was weakened. An AVD named `immigrant-os-test` exists, but no signed installation/synthetic capture path was established. On December 12 the emulator smoke launch was skipped to avoid accessing or generating signing keys and production login; that is **superseded**: an emulator check was run on December 14, 2026 covering the launcher icon, the notification icon and the sign-in flow (landing page, sign-in page, 6-digit sign-in code page). Those emulator captures are engineering evidence, not store screenshots, they were not committed to the repository, and they are not device acceptance. No real-device acceptance is claimed.

## 3. Privacy/Data safety

Updated the single current [privacy draft](docs/store/privacy-data-safety.md) with category-level collection, optionality, sharing candidates, purposes, transit and deletion treatment. Cloudflare, Resend and user-connected AI exceptions are conditional on actual contracts/behavior; they are not a blanket “not shared.” Signed-in Cloudflare beacon behavior remains **blocking final form answers**. Paid LLM off is a dispatcher/code-default fact, not a fresh authenticated runtime inspection. No no-tracking/no-analytics claim or retention timetable was invented.

Unauthenticated GET evidence at **2026-12-13 06:40:15 UTC**:

| URL | curl status | Body checked |
| --- | --- | --- |
| https://immigrantos.com/delete-account | 200 | Settings, fresh deletion code, typed DELETE and retry/help instructions |
| https://immigrantos.com/support | 200 | Support, manual status, reminders and deletion guidance |
| https://immigrantos.com/privacy | 200 | Stored categories, provider/analytics uncertainty and deletion limits |

Exact command pattern, each route separately: `curl -sS --max-time 30 -o outputs/android-prep/delete-account.html -w 'delete-account %{http_code}\n' https://immigrantos.com/delete-account` (substitute support/privacy for the other two). No cookies, credentials or authorization headers. An earlier Python urllib deletion GET received 403; curl returned the real public pages. Bodies are retained only in ignored outputs. These reads confirm live public resources, not successful authenticated deletion/mail delivery. Source contains in-app deletion; the deployment was observed only through the public responses above, and no production records were inspected or changed.

## 4. Listing and access

[English listing](docs/store/play-listing.md): app name 12 characters, short description **70**, full description **1,524** (programmatically counted, within 80/4,000 limits). Plain feature copy includes manual cases, no USCIS sync, deterministic assistant, no government affiliation/legal advice/eligibility or legal-deadline determination, HTTPS cloud records without E2EE, optional AI and reminder limitations. Category/tag and rating-questionnaire candidates include private uploads, external links and AI distinctions; no assigned rating is invented.

The website's “Open beta” wording is distinguished from Play closed testing; operator wording decision remains. Email OTP is not usable unattended reviewer access by itself. No demo or reviewer credentials exist; the listing explicitly flags that gap and links to the existing design.

## 5. Assets and screenshots

Existing approved artwork source: `public/favicon.svg`, verified against `scripts/mobile-assets.mjs` and existing native assets. Reproduce with `node scripts/store-android-assets.mjs`; no new dependency added (existing sharp). Actual files inspected visually and with sharp metadata:

| File | Dimensions / format | Bytes | SHA-256 |
| --- | --- | --- | --- |
| `docs/store/assets/play-icon-512.png` | 512×512 RGBA PNG | 13,880 | `37528d7a1226811e58f74483eeb31c5ec234e22389a6a3fdd7d77b00c8a4ac41` |
| `docs/store/assets/play-feature-1024x500.png` | 1024×500 RGB PNG | 24,262 | `f044ab59d0bee51bf53144016324e5872a25044858d60b7ac67dcb6b3439e6d6` |

Feature SVG is committed too. Graphic contains the existing blue mark, brand background and “Dates. Documents. Your records.” No fake UI. [Screenshot checklist](docs/store/screenshots.md) specifies 2–8 genuine phone captures and required synthetic-data/new-shell setup. **Zero screenshots produced**: no isolated authenticated capture setup or production-login authorization. Artwork must not be represented as UI captures. [Google preview specifications](https://support.google.com/googleplay/android-developer/answer/9866151) were rechecked.

## 6. Closed testing and Google discretion

[Plan](docs/store/closed-test-plan.md) covers source categories only, consent/opt-in, 16–20-person recruitment buffer, synthetic tasks, feedback and T0 + 14 full days math. At least 12 must individually qualify continuously and remain opted in at application. Internal testing does not count. [Official requirements](https://support.google.com/googleplay/android-developer/answer/14151465) rechecked December 12 Pacific. No roster, contact, advertising or incentives.

Play phone verification was completed by the owner personally on 2026-12-12 22:37 PT (both numbers verified); Create app is unlocked and the apps list is empty; the appeal was cancelled and nothing was sent. This preparation did not access the console. As recorded on December 12, 2026 in this preparation: zero real external users and $0 revenue; that figure was not reverified through console or production.

Google can require more testing despite elapsed time, reject inadequate engagement, inaccessible review flows, inaccurate privacy declarations or insufficient remote-shell utility. Local reminders and target SDK compliance do not guarantee acceptance. No production date promised.

## Boundaries and operator-only decisions

No Play app creation, console login, upload/submission, appeal, contact/private-list access, spending, advertising, deployment, push, merge, production data access, keystore/upload-key/password generation or secret access. Only requested unauthenticated public GETs and official documentation reads were made. No audience change. No claim that missing historical commit `3a0e0f4` was recovered. No external implementation/review agent or provider was invoked; Codex remained sole writer. (December 12 scope; the December 14, 2026 local merge into `main` is recorded at the end of this report.)

Operator decisions/approvals needed before advancing:

1. Confirm package/store identity and signing custody/recovery; separately authorize upload-key generation and later signed build/upload.
2. Approve and provision a workable private synthetic reviewer path; decide website beta wording.
3. Resolve signed-in beacon/provider/backup practices and approve final privacy/rating/target-audience declarations after device acceptance and genuine captures.
4. Approve low-key consent-based tester recruitment and, only when ready, console/internal/closed release actions. Any production access application remains separate.

Local commits: `0ecc18c` signing; `bdde0d4` store drafts/assets. Final report and cleared assignment are committed separately. As of December 12, 2026 nothing was pushed or merged. **Superseded on December 14, 2026:** branch `feat/android-ready-2026-12-14` was merged into `main` locally as `183b9a4` and the unsigned release AAB was rebuilt from that tree; that merge was **not pushed** and no release, deployment or store action followed from it.
