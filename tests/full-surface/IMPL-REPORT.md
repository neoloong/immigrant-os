# Full-surface implementation report · 2026-12-26 PT

The implementation branch was full-surface-test-module at b3b5bf4174f881526965961a2fff018eb14b7e93. Merge commit 8a8dd9b1f6088f1667605d7607c8c31cf031ac89 has origin/main c4ca76e as its first parent. This report follows the merge so it can record that hash. Integration used the isolated worktree without editing the shared main checkout. All shipped changes are under tests/full-surface. No deployment, Access change, credential acquisition, test-account mutation or provider switch occurred.

## Evidence

- Ran gen_inventory.py against the checkout and anonymous production tools/list. A second comparison reproduced the same static records. Six HTML routes came from app/page.tsx, Worker public dispatch, the agent guide and the branded login handler. There were 30 method/path pairs on 18 distinct HTTP paths, 17 pairs from app route handlers and 13 from Worker and library handlers. All 12 production tools matched lib/mcp.ts by name, input schema and read-only flag.
- Headless Chrome crawl found 92 public controls. The counts were 20 on /, 15 on /agents, 15 on /auth/login, 12 on /delete-account, 13 on /privacy and 17 on /support. Local files are inventory/inventory-2026-12-26.json and .md, runs/2026-12-26/results.json, RESULTS.md and six masked screenshots. Generated evidence remains private in the implementation worktree.
- **P2** All six public pages returned HTTP 200 with visible content and failed the strict console check. A separate clean Chrome visit to each reproduced a Content Security Policy error blocking the static.cloudflareinsights.com beacon. Open any inventoried page in a fresh Chrome context and inspect console errors on load. No policy was changed. The 92 operations are unverified in this crawl-only run.
- npm ci succeeded. npm test passed 772/772 with no skips or cancellations, matching the baseline. npx tsc --noEmit exited 0. Seven separate Python offline tests passed, including fixture access, synthetic files, recipient restrictions, checkpoint redaction, cap propagation and rollback. The product test glob excludes the module. Git diff whitespace checks passed.

## Entry points

From tests/full-surface after the README setup:

```sh
python gen_inventory.py
python run_surface.py --leg web --crawl-only
python run_surface.py --leg web
python run_surface.py --leg api
python run_surface.py --leg mcp
python run_surface.py --leg shell --platform ios
python run_surface.py --leg shell --platform android
python run_surface.py --leg deletion
python run_surface.py --leg deletion --fresh-alias
```

Use B directly on the first deletion run. The final command is for a later date.

## Verification boundaries

Only anonymous metadata and public rendering were exercised live. Authenticated Chrome, API calls, MCP tool calls, shell and destructive workflows have no live pass claim. The C token, session and journey table were absent. Read truth comparisons require the private expected values described in README. Generic web writes are denied except scoped recipes. Unmapped controls remain visible as 未验. The parser follows the current dispatch syntax and the crawler limits nested UI replay to two steps.

The VM L3 document was unavailable. The shell implementation follows the supplied summary and assumes the synthetic iosffa alias for A, which must be confirmed before use. It needs isolated Appium devices, local iOS and M4-1 Android, and read-only access to M6-1 Chrome Gmail snippets. Neither Appium nor the Android bridge was available here. No mailbox was accessed. The deletion runner requires an empty B or dated alias and keeps its token in memory only. The current mailer exposes a deletion-code message. A separate post-deletion success message was not evident in source and is checked independently. Interrupted destructive chains require reconciliation before reuse.

No quota or claim cap was encountered.
