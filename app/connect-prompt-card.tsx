"use client";
import { useEffect, useState } from "react";
import { buildConnectPrompt } from "../lib/connect-prompt";
import { clearDateRemindersOnAuthError } from "../lib/native-notifications";

// The one-click "connect your own AI" block. It is the single implementation
// of the copy-one-paste flow: Settings, the signed-in Home page and any
// future surface render this component, so the wording, the token minting
// path and the prompt template can never drift apart.
//
// Token minting never changes: POST /api/agent-tokens with a timestamped
// label, then buildConnectPrompt() with the fresh token. The prompt is only
// ever shown to the account holder who asked for it.

export type AgentToken = {
  id: string;
  label: string;
  scopes: "read" | "write";
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export type ConnectSession = { tokenId: string; scopes: "read" | "write"; prompt: string };

export async function tokensApi(init?: RequestInit, query = "") {
  const response = await fetch(`/api/agent-tokens${query}`, { ...init, cache: "no-store", headers: { "content-type": "application/json" } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    clearDateRemindersOnAuthError(response.status);
    throw new Error(data.error ?? "Unable to manage tokens.");
  }
  return data;
}

export function makeConnectTokenLabel(existingLabels: Iterable<string>, now = new Date()): string {
  const stamp = new Intl.DateTimeFormat("en-US", {
    month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  }).format(now);
  const base = `One-click connect · ${stamp}`.slice(0, 80);
  const used = new Set(existingLabels);
  if (!used.has(base)) return base;
  for (let suffix = 2; suffix < 1000; suffix++) {
    const tag = ` (${suffix})`;
    const candidate = `${base.slice(0, 80 - tag.length)}${tag}`;
    if (!used.has(candidate)) return candidate;
  }
  return base;
}

export type ConnectPromptCardProps = {
  // Existing account tokens. They are only read to give the new token a
  // label that no other token already uses.
  tokens: AgentToken[];
  // True once the token API answered, so the button is never offered before
  // the account's token list is known.
  ready: boolean;
  // The prompt session of this surface. The caller owns it so it can drop a
  // session whose token was revoked or expired elsewhere.
  session: ConnectSession | null;
  onSessionChange: (session: ConnectSession | null) => void;
  // Called with every freshly minted token so the caller can keep its token
  // list in sync.
  onTokenCreated?: (token: AgentToken) => void;
  // Set while the caller is busy (revoking or refreshing tokens).
  busy?: boolean;
  // Reports that a connect prompt is being minted, so the caller can keep its
  // own controls (Refresh list) disabled while that request is in flight.
  onBusyChange?: (busy: boolean) => void;
  // "inline" drops the card chrome so the block can sit inside another card
  // (the Home page) without a box inside a box.
  variant?: "card" | "inline";
  // Radio group name. Keep it stable so the scope choice is one group.
  scopeGroup?: string;
};

export function ConnectPromptCard({
  tokens,
  ready,
  session,
  onSessionChange,
  onTokenCreated,
  onBusyChange,
  busy = false,
  variant = "card",
  scopeGroup = "connect-scopes",
}: ConnectPromptCardProps) {
  const [scopes, setScopes] = useState<"read" | "write">("read");
  const [message, setMessage] = useState("");
  const [connectBusy, setConnectBusy] = useState(false);

  const activeConnect = session && session.scopes === scopes ? session : null;
  const disabled = !ready || connectBusy || busy;

  async function copyPromptToClipboard(prompt: string, reused: boolean) {
    try {
      await navigator.clipboard.writeText(prompt);
      setMessage(
        reused
          ? "Setup message copied again, with the same token. To connect another AI, select Create new setup message."
          : "Setup message copied. Now paste it into Codex, Claude Code or Google Antigravity. Your AI will try to set itself up, then tell you whether it connected.",
      );
    } catch {
      setMessage(
        reused
          ? "Copying did not work. Select the setup message below and copy it yourself."
          : "Your setup message is ready below. Select all of it, copy it, then paste it into Codex, Claude Code or Google Antigravity.",
      );
    }
  }

  async function copyConnectPrompt({ forceNew = false } = {}) {
    if (!forceNew && activeConnect) {
      await copyPromptToClipboard(activeConnect.prompt, true);
      return;
    }
    setConnectBusy(true); onBusyChange?.(true); setMessage("");
    try {
      const tokenLabel = makeConnectTokenLabel(tokens.map((token) => token.label));
      const data = await tokensApi({ method: "POST", body: JSON.stringify({ label: tokenLabel, scopes }) });
      const prompt = buildConnectPrompt(window.location.origin, data.token, scopes, data.agentToken.expiresAt);
      onSessionChange({ tokenId: data.agentToken.id, scopes, prompt });
      onTokenCreated?.(data.agentToken);
      await copyPromptToClipboard(prompt, false);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to create the setup message."); }
    finally { setConnectBusy(false); onBusyChange?.(false); }
  }

  return <div className={variant === "inline" ? "connect-oneclick connect-oneclick-inline" : "connect-oneclick"}>
    <h3>Copy this to your agent</h3>
    <p>Use an app that can add its own connectors. Pasting into a regular chat window will not connect.</p>
    <small className="connect-apps-label">Works with these agents</small>
    <ul className="connect-apps" aria-label="Personal agents">
      {/* simple-icons@15.0.0/icons/meta.svg */}
      <li><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6.915 4.03c-1.968 0-3.683 1.28-4.871 3.113C.704 9.208 0 11.883 0 14.449c0 .706.07 1.369.21 1.973a6.624 6.624 0 0 0 .265.86 5.297 5.297 0 0 0 .371.761c.696 1.159 1.818 1.927 3.593 1.927 1.497 0 2.633-.671 3.965-2.444.76-1.012 1.144-1.626 2.663-4.32l.756-1.339.186-.325c.061.1.121.196.183.3l2.152 3.595c.724 1.21 1.665 2.556 2.47 3.314 1.046.987 1.992 1.22 3.06 1.22 1.075 0 1.876-.355 2.455-.843a3.743 3.743 0 0 0 .81-.973c.542-.939.861-2.127.861-3.745 0-2.72-.681-5.357-2.084-7.45-1.282-1.912-2.957-2.93-4.716-2.93-1.047 0-2.088.467-3.053 1.308-.652.57-1.257 1.29-1.82 2.05-.69-.875-1.335-1.547-1.958-2.056-1.182-.966-2.315-1.303-3.454-1.303zm10.16 2.053c1.147 0 2.188.758 2.992 1.999 1.132 1.748 1.647 4.195 1.647 6.4 0 1.548-.368 2.9-1.839 2.9-.58 0-1.027-.23-1.664-1.004-.496-.601-1.343-1.878-2.832-4.358l-.617-1.028a44.908 44.908 0 0 0-1.255-1.98c.07-.109.141-.224.211-.327 1.12-1.667 2.118-2.602 3.358-2.602zm-10.201.553c1.265 0 2.058.791 2.675 1.446.307.327.737.871 1.234 1.579l-1.02 1.566c-.757 1.163-1.882 3.017-2.837 4.338-1.191 1.649-1.81 1.817-2.486 1.817-.524 0-1.038-.237-1.383-.794-.263-.426-.464-1.13-.464-2.046 0-2.221.63-4.535 1.66-6.088.454-.687.964-1.226 1.533-1.533a2.264 2.264 0 0 1 1.088-.285z"/></svg><strong>Muse</strong></li>
      <li><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/></svg><strong>ChatGPT</strong></li>
      <li><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z"/></svg><strong>Claude</strong></li>
      <li><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81"/></svg><strong>Gemini</strong></li>
    </ul>
    <p>Using Claude on the web or in Desktop chat? Follow the <a href="/agents" target="_blank" rel="noreferrer">manual connector steps</a> instead. Product names and logos belong to their owners. Immigrant OS is not affiliated with them.</p>
    {message && <p role="status" className="agent-notice">{message}</p>}
    <div className="scope-toggle" role="radiogroup" aria-label="Permission for the new connection">
      <label><input type="radio" name={scopeGroup} value="read" checked={scopes === "read"} onChange={() => setScopes("read")} /><span><b>Read only (recommended)</b>Your AI can read cases, dates, tasks and document names. It cannot change anything.</span></label>
      <label><input type="radio" name={scopeGroup} value="write" checked={scopes === "write"} onChange={() => setScopes("write")} /><span><b>Read + write</b>It can also correct dates or case status, mark tasks done, and add receipts when you confirm.</span></label>
    </div>
    <div className="agent-buttons">
      <button type="button" className="primary" disabled={disabled} onClick={() => void copyConnectPrompt()}>{connectBusy ? "Preparing…" : activeConnect ? "Copy setup message again" : "Copy setup message"}</button>
      {activeConnect && <button type="button" className="secondary" disabled={disabled} onClick={() => void copyConnectPrompt({ forceNew: true })}>Create new setup message</button>}
    </div>
    <p className="agent-form-hint">{activeConnect
      ? "Copying again reuses the same token. To create a new token now, select Create new setup message. For different permissions, change your selection, then select Copy setup message. The token expires after 90 days. Paste the message only into your own AI — treat it like a password, and do not share it publicly or with other people."
      : "For your first setup message, no token is created until you select Copy setup message. The setup message then carries a new private token that expires after 90 days. Paste it only into your own AI — treat it like a password, and do not share it publicly or with other people."}</p>
    {activeConnect && <>
      <textarea className="connect-prompt" readOnly rows={14} value={activeConnect.prompt} aria-label="Your setup message" onFocus={(event) => event.target.select()} />
      <div className="agent-buttons">
        <button type="button" className="secondary" disabled={disabled} onClick={() => void copyConnectPrompt()}>Copy again</button>
      </div>
    </>}
  </div>;
}

// A self-contained instance for surfaces that do not already manage the
// account's token list (the signed-in Home page). It loads the token list so
// the button is only offered once the API answered and so the new token gets
// a label no other token uses.
export function ConnectPromptPanel({ variant = "card" }: { variant?: "card" | "inline" }) {
  const [tokens, setTokens] = useState<AgentToken[]>([]);
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<ConnectSession | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    tokensApi().then((data) => { if (active) { setTokens(data.tokens ?? []); setReady(true); } })
      .catch((failure) => { if (active) setError(failure instanceof Error ? failure.message : "Unable to load your tokens."); });
    return () => { active = false; };
  }, []);
  return <>
    {error && <p role="status" className="agent-notice">{error}</p>}
    <ConnectPromptCard
      tokens={tokens}
      ready={ready}
      session={session}
      onSessionChange={setSession}
      onTokenCreated={(token) => setTokens((current) => [token, ...current])}
      variant={variant}
    />
  </>;
}
