# Immigrant OS

Immigrant OS helps immigrants keep their own U.S. immigration dates, checklist, USCIS receipts, and documents in one place, for themselves and their family. Start with a nickname and the dates you know; add details later.

It runs on Cloudflare (Worker + D1 + R2) at **https://immigrantos.com**. The earlier ChatGPT Sites address is legacy and stays owner-private.

## Access

Immigrant OS is in open beta. Leave your email on the home page and access opens right away. Sign in with a one-time code sent to your email. Cloudflare Access on the workers.dev address remains as a fallback sign-in path.

## What works today

- **Family profiles.** Keep several family-member profiles in one account and switch between them with the family switcher. Categories: F-1 / OPT, H-1B / H-4, green-card process, permanent residence (LPR), citizenship, and visitor (B1/B2). Visitor profiles include I-94 and Form I-539 extension-of-stay scheduling actions. Each category is beta and covers a limited set of administrative checks.
- **Lifecycle checklist.** Built from the dates you enter. Each action links to an official source. Mark actions complete or reopen them; changing an action's date creates a new completion key.
- **Cases.** Save USCIS receipt numbers and open the official USCIS case-status pages. Statuses are not updated automatically.
- **Files.** Upload, download, and delete PDF, JPEG, and PNG files, up to 10 MB each, isolated per account. Uploads are optional; profile dates are entered manually.
- **Calendar.** Export open, dated actions as an all-day `.ics` snapshot with calendar alarms and planning-window events where applicable. Your calendar app handles imported alarms; behavior varies by app. Later edits do not auto-sync, and Immigrant OS itself sends no reminders.
- **Assistant.** Ask about your own saved data and get answers with sources. The paid language-model mode is currently off in production, so answers come from the deterministic rule-based engine.
- **Agent connections.** A remote MCP endpoint at `/mcp` lets your own AI agent read and update your data with a personal agent token (stored hashed, revocable, 90-day expiry, read or write scope). Tools cover profiles, the action plan, documents, cases, and calendar export. See the public `/agents` guide, `/llms.txt`, [agent setup](docs/agent-mcp.md), and the [starter prompt](docs/agent-prompt.md).

**Not available:** scheduled reminders, automatic USCIS status updates, OCR of notices, and AI answers in production. A Capacitor mobile shell exists and iOS builds are in TestFlight testing only; there is no public app-store release.

## Privacy

Your data is not sold. Profiles, receipts, checklist completion records, and files are scoped to your signed-in account. File listing, download, and deletion check account ownership; stored files use an account-specific object-key prefix. These controls depend on the sign-in system and private storage configuration. They are not end-to-end encryption.

Local development uses a shared preview identity, so use synthetic data locally.

## Disclaimer

Immigrant OS is not a law firm and does not provide legal advice or determine eligibility to apply, file, work, travel, or remain in the United States. Dates and checklist planning cues are based on user-entered data and official sources linked in-product; they are not verified filing deadlines. No scheduled reminder service is provided.

Check the current official instructions and your records. For individual advice, consult a qualified immigration attorney, accredited representative, DSO, or employer counsel as appropriate. The [content audit](docs/content-audit.md) records source coverage and wording that still needs review.

## Run locally

Use Node.js **22.13.0 or later** and npm on macOS or Linux. From the repository root:

```sh
npm ci
npm run dev
```

Open the localhost URL printed by Vite. The development server emulates D1 and R2 locally and uses a preview account on localhost; it does not require a Cloudflare login.

```sh
npm run build
npm test
npx tsc --noEmit
```

`npm test` rebuilds before running the tests. `npm run db:generate` generates SQL migrations after schema edits; it does not apply them. The legacy `npm run install:ci` helper is Linux-only.

## Hosting and operations

A GitHub push does not deploy. Deployment, migrations, secrets, and Access configuration are covered in the [Cloudflare hosting guide](docs/cloudflare-hosting.md) and [operations](docs/operations.md). The mobile shell is described in [mobile app](docs/mobile-app.md).
