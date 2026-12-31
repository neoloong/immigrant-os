# Beacon / CSP audit (2026-12-04)

Docs-only audit of the 2026-11-28 real-Chrome E2E P2: "Cloudflare Web Analytics beacon blocked by the site's own CSP (console error on every load), in tension with /privacy's no-analytics line."

- Branch `beacon-csp-audit` from `main` `d1a6001`. No code, CSP, Access, Cloudflare or deployment change was made.
- `tests/e2e-2026-11-28/FOLLOWUP-FIXES.md` was not found in the repo or under `~` (searched to depth 5), so this audit works from the brief.
- This is a description of technical behavior. It is not a legal conclusion.

## 1. Code inventory

### Beacon / analytics references (`git grep -i -E 'beacon|cloudflareinsights|web analytics|analytics'`, excluding `package-lock.json`)

| File:line | Content |
|---|---|
| `lib/public-pages.ts:217` | `/privacy` bullet: "There are no advertising trackers or third-party analytics on the app." |

There are no other matches. The repo never references `beacon`, `cloudflareinsights` or Web Analytics, and no code adds a beacon script. `wrangler.jsonc` has no analytics setting.

### Content-Security-Policy definitions (`git grep -i -E 'content-security-policy|http-equiv'`)

| File:line | Applies to | Policy |
|---|---|---|
| `lib/public-pages.ts:27` (`PUBLIC_PAGE_HEADERS`) | `/privacy` via `publicPageResponse` (`worker/index.ts:81`) | `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` |
| `lib/public-pages.ts:34` (`LOGIN_PAGE_HEADERS`) | `/auth/login` branded login pages via `loginPageResponse` (`lib/branded-login.ts:229` and the error re-renders) | same, but `form-action 'self'` |
| `lib/public-pages.ts:41` (`LANDING_PAGE_HEADERS`) | anonymous `/` landing via `landingPageResponse` (`lib/access-auth.ts:91,108`) and `/waitlist` HTML re-renders (`lib/waitlist.ts:132,144,153,168`) | same, but `form-action 'self'` |
| `worker/index.ts:77` | `/agents` and `/llms.txt` | `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` |
| `docs/branded-login-design.md:15` | design doc only (no runtime effect) | login-page policy as above |
| `tests/public-pages.test.mjs:29`, `tests/branded-login.test.mjs:140-141` | test assertions (`default-src 'none'`, `form-action 'self'`) | — |

No `<meta http-equiv>` CSP exists. `next.config.ts` and `vite.config.ts` define no headers. **The signed-in app shell (vinext pages and app routes) gets no CSP from code.**

`lib/public-pages.ts:1-4` documents the intent: public pages "load no app bundles, third-party assets, scripts or images."

## 2. Per-route CSP and whether a beacon could load

None of these policies has a `script-src`, so `default-src 'none'` governs scripts and blocks every script, including `https://static.cloudflareinsights.com/beacon.min.js`. `connect-src` also falls back to `'none'`, so even a loaded beacon could not send its report.

| Route | CSP in code | Beacon could load? |
|---|---|---|
| `/` (anonymous landing) | `LANDING_PAGE_HEADERS` (`lib/public-pages.ts:41`) | No, blocked by `default-src 'none'` |
| `/privacy` | `PUBLIC_PAGE_HEADERS` (`lib/public-pages.ts:27`) | No, blocked |
| `/agents` | `worker/index.ts:77` | No, blocked |
| `/llms.txt` | `worker/index.ts:77` (text/plain) | Not applicable: plain text, and Cloudflare did not inject into it (see §3) |
| `/auth/login` | `LOGIN_PAGE_HEADERS` (`lib/public-pages.ts:34`) when branded login is on; otherwise a redirect | No, blocked |
| Signed-in app (`/` with session, other app pages) | **none** | **Yes, if Cloudflare injects it.** Nothing in code would block it. Not verified in production because that needs a signed-in session (see §3). |

## 3. Production evidence (2026-12-04 ~19:40 UTC, from this machine)

Cloudflare's edge injects the beacon only when the request looks like a browser page load. The decisive header is `Accept: text/html`.

**Plain `curl` (no `Accept: text/html`):** none of `/`, `/privacy`, `/agents`, `/llms.txt` or `/auth/login` contains a beacon. `grep -i -E 'cloudflareinsights|beacon|<script'` found no matches. All return HTTP 200 with the CSP headers listed above, matching the code exactly.

**Browser-like request** (`curl --compressed -A '<Chrome UA>' -H 'Accept: text/html'`). `grep -o -E '<script[^>]*>'` finds the same tag before `</body>` on `/`, `/privacy`, `/agents` and `/auth/login`:

```html
<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092" integrity="sha512-UKNk8GbxkABxKcXYuLkO16EleLGUkcvJWtpSNmExE0Too3ZaFAxTscNWEc1OdAv5/BikHawapSCaiD2XCmp+Bw==" data-cf-beacon='{"version":"2024.11.0","token":"9c0c368c4a3847309b69882c84a5a079","r":1,"spa":2}' crossorigin="anonymous"></script>
```

What triggers the injection (`/privacy`, count of `cloudflareinsights`):

| Request | Count |
|---|---|
| Chrome UA + gzip, no Accept | 0 |
| Chrome UA + `Accept: text/html`, no gzip | 1 |
| curl UA + gzip + `Accept: text/html` | 1 |
| `/llms.txt`, browser-like | 0 |

The served CSP on every one of these responses is unchanged (`default-src 'none'`, no `script-src`).

So Cloudflare Web Analytics (automatic setup, site token `9c0c368c…`) is **enabled for the immigrantos.com zone today**. The edge, not the app, adds the tag to every HTML response that real browsers request.

**Not verified:** whether the signed-in app HTML also gets the tag. That needs an authenticated session, which this audit did not use. The same edge injection applies to all HTML on the zone, and the app shell has no CSP, so the beacon most likely loads and reports for signed-in users. This is an inference, not an observation.

## 4. /privacy analytics wording (exact)

`lib/public-pages.ts:217`, under the heading "What we don't do":

> There are no advertising trackers or third-party analytics on the app. A sign-in cookie keeps you signed in.

## 5. Findings

1. **The E2E P2 still reproduces** from code plus production evidence. A real browser's request for `/`, `/privacy`, `/agents` or `/auth/login` receives the injected beacon tag, and the same response's CSP (`default-src 'none'`, no `script-src`) blocks it. That produces the CSP console error on every load. A browser console was not opened in this audit; the block follows from the served CSP.
2. **The code is consistent with the privacy wording.** No app code adds analytics, and the public-page CSPs would block it anyway.
3. **Deployed behavior may not match the privacy wording** on signed-in pages. The zone has Web Analytics enabled, and the signed-in app has no CSP to block it. If the beacon runs there, the sentence "There are no … third-party analytics on the app" does not describe actual behavior. This makes the P2 more than cosmetic. Verify it as part of the step below.

## 6. Recommendation: (A) keep no-analytics; turn the beacon off in the Cloudflare dashboard

**Rationale**

- The product handles immigration dates and documents and promises in writing that there is no third-party analytics. Turning the beacon off makes deployed behavior match that wording with no copy change.
- No code change is needed. The app never asked for the beacon, and the public-page CSPs are deliberately strict (`lib/public-pages.ts:1-4`). Allowing it (option B) would loosen `script-src` and `connect-src` on every public page and require new privacy wording, only to collect telemetry nobody has asked for.
- One dashboard toggle fixes both symptoms: the console error on public pages and the likely un-CSP'd beacon on signed-in pages.

**Dashboard step for Chao or the main agent** (owner Cloudflare account; this audit changed nothing):

1. Cloudflare dashboard → account → **Analytics & Logs → Web Analytics** (also labeled Real User Monitoring / RUM in some views).
2. Find the site for `immigrantos.com` (token beginning `9c0c368c`).
3. Under **Manage site**, turn off automatic setup / JS snippet injection, or remove the site. If any other host on the zone (for example, `www`) has its own Web Analytics site entry, turn that off too.
4. Verify from any machine. Both commands should print `0` for every path:
   ```sh
   for p in / /privacy /agents /auth/login; do
     curl -sS --compressed -H 'Accept: text/html' "https://immigrantos.com$p" | grep -c cloudflareinsights
   done
   ```
   Then load a signed-in app page in Chrome and confirm there is no `cloudflareinsights` request in DevTools → Network and no CSP error in the console.

**Optional follow-up (code, not done here; needs its own assignment):** add a CSP to the signed-in app shell so that future edge-side injection cannot silently contradict `/privacy`.

**Not chosen, recorded for completeness (B: allow the beacon).** This would require adding `script-src https://static.cloudflareinsights.com` and `connect-src https://cloudflareinsights.com` to the four CSP definitions above, updating `tests/public-pages.test.mjs` and `tests/branded-login.test.mjs` as needed, and rewriting `lib/public-pages.ts:217` (and the comment at `:1-4`) to state accurately that Cloudflare Web Analytics is used. None of this was made.

## 7. Validation

- `npm test`: 170 tests, 170 pass, 0 fail, 0 skipped, 0 cancelled (exit 0).
- `npx tsc --noEmit`: exit 0.
- Run on branch `beacon-csp-audit` with only this document and one `docs/project_state.md` registration line changed. Neither file is part of the build.

## 8. Conclusion recorded 2026-12-20: keep the beacon blocked by CSP

**Decision.** The Cloudflare Web Analytics beacon stays blocked by the site's CSP on public pages. No code or CSP change is made for the beacon (branch `fix/login-next-links-2026-12-20` contains only this addendum for it).

**Rationale.**

- Allowing the beacon (adding `script-src https://static.cloudflareinsights.com` and the matching `connect-src` for its reporting endpoint) would make the analytics actually run and collect visit measurements on public pages. That expands what `/privacy` would need to disclose.
- The current disclosure stays accurate as-is: `lib/public-pages.ts` privacy bullet states that Cloudflare adds its Web Analytics code, that public pages (including the privacy and sign-in pages) block it, and that behavior after sign-in has not been verified.
- Accepted cost: a CSP violation error in the browser console on public pages. Visitors do not see it and nothing on the page breaks.

**Out of scope here.** Fully removing the injected script requires turning Web Analytics off at the Cloudflare zone level (section 6 dashboard steps). That is an owner/operator dashboard step and is not part of this change. Signed-in behavior remains unverified, as already disclosed.

## 9. 2026-12-31 — I27 enables Cloudflare Web Analytics

Chao reversed the decision in §8. The four public response policies now append `script-src https://static.cloudflareinsights.com` and `connect-src 'self'`. All existing directives, including the current same-origin image rule, remain unchanged. The edge supplies the script. The app adds no tag.

The production tags observed on /, /privacy, /agents and /auth/login specify a version and no reporting override. For that configuration the current script posts to the same origin at `/cdn-cgi/rum`. Local headless Chrome confirmed that request with the new policy. The separate reporting host suggested in §6 is unnecessary here.

The privacy notice describes Cloudflare Web Analytics page counts across public and signed-in pages and distinguishes them from advertising trackers. The signed-in app shell still has no CSP in application code. Production injection after sign-in remains an inference. This branch changes neither Cloudflare settings nor the live deployment.
