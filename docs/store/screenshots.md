# Synthetic screenshot preparation — December 12, 2026 (updated December 14, 2026)

No store screenshots were captured in the earlier app-launch session or in the December 12 Android preparation. A local Chrome `--headless=new --dump-dom about:blank` probe with an isolated `/tmp` profile aborted with exit **134**, before rendering and without diagnostic text. No production login or image fabrication was used. There are no PNG paths or dimensions to report as completed captures. The December 14, 2026 emulator check described below is an engineering check, not a store-screenshot capture.

## Required sizes and operator device decision

- iPhone portrait: **1206 × 2622 px** (preferred), or **1179 × 2556 px**. For browser layout checks these correspond to 402 × 874 or 393 × 852 CSS pixels at 3×, but browser captures do not replace final native screenshots.
- If retaining iPad: **2064 × 2752 px** or **2048 × 2732 px** portrait for the 13-inch slot; landscape reverses those dimensions.
- Use PNG/JPEG without alpha, actual app screens, and no private data. Verify the target slot again at submission. [Apple screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications)
- Current iOS target is `TARGETED_DEVICE_FAMILY = "1,2"`. **Operator decision:** keep iPad and test/capture its layout, or approve dropping iPad support in a later native configuration change. This task did not change supported devices.
- Play needs a **512 × 512 px** high-resolution icon and **1024 × 500 px** feature graphic. Prepare artwork from the approved identity; the Android preparation now supplies both in `assets/`, derived from `public/favicon.svg`; no store upload occurred. [Google preview assets](https://support.google.com/googleplay/android-developer/answer/9866151)

## Reproducible synthetic-data script

Run `node scripts/store-synthetic-fixture.mjs`. It writes only `outputs/store/synthetic-fixture.json` (ignored by Git), with no network/database calls or credentials. It was run locally in this task. It is a fixture for a local harness, not a production seed or deployed demo.

Story: Alex Example is a former student currently on OPT, with program end 2026-05-20 and entered EAD end 2027-07-01. Alex's passport expires 2027-04-15 and visa 2027-08-31. Sam Example, the spouse, has an H-1B profile with entered I-94 date 2027-09-30, visa date 2027-09-15 and passport date 2028-02-01. These are fictional records, not legal conclusions about either person.

Alex's sample I-765 receipt is IOE0000000000, filed 2026-03-01; Sam's I-129 is LIN0000000000, filed 2026-10-01. Alex’s case contains manually entered “Case Was Approved,” consistent with the saved EAD; Sam’s separate example petition contains “Case Was Received.” Both were recorded as checked on 2026-12-10. Never query these fictional receipt numbers against USCIS. There are no uploaded identity documents, access tokens or real email addresses in the fixture. Add only a plainly labeled synthetic text/PDF if a document view needs content.

Use the actual `buildPlan` with those records and the real UI. Existing `tests/ui99-render.test.mjs` compiles the actual components for local synthetic rendering; it does not capture interactive screenshots. For browser capture, seed a fresh in-memory/local test binding and use the existing dispatch test-fixture pattern on loopback only. Keep all network to production and third-party services blocked. Do not adapt production auth to make screenshots easier. Do not alter source dates or visible labels just to manufacture favorable task states.

## Shot list

| Planned file (not produced) | Real UI state | Capture checks |
| --- | --- | --- |
| `outputs/store/iphone-home-1206x2622.png` | Home, Alex selected | Saved dates, clear person label; no unsupported claims |
| `outputs/store/iphone-plan-1206x2622.png` | Action plan | Show a real action's official-source link and existing limitation copy; expand the item if necessary |
| `outputs/store/iphone-family-1206x2622.png` | Open family switcher | Alex and Sam; selected person clear; switcher is actual interactive state |
| `outputs/store/iphone-cases-1206x2622.png` | Cases, Alex | Synthetic receipt and manual status provenance; no “live sync” framing |
| `outputs/store/iphone-connect-1206x2622.png` | Settings → Connect | Read-only option, scope caveat; **no generated setup message or token** |
| `outputs/store/iphone-delete-1206x2622.png` | Settings → Review account deletion | Scope and confirmation controls, no real code/email |
| `outputs/store/iphone-reminders-1206x2622.png` | New native shell Settings | Genuine plugin and opt-in state, not a mocked bridge or old TestFlight build |

There is no demo shot because no public demo was built. Repeat the core shots on iPad if support is retained. Capture the actual new shell after device acceptance, then inspect exact pixel dimensions, safe areas, legibility, cropping, keyboard state and lack of real data. Keep preview artifacts distinct from final store assets; no fake OS notification UI or simulator screenshots passed off as physical-device evidence.

## Android phone capture checklist — current preparation

Supply 2–8 genuine phone screenshots, PNG or JPEG, at most 8 MB each, each side 320–3840 px. Use 9:16 portrait (recommended capture target 1080×1920) or 16:9 landscape. Verify the actual slot at submission. [Google preview requirements](https://support.google.com/googleplay/android-developer/answer/9866151), checked December 12, 2026 Pacific.

Capture Home, Plan with source/limitations visible, Cases with manual provenance, Documents with a labeled synthetic file, and Settings/reminders/deletion (up to eight). Use the newly built shell and an isolated synthetic account/harness; the fixture alone is not a signed-in UI or a working demo. Check safe areas, font scaling, keyboard/cropping and absence of codes/tokens/emails/real documents. No fabricated UI, notification composites or legal outcome claims.

No isolated synthetic store screenshots were produced. The release bundle is unsigned and cannot be directly installed as an APK; no signing keys were accessed/generated. An isolated signed synthetic capture path is still not established, and a production login is outside this task.

**December 14, 2026 emulator check.** The app was installed and launched on the Android emulator (AVD `immigrant-os-test`) and the launcher icon, the notification icon and the sign-in flow were checked: the landing page, the sign-in page and the 6-digit sign-in code page were each reached. These captures are engineering evidence only. They are **not** store screenshots, they were **not committed to this repository** (they live in local test artifacts outside the project), and the journey stopped at the sign-in code page, so no signed-in UI was captured and the Android phone capture checklist above is not satisfied by them. **No real-device acceptance has been performed**, and none is claimed.

The icon is 512×512 RGBA PNG; the feature graphic is 1024×500 RGB PNG, with existing blue logo shapes and background `#f8f9f6`. Source: approved `public/favicon.svg`, also used by `scripts/mobile-assets.mjs` for native assets. Reproduce with `node scripts/store-android-assets.mjs` after `npm ci` (uses existing transitive sharp dependency). Feature graphic text: “Immigrant OS” / “Dates. Documents. Your records.” It contains no UI. Both artwork files were visually inspected; dimensions were verified with sharp metadata. These are artwork, not screenshots.
