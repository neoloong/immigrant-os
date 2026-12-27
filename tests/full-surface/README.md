# Full-surface QA

This is layer three of the daily sweep. Run the protocol checks first, then the M1–M9 and W1–W4 journeys, then regenerate this inventory and exercise it. Compare yesterday's inventory with today's. A new route, control, method or tool needs an outcome even when no safe recipe exists. Keep the journey truth table independent from production answers.

## Setup and commands

Use a private worktree, the repository Node environment, Python 3.10+ and installed Google Chrome. Run one process at a time. From the repository root:

```sh
npm ci
python3 -m venv "$HOME/.venvs/ios-surface"
. "$HOME/.venvs/ios-surface/bin/activate"
python -m pip install playwright Pillow Appium-Python-Client
cd tests/full-surface
python -m unittest -v test_surface
python gen_inventory.py
python run_surface.py --leg web --crawl-only
python run_surface.py --leg web
python run_surface.py --leg api
python run_surface.py --leg mcp
python run_surface.py --leg shell --platform ios
python run_surface.py --leg shell --platform android
python run_surface.py --leg deletion
```

These are separate commands. Check the result before starting the next leg. For later disposable runs use `python run_surface.py --leg deletion --fresh-alias` instead of the last command. For unattended work run the chosen command under nohup with umask 077 and redirect both streams to a private local file. Disable tracing, debugging, HAR, video, automatic screenshots and device or proxy request logging. Never pass secrets as arguments.

## Inventory and evidence

The generator scans app page and route files, Worker dispatch, public HTML handlers and auth handlers. It imports AGENT_TOOLS via the checkout's tsx and compares every name, input schema and read-only hint with an anonymous production tools/list. Drift stops generation. MCP is counted separately. Static assets and text discovery documents are outside the HTML page count. The parser follows current TypeScript conventions. Review computed routes and new dispatch conventions when routing changes.

The web crawl refreshes inventory/inventory-YYYY-MM-DD.{json,md} with rendered controls, their page, replay steps and CSS locators. IDs use the route, view and locator rather than changing values. CSS fallbacks based on sibling position can change after a redesign. Public and C views are distinct. A page with a console failure can still supply controls. Crawl-only leaves operations pending. Re-running the generator resets the DOM list, so follow it with a crawl.

Each invocation reads runs/YYYY-MM-DD/results.json and checkpoints each outcome there. RESULTS.md counts PASS plus FAIL over all registered checks per leg, including separate anonymous and C calls, denial checks, device platforms and upload variants. 未验 means unverified. Exit 0 means all selected checks passed, 1 means failure and 2 means incomplete or stopped. Failures have reproduction instructions and provisional severity. Review impact before filing P0, P1 or P2. No product fixes or deployment belong here.

Resume the same command on the same local date. PASS and FAIL are terminal. Page opens and prerequisite navigation may repeat to refresh discovery. Preserve the dated directory for evidence. Never replay an interrupted destructive chain automatically. Reconcile the disposable account and any pending cleanup before a new run. When moving between machines, transfer only dated inventory and sanitized results under private controls, serially, with the same local date. Never synchronize credential files.

**Stop at any quota, claim limit or HTTP 429.** Leave queued checks unverified, record the limit and reset window in IMPL-REPORT.md, then wait for that window. Do not change accounts, providers, billing or dispatch channels. Check for interrupted cleanup before resuming.

## Account boundaries

- Production is fixed to https://immigrantos.com. Never write to personal or family profiles, upload real files, modify Access or use a personal browser session for the app.
- Provision the existing C bearer at tests/test-token-c and place the C primary profile ID, raw immigrant_session value and separate read bearer in runs/c-primary-id, runs/session-c and runs/test-token-c-read. Use regular private files with mode 600. Keep tests/test-token-c in the local Git exclude file. Never stage it. The other fixtures, inventory, screenshots and results are ignored. Use only the designated synthetic account. C writes require the pinned profile. Browser access additionally matches the profile set against MCP.
- For MCP truth checks derive runs/c-truth.json from tests/USER-JOURNEYS.md. Map each tool name to slash-separated paths and expected JSON values, for example `{"get_profile":{"/profile/lifecycleStage":"VISITOR"}}` only if the fixture specifies it. Array indices are numeric. Missing truth stays unverified. Serialize writes with other C users. Check rollback before continuing after an interruption.
- Web operations use fresh Chrome contexts. The network guard blocks generic writes. Specific recipes submit a synthetic case and test generated JPEG, PNG, PDF, fake JPEG and exactly 10 MiB JPEG uploads, verify download bytes and delete only owned rows. Unmapped mutations, external app handlers and credential forms remain unverified in web. Registration, code entry and deletion use the separate disposable workflow. API checks use a temporary member for reversible writes and validation-only probes for assistant and token inputs. C logout and deletion are held back.
- For mail use only an already authorized M6-1 Chrome Gmail session in slot zero with the test mailbox open and snippets visible. Set SURFACE_GMAIL_CDP to http://127.0.0.1:9222 with a private loopback connection to that session. Never expose remote debugging publicly. Search reads only the newest matching product sender, exact test recipient, subject and request time. Never copy codes to disk, logs, reports, screenshots or chat.
- Set SURFACE_A or SURFACE_B privately to the assigned synthetic alias. The runner pins their fingerprints and refuses other addresses. Verify the assumed A alias with the coordinator before device use. A must already have the spouse I-485 fixture IOE2626000001 and a future passport or visa date. Use a dedicated signed-out iOS simulator on M6-1 or Android AVD on M4-1 with an inspectable app WebView and fresh notification permission. Set SURFACE_UDID and use local Appium at port 4723 with XCUITest or UiAutomator2. Only set SURFACE_APPIUM_SILENT=1 after disabling command, driver and device logs and recording. Android needs private access to the same M6-1 mail session. The shell checks permission, pending count after restart, native clipboard, system browser handoff and sign-out.
- B is the reserved iosffb alias. First run attempts direct login. Fresh aliases append YYYYMMDD before the @. Only an empty account passes preflight. The runner seeds a member, case and generated file, checks a short-lived in-memory read credential, requests a deletion code and submits DELETE. It checks the browser marker before signing in again, rejects the old token, looks separately for confirmation mail, rejoins open beta and checks for empty records. No local token file is created. The browser closes even on failure. If deletion fails, reconcile any server-side token and test records before another run.
