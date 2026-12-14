# Play Console checklist — nothing created or uploaded

Status 2026-12-14: Play phone verification was completed by Chao personally on 2026-12-12 22:37 PT (both numbers verified, Create app unlocked, apps empty). No appeal is needed. This checklist is preparation only; no app has been created and nothing has been uploaded. Coordinator-written from the store docs in this folder while cloud-model project quota was capped; strong-model review still pending.

## Before creating
- [Chao approval] Confirm package `com.neoloong.immigrantos` (irreversible store identity), app name Immigrant OS, free app.
- [Chao approval] Signing custody and recovery person (see android-signing.md). Upload key is NOT generated; do not run keytool until approved. Never upload the unsigned preparation AAB.
- [Chao approval] Reviewer access: email one-time code alone is insufficient; demo path is not public. This blocks submission.
- [after approval] Resolve analytics/beacon uncertainty before final Data safety declaration (privacy-data-safety.md candidates are not final).
- [after approval] Synthetic phone screenshots (screenshots.md); emulator acceptance shots are evidence, not store screenshots.

## Create app
- [Chao approval] Create app: Immigrant OS, default language English (US) candidate, app (not game), free; accept the declarations shown in console at that time.

## Store listing
- [after approval] Name, short and full description from play-listing.md; category Productivity candidate.
- [after approval] Icon assets/play-icon-512.png, feature graphic assets/play-feature-1024x500.png, synthetic screenshots.
- [after approval] Privacy https://immigrantos.com/privacy · Support https://immigrantos.com/support · Account deletion https://immigrantos.com/delete-account

## Declarations
- [Chao approval] Data safety final answers (candidates in privacy-data-safety.md).
- [Chao approval] Content rating questionnaire (candidates in play-listing.md), target audience adult-oriented, not designed for children.
- [after approval] Ads: no. Government app: no. In-app purchases: none. App access instructions only once reviewer access works.

## Testing tracks
- [Chao approval] Signed AAB (version 1.0, versionCode 1, target SDK 36) and internal testing upload.
- [Chao approval] Closed test recruitment: 12 testers opted in continuously for 14 days, 16–20 buffer, internal does not count (closed-test-plan.md).
- [Chao approval] Production access application is a separate approval after closed testing.

## Gates that stay closed
No key generation, app creation, upload, tester contact, or production application without Chao's explicit approval for that step.
