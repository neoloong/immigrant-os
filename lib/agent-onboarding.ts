import { WAITLIST_HREF, publicPage } from "./public-pages";
import { loginHref } from "./login-next";
import { VISITOR_B1_B2_LABEL } from "./status-labels";
import { AGENT_PROMPT } from "./connect-prompt";

// The prompt itself lives in ./connect-prompt so the signed-in app, this
// guide and the public sign-in page can share it without an import cycle.
export { AGENT_PROMPT, buildConnectPrompt } from "./connect-prompt";

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}

export function agentDiscovery(origin: string, enabled: boolean) {
  return `# Immigrant OS\n\nA personal immigration record and task organizer. Dates, tasks and official sources only; no eligibility determinations or legal advice.\n\n- Agent guide: ${origin}/agents\n- Remote MCP: ${origin}/mcp\n- Availability: ${enabled ? "enabled" : "disabled pending operator activation"}\n- Transport: stateless Streamable HTTP (JSON responses), MCP 2025-11-25 (also 2025-03-26 and 2025-06-18).\n- Auth: Authorization: Bearer <personal agent token>. Create on the signed-in Settings page under Connect your own AI assistant. Tokens expire after 90 days and can be revoked. Never put a token in a URL. One deliberate exception: the setup message Immigrant OS generates for you carries a fresh token so your own agent can set itself up; paste it only into your own agent and never share it in public.\n- Read tools: list_profiles, get_profile, get_action_plan, get_calendar_export (iCalendar .ics export of open dated tasks), get_extension_helper (${VISITOR_B1_B2_LABEL} I-539 dates and checklist), list_documents (metadata only), list_cases (official links, no live fetch). Except list_profiles, tools accept an optional profile nickname or id (default: primary profile). list_profiles accepts no arguments.\n- Write tools: update_profile_dates, set_action_completed, add_case, update_case_status, delete_case; require write scope (includes read) and accept an optional profile nickname or id.\n- No eligibility determinations, legal advice, or legal filing deadline determinations. Tools and agents may repeat saved dates and existing planning references. No automatic scheduling.\n`;
}

// Standalone public HTML needs no authenticated app bundles or third-party assets.
export function agentGuide(origin: string, enabled: boolean) {
  const url = `${origin}/mcp`;
  const requestAccessHref = WAITLIST_HREF;
  const connectSignInHref = loginHref({ next: "connect" });
  const config = JSON.stringify({ mcpServers: { "immigrant-os": { type: "http", url, headers: { Authorization: "Bearer <PASTE_YOUR_TOKEN_HERE>" } } } }, null, 2);
  return publicPage("Use with your AI agent · Immigrant OS", `<main class="wrap prose agent-guide">
  <a class="back" href="/">← Back to Immigrant OS</a><h1>Use with your AI agent</h1>
  <p class="lead">This lets an AI assistant you already use, such as Claude, read the dates, tasks and USCIS receipts saved in your Immigrant OS account, so you can ask it questions about them. It can see every family profile in your account. It never sees the contents of your uploaded files.</p>
  <p class="notice"><strong>Open beta:</strong> ${enabled ? "Agent connections are enabled on this site." : "Agent connections are not enabled yet. The operator must enable them before you can connect."} Anyone can join from the home page. Dates, tasks and official sources only. This is not legal advice.</p>
  <p>Ready to connect? <a class="standalone-link" href="${connectSignInHref}">Sign in and open Connect in Settings</a>.</p>
  <h2>Paste this into Codex, Claude Code or Google Antigravity</h2>
  <p>Use an app that can add its own connectors. Pasting into a regular chat window will not connect.</p><ol>
  <li>Sign in to Immigrant OS and open the <strong>Settings</strong> page.</li>
  <li>Under <strong>Connect your own AI assistant</strong>, choose Read only (recommended) or Read + write, then click <strong>Copy setup message</strong>. This creates a fresh token that expires after 90 days and copies a ready-made setup message.</li>
  <li>Paste the setup message into one of the apps above. It gives your AI the server address and your token, and asks it to set itself up, verify the connection by calling <code>list_profiles</code> and <code>list_cases</code>, and report back what it can see.</li></ol>
  <p>Treat the setup message like a password: it carries a fresh token made for your account alone. Paste it only into your own AI. Never post it in a public place or share it with anyone else.</p>
  <p>Claude on the web or in Desktop chat cannot be connected by pasting this into chat; use the manual connector steps below. You can't connect by pasting this into ChatGPT on the web or the Gemini app. The starter message further down is already included at the end of the setup message.</p>
  <h2>Before you start: which assistants work</h2>
  <p>Your assistant must let you add a <strong>custom connector</strong> (also called a remote MCP server) and set a <strong>request header</strong> for it. Immigrant OS uses a personal access token in that header, not a “Sign in with…” button. Claude and Cowork custom connectors are described below. If your assistant has no place to enter a request header, it can’t connect yet.</p>
  <h2>Your connector address (MCP URL)</h2><pre>${escapeHtml(url)}</pre>
  <h2>Manual setup: connect Claude or Cowork</h2><ol>
  <li>Sign in to Immigrant OS, open the <strong>Settings</strong> page, and in the Connect section under <strong>Advanced</strong> create a token manually. Start with Read only; choose Read + write only if your assistant should update records. Copy the token right away: it is shown once and expires after 90 days.</li>
  <li>In Claude or Cowork, open <strong>Customize → Connectors → Add custom connector</strong>. Name it <strong>Immigrant OS</strong> and paste the connector address above.</li>
  <li>If authentication offers <strong>API key</strong>, select it, paste the token alone, and choose <strong>Send as: Authorization: Bearer</strong> (Claude adds the prefix). Do not choose No sign-in in this dialog: it hides the header settings. If there is no API key option, choose <strong>No sign-in</strong>, then open <strong>Request headers</strong> (under Advanced if needed): name <code>Authorization</code>, value <code>Bearer YOUR_TOKEN</code>. Save the connector.</li>
  <li>To change an existing connector’s authentication, remove it and add it again with the updated settings.</li>
  <li>Turn the connector on in a conversation and paste the starter message below. Use a personal connector; an organization-shared connector with a fixed token may give other members access to your account.</li></ol>
  <p>See <a href="https://claude.com/docs/connectors/custom/add-unlisted">Claude’s current connector instructions</a>. Organization settings can limit connector access. The connector address must be reachable from your assistant’s service; ask the site operator if you see a sign-in page instead of a connector response.</p>
  <h2>Ready-to-paste starter message</h2><p>Select this message, copy it, and paste it into your AI conversation. It contains no token.</p><textarea readonly aria-label="Starter message">${escapeHtml(AGENT_PROMPT)}</textarea>
  <h2>What your assistant can do</h2><p>With a Read only token it can list your family profiles (<code>list_profiles</code>) and read each profile’s dates (<code>get_profile</code>), action plan (<code>get_action_plan</code>), document names (<code>list_documents</code>) and saved receipts (<code>list_cases</code>). It can export open dated tasks as a calendar file (<code>get_calendar_export</code>), and for a ${VISITOR_B1_B2_LABEL} profile it can read the extension-of-stay helper (<code>get_extension_helper</code>).</p>
  <p>Except <code>list_profiles</code>, which accepts no arguments, tools use your primary profile unless you select another profile by nickname or id.</p>
  <p>With a Read + write token it can also change dates (<code>update_profile_dates</code>), mark a task done or reopen it (<code>set_action_completed</code>), add a case (<code>add_case</code>), record a case status you confirmed on the official USCIS page (<code>update_case_status</code>), and delete a case (<code>delete_case</code>). It does not read file contents or fetch live USCIS case status.</p>
  <h2>Manage access</h2><p>Read tokens access saved records. Read + write tokens can also change date/status fields, mark tasks done, add receipts, update a case’s recorded status, and delete a case. Revoke tokens in the Settings page’s Connect section; create a replacement when a token expires. Weekly checks need a schedule in your agent; Immigrant OS does not run them automatically.</p>
  <details><summary>Advanced: generic MCP client configuration</summary><p>For other clients that support HTTP servers and request headers; adapt the config keys to your client. Store the token in the client’s private credential settings; never commit it to a repository or post it anywhere public.</p><p>The setup message described at the top of this page is the one deliberate exception: Immigrant OS makes it for you alone with a fresh token inside, so pasting it into your own AI is exactly what it is for; keep it out of public places.</p><pre>${escapeHtml(config)}</pre></details>
  <h2>What it is not</h2><ul>
  <li><strong>Not a law firm.</strong> Immigrant OS is not a law firm and is not affiliated with USCIS or any government agency.</li>
  <li><strong>No legal advice.</strong> Nothing in the app is legal advice. For questions about your case, talk to a qualified immigration attorney.</li>
  <li><strong>It tracks, it does not judge.</strong> It displays dates you enter and app-generated planning references. It does not determine your legal filing deadline or eligibility. Verify dates and requirements against official sources.</li></ul>
  <p class="agent-links"><a href="${connectSignInHref}">Sign in</a> · <a href="/privacy">Privacy</a> · <a href="${requestAccessHref}">Join open beta</a></p>
  </main>`, undefined, "en", connectSignInHref);
}
