# Immigrant OS

Immigrant OS is a private web workspace for immigrant families in the US to organize their paperwork. Add your own family profiles, dates, receipt numbers, case status history, and document copies. You can connect your own AI agent to work with your saved records through MCP.

The open beta is free. Sign up with your email on the home page for immediate access, then sign in with a one-time email code. [Immigrant OS](https://immigrantos.com)

## What it does not do

- There is no live USCIS lookup or automatic sync. You enter case status yourself, and saved receipt numbers link to official USCIS pages for status checks.
- The in-product Assistant uses fixed rules and does not use a language model.
- The web app has no scheduled reminder service or notice OCR. New native builds can offer opt-in local date reminders; the existing TestFlight 1.1(3) build does not include the plugin.
- Immigrant OS provides no legal advice or determinations of eligibility or legal filing deadlines.
- Planning dates and checklist items come from your entries. Use them as planning cues only and verify filing deadlines independently.

## What works today

- Switch between family profiles in one account. Profile categories include Student (F-1), H-1B / H-4, Green Card process, Green Card, Citizenship, and Visitor (B-1/B-2). Each category is in beta and covers a limited set of administrative checks.
- Record dates, receipt numbers, and case status history. Store copies of documents as PDF, JPEG, or PNG files up to 10 MB each.
- Build a checklist from the dates you enter, with links to official sources where available. Export open dated actions as an all-day `.ics` snapshot with calendar alarms and planning-window events where applicable. Alarms are handled by your calendar app after import; later edits do not auto-sync. Calendar export does not schedule app notifications. Supported app builds offer separate opt-in device reminders in Settings. For each due date, the file includes two alarms (`VALARM`), one on the morning seven days before and one on the morning of the due date. When a planning window has an opening date, the file includes a separate event for that date. Calendar apps may handle alarms differently. Imports into Apple Calendar and Google Calendar are unverified. Later edits do not sync to your calendar.
- Ask the in-product Assistant about your saved records. It uses fixed rules, cites sources where available, and tells you when it cannot answer.

## Waiting on a case

Open **Waiting too long?** on a case card. The read-only checklist counts local calendar days from the **Received Date** you enter and cannot tell whether your case is overdue.

1. Find your case inquiry date. [USCIS processing times](https://egov.uscis.gov/processing-times/)
2. Once past that date, submit a USCIS service request or contact USCIS.
3. For urgent cases, USCIS decides expedite requests at its discretion and requires evidence. Paid premium processing is limited to designated categories and excludes I-485.
4. Ask your congressional office about casework. It can inquire about your case and cannot compel agency action.
5. Consider CIS Ombudsman assistance once you meet its waiting requirements.

A collapsed section describes the White House **Help with a Federal Agency** form. USCIS does not list it as an escalation channel. The form offers no shortcut, priority, or guaranteed timeline or outcome. You can copy facts you entered. The app does not draft letters or send anything on your behalf.

## Connect your own AI agent

1. **Sign up and create a profile in the web app.** MCP needs an existing profile. [Open Immigrant OS](https://immigrantos.com)
2. **Open the connection settings and choose a token scope.** Go to **Settings → Connect your own AI assistant**. The **Connect your own AI** button on the **Assistant** page takes you to the same section. A read-only token gives access to seven read tools. A read+write token gives access to all twelve tools, including tools to update profile dates, mark actions complete, and add, update, or delete case records. Tokens are stored as hashes, expire after 90 days, and can be revoked.
3. **Configure your client.** The remote Streamable HTTP endpoint is `https://immigrantos.com/mcp`. Your client must support remote MCP with a custom `Authorization: Bearer <token>` header. OAuth-only connectors cannot connect.
   - For an agent that can configure its own MCP connections, **Copy setup message** creates a fresh token and copies a message to paste into your agent. You may need to start a new session or restart the client to load the connection. [Starter message reference](docs/agent-prompt.md)
   - For Claude web or Desktop, follow the manual setup guide for your connector dialog and enter the static Authorization header. The manual setup paths for Claude web and Desktop have yet to be walkthrough-tested. [Connection guide](https://immigrantos.com/agents) · [MCP reference](docs/agent-mcp.md)

The protocol and SDK tests pass. On December 11, 2026, two separate checks ran against production.

- In the browser, a new synthetic account went through sign-up, one-time email code sign-in, profile creation, and **Copy setup message** (then labeled differently). The fresh token went unused for MCP and was revoked in the UI.
- In a separate Claude Code session, an existing test account used its existing token to connect to the production MCP endpoint. All 12 tools appeared, and the read-only calls `list_profiles` and `list_cases` succeeded.

Signed-in end-to-end testing of the case wait panel in production with a synthetic account is pending. Testing on physical devices is pending.

## Privacy

The app runs on a Cloudflare Worker. Account records live in Cloudflare D1, and uploaded files live in Cloudflare R2. Your data is tied to your account and is accessible to you when signed in or to an agent you connect, within its token scope. MCP exposes document metadata only. We never sell your data. Your data is not end-to-end encrypted. This branch adds self-service account deletion in Settings, with a fresh email code and typed confirmation, plus public `/delete-account` and `/support` pages. These changes require deployment before they are available on the live site. [Privacy](https://immigrantos.com/privacy)

## Disclaimer

Immigrant OS is an independent software project. It has no affiliation with USCIS or any government agency and provides no legal services, legal advice, or eligibility determinations about applying, filing, working, traveling, or remaining in the US. Dates and checklist items are planning cues computed from what you enter. Verify filing deadlines independently. For a specific case, consult a qualified immigration attorney, accredited representative, DSO, or employer counsel, as appropriate.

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
