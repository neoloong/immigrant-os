# Play Console checklist — nothing created or uploaded

Status 2026-12-14: Play phone verification was completed by the owner personally on 2026-12-12 22:37 PT (both numbers verified); Create app is unlocked and the apps list is empty; the appeal was cancelled. This checklist is preparation only; no app has been created and nothing has been uploaded. Coordinator-written from the store docs in this folder while cloud-model project quota was capped; strong-model review still pending.

## How to read the labels

- **[Chao approval]** — a decision, consent or declaration that only the owner can give, or a console action that needs an explicit instruction for that step. Do not act on it without that instruction.
- **[Engineering]** — a prerequisite the team can complete locally, with no approval and no console access (audits, builds, synthetic captures). Completing it still produces nothing for the store.
- **[Console configuration]** — a step performed inside the Play Console. It is only reachable after the app exists, and the app only exists after a **[Chao approval]** step.

## Before creating
- [Chao approval] Confirm package `com.neoloong.immigrantos` (irreversible store identity), app name Immigrant OS, free app.
- [Chao approval] Signing custody decision: vault location, password-manager custody, encrypted offline backup and the named recovery person (see android-signing.md). This is a custody policy decision only; it does not authorize key generation.
- [Chao approval] Upload-key generation: authorize running `keytool` once in a private operator terminal to create the upload key (android-signing.md step 2). Not authorized yet; the upload key does not exist and no key material was ever generated.
- [Chao approval] Play App Signing enrollment and registration of the public upload certificate (android-signing.md step 5). Separate approval from key generation.
- [Chao approval] Reviewer access: email one-time code alone is insufficient; demo path is not public. This blocks submission.
- [Engineering] Resolve analytics/beacon uncertainty before final Data safety declaration (privacy-data-safety.md candidates are not final).
- [Engineering] Synthetic phone screenshots (screenshots.md); emulator acceptance shots are evidence, not store screenshots, and no real-device acceptance has been done.

## Create app
- [Chao approval] Create app: Immigrant OS, default language English (US) candidate, app (not game), free; accept the declarations shown in console at that time.
- [Console configuration] Console fields that can only be entered once the app exists: category, content rating answers, ads/government/in-app-purchase declarations, and the privacy/support/deletion URLs.

## Store listing
- [Engineering] Name, short and full description from play-listing.md; category Productivity candidate.
- [Engineering] Icon assets/play-icon-512.png, feature graphic assets/play-feature-1024x500.png, synthetic screenshots.
- [Console configuration] Paste the approved listing text and URLs into the console: Privacy https://immigrantos.com/privacy · Support https://immigrantos.com/support · Account deletion https://immigrantos.com/delete-account

## Declarations
- [Chao approval] Data safety final answers (candidates in privacy-data-safety.md).
- [Chao approval] Content rating questionnaire (candidates in play-listing.md), target audience adult-oriented, not designed for children.
- [Chao approval] Ads: no. Government app: no. In-app purchases: none. App access instructions only once reviewer access works.

## Testing tracks
- [Chao approval] Signed AAB (version 1.0, versionCode 1, target SDK 36) and internal testing upload. Never upload the unsigned preparation AAB.
- [Chao approval] Internal-testing tester contact and consent: identifying or messaging any person so they install the app. No tester has been contacted, and no tester may be contacted without this approval. Tester email addresses and rosters stay outside Git.
- [Chao approval] Closed test recruitment: 12 testers opted in continuously for 14 days, 16–20 buffer, internal does not count (closed-test-plan.md).
- [Chao approval] Production access application is a separate approval after closed testing.

## Real-device acceptance gate — not satisfied

No real-device acceptance has been done. The December 14, 2026 emulator check covered the launcher icon, the notification icon and the sign-in flow (landing page, sign-in page, 6-digit sign-in code page). Those captures are engineering evidence, not store screenshots, they were not committed to the repository, and the journey never reached a signed-in UI.

Before any store upload, a signed build must be installed on a physical Android phone and exercised on that device: install and first launch, sign-in flow, plan rendering with source links, notification permission and reminder behaviour, upload/download/delete of a synthetic file, and account deletion. The result must be recorded in this file. Emulator results do not satisfy this gate.

## Gates that stay closed
No key generation, app creation, upload, tester contact, or production application without Chao's explicit approval for that step.
