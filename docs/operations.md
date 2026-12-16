# Development and delivery

## Local development

Use Node 22.13 or later. Run `npm ci`, then `npm run dev` for local development.
Run `npm test` to build the Worker, validate its fetch export and retained Sites hosting manifest, and run `tests/*.test.mjs` (including HTML rendering).
Tests that load the built Worker (`dist/server/index.js`) need that bundle to be current: `npm test` builds first, and `npm run build` must be run after every source change before running those tests directly with `node --test`. Currently only `tests/webready-full-loop.test.mjs` enforces an automatic freshness check (failing a bare `node --test` run when `dist/server/index.js` is older than its sources); other Worker tests do not guard against a stale bundle.
The portable build uses Node for a three-minute timeout and requires no Homebrew coreutils.
The old `npm run install:ci` helper is Linux-only; ordinary `npm ci` uses the same lockfile on Mac.

## Agent usage

Codex owns coordination and final verification. OpenCode is configured per-project to use only OpenCode Go, avoiding an implicit switch to metered Zen models. Claude Code uses its native claude.ai login (Pro was confirmed on this Mac).

For a bounded read-only review, the coordinator can run:

```sh
opencode run --agent plan 'Review the assigned files without editing; report findings.'
claude -p --tools Read,Glob,Grep --allowedTools Read,Glob,Grep --permission-mode dontAsk --strict-mcp-config 'Review the assigned files without editing; report findings.'
```

Assign exact files and an acceptance check for implementation. Use separate worktrees for simultaneous writers. Never auto-switch a subscription task to paid API credentials. Check login through `claude auth status` and `opencode providers list`; these do not establish remaining quota. A rate-limit response should pause that provider or route a suitable task to another already-authorized subscription. No reliable combined remaining-quota meter has been configured.

OpenCode reads AGENTS.md; Claude reads CLAUDE.md, which imports the same coordination rules. Restart existing OpenCode sessions after changing project configuration. Skill availability can be inspected with `opencode debug skill`; installed skills remain in their original user directories.

## GitHub

The origin remote is the user's existing `neoloong/immigrant-os` repository. Preserve both its initial commit and recovered Sites history when importing. Never force-push. Keep work reviewable on a branch/PR. Account credentials belong in the existing local credential store, not this repository.

The bootstrap PR imports the recovered history while retaining GitHub's original LICENSE commit. Main stays unchanged until the PR is approved and merged. Future changes should also use branches/PRs. GitHub Actions is enabled at repository level, but no CI workflow or auto-deploy is configured. The local GitHub credential reports `repo` scope without `workflow`; workflow-file setup remains a separate step.

## Hosting

The existing owner-private Site is https://immigrant-os.neoloong.chatgpt.site. For continued Sites releases, use the installed Sites publishing workflow with the existing `.openai/hosting.json` project ID: build and test, push the exact source revision to the Sites source repository using a short-lived credential, save and deploy that revision, then verify deployment status. A push to GitHub alone does not publish to Sites. Source backups do not include the hosted database or uploaded files.

The current runtime documented in `README.md` is the Cloudflare Worker with D1/R2 at https://immigrantos.com. The committed `wrangler.jsonc` selects `AUTH_MODE=session`; emailed one-time-code sign-in issues app sessions. Session mode requires a `SESSION_SECRET` (>= 32 chars), rejects the Sites-injected identity header, and validates HMAC-signed `immigrant_session` cookies against the `sessions` table. The fallback in `lib/auth.ts` remains `dispatch` for Sites (identity from `oai-authenticated-user-email` behind managed dispatch); it is not the committed Worker's auth setting. Preserve the existing owner-private Site audience. A direct public Worker must also provision real D1/R2 resources, apply migrations, and verify user isolation and backups. Do not infer these protections from successful build tests.

Domain purchase and changing the audience are separate user decisions. No domain was purchased and no new paid infrastructure was provisioned by this setup.

### Emergency HSTS downgrade (runbook)

The canonical host `immigrantos.com` answers https requests with `strict-transport-security: max-age=15768000` (six months, no `includeSubDomains`, no `preload`). Every other https host keeps `max-age=86400`, and http answers carry no policy at all. This runbook is the way to shorten the canonical policy if a TLS or certificate incident makes the long commitment a liability. It changes documentation and the one constant named below; it does not add a runtime knob and it does not touch the host logic.

1. Edit `lib/http-boundary.ts` and set `CANONICAL_HSTS` to a small value (for example `max-age=300`), or to `max-age=0` to instruct returning clients to clear the stored HSTS policy immediately. Keep `includeSubDomains` and `preload` off, and keep `CANONICAL_HOST` and `DEFAULT_HSTS` unchanged.

2. Update the policy assertions in the same change, or the test suite fails on the old value: `CANONICAL_POLICY` in `tests/webready-hsts.test.mjs`, and the three literal `max-age=15768000` expectations across two test files (one in `tests/daily-test-2026-12-13.test.mjs` and two in `tests/promotion-round1.test.mjs`).

3. Build and test locally: `npm run build` and `npm test`. The HSTS locks must pass with the new value.

4. Deploy the Cloudflare Worker through the release path in `docs/cloudflare-hosting.md` (after local build and tests pass):

   ```sh
   npm run build
   npx wrangler deploy --dry-run --config dist/server/wrangler.json
   npx wrangler deploy --config dist/server/wrangler.json
   ```

   Inspect the dry-run output before deploying, and verify the deployment status after it completes. Deploying is an operator step: this repository records the runbook, it does not perform it.

5. Verify the live header after the deployment, with an unauthenticated read of the public site:

   ```sh
   curl -sI https://immigrantos.com/ | grep -i strict-transport-security
   ```

   The expected answer is the smaller `max-age` (or `max-age=0`) that was deployed.

6. Roll back by restoring the previous `CANONICAL_HSTS` value, rebuilding, redeploying and repeating step 5.

Browser caveat (RFC 6797): when a client receives a valid `strict-transport-security` header over an error-free https connection, it replaces its stored HSTS policy for the host with the new `max-age` (even when shorter), and `max-age=0` removes the stored policy immediately. Browsers ignore HSTS headers received over http or over an https connection with invalid TLS/certificate errors. Clients that cannot reach the host over valid TLS during a broken-TLS incident, or that never return over valid https, keep their previously cached policy until it expires.

### Independent hosting provisioning (historical runbook)

**Superseded 2026-12-15:** the sequence below is retained as history, not current deployment instructions. Root `wrangler.jsonc` exists with D1/R2 bindings and `AUTH_MODE=session`, and email-code session sign-in is implemented (`lib/branded-login.ts`, `lib/access-auth.ts`). Local Cloudflare login status is unverified. Use `docs/cloudflare-hosting.md` for the operator procedures for remote migrations (step 6), Worker secrets (step 8), deployment (step 9), and isolation/recovery checks (step 10); its 2026-11-09 Access-only login description also predates the current email-code flow. Store `SESSION_SECRET` as a Worker secret, not in `vars`; inline schema creation does not verify the remote migration ledger. Preserve the existing Site audience.

These commands assume a Cloudflare account login (`wrangler login`) and a `wrangler.jsonc` for the Worker — neither exists yet, so treat this as the sequence to run once credentials are available. Drizzle migrations under `drizzle/` are generated and kept in sync, but the app currently creates schema inline in `db/index.ts` (`ensureDatabase`) rather than running a migrator.

1. Login and create resources:

   ```sh
   wrangler login
   wrangler d1 create immigrant-os-db        # record the returned database_id
   wrangler r2 bucket create immigrant-os-files
   ```

2. Configure `wrangler.jsonc` with the `DB` D1 binding (id from step 1), the `BUCKET` R2 binding, and vars `AUTH_MODE = "session"` and `SESSION_SECRET` (>= 32 chars). Set the Workers compatibility flag `nodejs_compat`.

3. Apply schema (choose one):
   - Inline path (matches current runtime): the first request runs `ensureDatabase()` and creates all tables including `sessions`.
   - Drizzle path (recommended long-term): add `drizzle-orm/d1/migrator` to a startup hook and run `wrangler d1 migrations apply immigrant-os-db`.

4. Backup and restore:

   ```sh
   wrangler d1 export immigrant-os-db --output ./backups/d1-$(date +%F).sql
   wrangler d1 execute immigrant-os-db --file ./backups/d1-YYYY-MM-DD.sql
   # R2 is copied per object; script a list + copy, or use rclone with S3-compatible credentials.
   ```

5. Verify before opening the audience: run `npm test` (includes two-account D1/R2 isolation and session-mode auth), then a real external-viewer login trial through the wired IdP.

The sign-in flow that issues `immigrant_session` cookies is the one remaining code dependency for a direct deploy; it is not implemented because the identity provider has not been chosen.
