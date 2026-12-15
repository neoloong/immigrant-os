# Android signing — operator decision draft

Use Play App Signing with a Google-managed app signing key and a **different upload key**. No key or password was generated in this preparation. Package in source: `com.neoloong.immigrantos`; confirm it before creating the irreversible store identity. [Google signing guidance](https://support.google.com/googleplay/android-developer/answer/9842756), checked December 12, 2026 Pacific.

## Custody recommendation

The operator should own recovery. Keep the upload keystore outside every repository in an encrypted local vault, with its passwords in the operator's password manager. Keep an encrypted offline backup on a separate device/location and test recovery before first upload. Store backup recovery instructions and Play account recovery codes in the password manager; authorize a trusted recovery custodian explicitly, or record that only the operator can recover. Never give an agent unattended access to the vault.

Alternative: an organization-managed vault with named release/recovery administrators and audited CI secret injection. This is appropriate after an organization and access policy exist, but is unnecessary complexity today. A laptop-only keystore with no backup is not recommended. Git-ignored properties are still plaintext; do not use them as the long-term vault.

A lost/compromised upload key can be replaced through Google's upload-key reset process by an authorized account administrator; updates wait for that process. It does not replace the app signing key or change installed-app identity. Google holds the recommended app signing key. Losing a self-managed app signing key is a different problem and cannot be fixed by resetting the upload key; key upgrades have separate eligibility/rules. Preserve account recovery as carefully as the upload vault.

## Implemented configuration

`android/app/build.gradle` reads four environment variables only:

- `ANDROID_UPLOAD_STORE_FILE`: absolute path to the approved keystore outside the repo.
- `ANDROID_UPLOAD_STORE_PASSWORD`: vault-injected store password.
- `ANDROID_UPLOAD_KEY_ALIAS`: approved alias.
- `ANDROID_UPLOAD_KEY_PASSWORD`: vault-injected key password.

All absent: a release build **fails closed** at the Gradle task-graph level (`gradle.taskGraph.whenReady`) before any task executes, so the failed build writes no release artifact (neither AAB nor APK; any pre-existing artifact from an earlier `-PallowUnsignedRelease=true` run remains until cleaned). All present: the release uses `signingConfigs.upload`. Partial values, blank `ANDROID_UPLOAD_STORE_FILE`/`ANDROID_UPLOAD_KEY_ALIAS` (passwords are not trimmed), relative `ANDROID_UPLOAD_STORE_FILE` paths, or nonexistent keystore files fail immediately at Gradle configuration time without printing values. Incorrect credentials fail Gradle signing validation. Never add a debug-key fallback. `.gitignore` excludes `*.jks`, `*.keystore`, `*.p12`, `*.pfx`, `*.pepk`, `*.bks`, `*.pem`, `google-services.json`, `key.properties`, `keystore.properties`, local SDK properties and native build outputs. Do not pass secrets on command lines, write them to logs, or commit environment files.

## Unsigned release builds are opt-in only

Because a silently unsigned release is easy to mistake for a shippable artifact, an execution-graph gate (`gradle.taskGraph.whenReady`) refuses release packaging and bundling tasks (`bundleRelease`, `packageReleaseBundle`, `signReleaseBundle`, `packageRelease`, `assembleRelease`, and release bundle-APK tasks) before any task executes unless the four variables above are configured **or** the operator explicitly opts in on the Gradle command line:

```sh
./gradlew --no-daemon :app:bundleRelease -PallowUnsignedRelease=true
```

- Because the gate runs when the task graph is ready (before execution and before `UP-TO-DATE` checks), a failed release build does not run `signReleaseBundle` or `packageRelease` and writes no release AAB or APK. Re-running without `-PallowUnsignedRelease=true` after an earlier opt-in build still fails closed instead of succeeding `UP-TO-DATE` (though it does not delete pre-existing outputs on disk; clean build outputs explicitly before switching modes).
- The opt-in is read from the Gradle command line only (`-P`). It is **not** read from `gradle.properties`, `~/.gradle/gradle.properties` or any other properties file, so it cannot be switched on silently by a committed or user-level setting.
- Any value other than `true` (including `false`, a typo or an absent flag) keeps the build closed.
- The failure message names the missing configuration and the opt-in flag and never prints a variable value.
- Debug builds and non-packaging tasks (lint, unit tests) are unaffected.
- With the four variables configured, no opt-in flag is needed: the release is signed with `signingConfigs.upload`.

## Later operator steps — not executed or authorized here

1. Approve package identity, Google-managed app signing, custody/backup and authorized recovery person. Verify current console requirements.
2. In a private interactive operator terminal, outside the repo, generate the upload key only after approval. Command shape (replace the path; prompts collect passwords, with no password arguments):

   ```sh
   keytool -genkeypair -v -keystore /ABSOLUTE/PRIVATE/VAULT/immigrant-os-upload.jks -alias immigrant-os-upload -keyalg RSA -keysize 3072 -validity 10000
   ```

3. Back up the keystore and recover it to a secure temporary location; verify alias/certificate with `keytool -list`. Protect any identifying certificate metadata. Delete temporary copies securely according to vault policy.
4. Inject the four variables from the vault into a short-lived local shell without echo/history, then run `cd android && ./gradlew --no-daemon :app:bundleRelease` (no `-PallowUnsignedRelease` flag: with the four variables set the release is signed). Verify the bundle signature with `jarsigner -verify -verbose -certs app/build/outputs/bundle/release/app-release.aab` and match the certificate fingerprint to the registered upload certificate. Clear the environment when done.
5. Only under separate submission authorization, enroll in Play App Signing, register the public upload certificate and upload the signed bundle. Never upload the unsigned preparation artifact. Increase versionCode for subsequent uploads. Do not attach the keystore or passwords to the console, chat, report or repository.

Unsigned and incomplete-configuration checks are recorded in `ANDROID-LEAD-REPORT.md`, and the fail-closed release gate is documented above. A successful signed build is deliberately untested because no key generation or secret access is authorized.
