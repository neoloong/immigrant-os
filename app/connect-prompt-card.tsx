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
          ? "Connect prompt copied again using the token created in this session. Select Create new connect prompt to connect another agent."
          : "Connect prompt copied. Now paste it into your own agent — it will set itself up and confirm the connection back to you.",
      );
    } catch {
      setMessage(
        reused
          ? "Select the prompt text below and copy it manually."
          : "The prompt is ready below. Select all of it and copy it, then paste it into your own agent.",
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
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to create the connect prompt."); }
    finally { setConnectBusy(false); onBusyChange?.(false); }
  }

  return <div className={variant === "inline" ? "connect-oneclick connect-oneclick-inline" : "connect-oneclick"}>
    <h3>Copy a setup prompt</h3>
    <p>Use this prompt with an agent that can edit its own configuration. Claude on the web or in Desktop chat cannot connect by pasting it into chat. Follow the <a href="/agents" target="_blank" rel="noreferrer">manual connector steps</a> instead.</p>
    {message && <p role="status" className="agent-notice">{message}</p>}
    <div className="scope-toggle" role="radiogroup" aria-label="Permission for the new connection">
      <label><input type="radio" name={scopeGroup} value="read" checked={scopes === "read"} onChange={() => setScopes("read")} /><span><b>Read only (recommended)</b>The assistant can read cases, dates, tasks and document names — it cannot change anything.</span></label>
      <label><input type="radio" name={scopeGroup} value="write" checked={scopes === "write"} onChange={() => setScopes("write")} /><span><b>Read + write</b>It can also correct dates or case status, mark tasks done, and add receipts when you confirm.</span></label>
    </div>
    <div className="agent-buttons">
      <button type="button" className="primary" disabled={disabled} onClick={() => void copyConnectPrompt()}>{connectBusy ? "Preparing…" : activeConnect ? "Copy connect prompt again" : "Copy connect prompt"}</button>
      {activeConnect && <button type="button" className="secondary" disabled={disabled} onClick={() => void copyConnectPrompt({ forceNew: true })}>Create new connect prompt</button>}
    </div>
    <p className="agent-form-hint">{activeConnect
      ? "This prompt contains the private token created in this session. Selecting Copy connect prompt again copies the same prompt without creating another token; select Create new connect prompt or switch permissions to mint a fresh token. Paste the prompt only into your own agent — treat it like a password, and do not share it publicly or with other people."
      : "Copying creates a fresh private token and a prompt that contains it. Paste the prompt only into your own agent — treat it like a password, and do not share it publicly or with other people."}</p>
    {activeConnect && <>
      <textarea className="connect-prompt" readOnly rows={14} value={activeConnect.prompt} aria-label="Your connect prompt" onFocus={(event) => event.target.select()} />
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
