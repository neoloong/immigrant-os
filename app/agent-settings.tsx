"use client";
import { useEffect, useState, type FormEvent } from "react";
import { ConnectPromptCard, tokensApi, type AgentToken, type ConnectSession } from "./connect-prompt-card";

export { makeConnectTokenLabel } from "./connect-prompt-card";

export const formatTokenDate = (date: string) =>
  new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date(date));

export const formatTokenDateTime = (date: string) =>
  new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(date));

// "Connect your own AI assistant" section, shown on the Settings page.
// Tokens are account-wide (not per profile). The primary path is one-click:
// copy a ready-made prompt, paste it into the user's own agent, and the agent
// configures itself and verifies the connection (the Ashore pattern). That
// block is the shared ConnectPromptCard, which the signed-in Home page and
// the sign-in page also use, so the wording and the flow never drift.
// Manual token creation stays available under Advanced for agents that need
// the raw token or connector settings directly.
export default function AgentConnect() {
  const [now, setNow] = useState(() => Date.now());
  const [tokens, setTokens] = useState<AgentToken[]>([]);
  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState("read");
  const [secret, setSecret] = useState<{ value: string; id: string } | null>(null);
  const [message, setMessage] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // The connect prompt session lives here so refreshing or revoking a token
  // can drop a prompt whose token is no longer usable.
  const [connectSession, setConnectSession] = useState<ConnectSession | null>(null);
  // Set while the shared card mints a connect prompt, so the token list
  // controls stay disabled during that request.
  const [connectBusy, setConnectBusy] = useState(false);

  useEffect(() => {
    let active = true;
    tokensApi().then((data) => { if (active) { setTokens(data.tokens); setNow(Date.now()); setReady(true); } })
      .catch((error) => { if (active) setMessage(error.message); });
    return () => { active = false; };
  }, []);

  async function refreshTokens() {
    setRefreshing(true); setMessage("");
    try {
      const data = await tokensApi();
      const loaded: AgentToken[] = data.tokens;
      const refreshedAt = Date.now();
      const isInactive = (token?: AgentToken) => !token || Boolean(token.revokedAt) || new Date(token.expiresAt).getTime() <= refreshedAt;
      setTokens(loaded);
      setNow(refreshedAt);
      setReady(true);
      let cleared = false;
      if (connectSession && isInactive(loaded.find((token) => token.id === connectSession.tokenId))) {
        setConnectSession(null);
        cleared = true;
      }
      if (secret && isInactive(loaded.find((token) => token.id === secret.id))) {
        setSecret(null);
        cleared = true;
      }
      setMessage(
        cleared
          ? "Token list refreshed. Cleared an inactive token from this page."
          : "Token list refreshed.",
      );
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to refresh tokens."); }
    finally { setRefreshing(false); }
  }

  async function create(event: FormEvent) {
    event.preventDefault(); setBusy(true); setMessage("");
    try {
      const data = await tokensApi({ method: "POST", body: JSON.stringify({ label, scopes }) });
      setSecret({ value: data.token, id: data.agentToken.id });
      setTokens((current) => [data.agentToken, ...current]); setLabel(""); setNow(Date.now());
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to create token."); }
    finally { setBusy(false); }
  }
  async function revoke(id: string) {
    setBusy(true); setMessage("");
    try {
      await tokensApi({ method: "DELETE" }, `?id=${encodeURIComponent(id)}`);
      setTokens((current) => current.map((token) => token.id === id ? { ...token, revokedAt: new Date().toISOString() } : token));
      if (secret?.id === id) setSecret(null);
      if (connectSession?.tokenId === id) setConnectSession(null);
      setMessage("Token revoked. Your agent can no longer use it.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to revoke token."); }
    finally { setBusy(false); }
  }
  return <section className="section-block agent-settings" aria-labelledby="connect-agent-title">
    <div className="section-heading"><div><p className="eyebrow">Your own AI assistant</p><h2 id="connect-agent-title">Connect your own AI assistant</h2></div></div>
    <p>Connect an AI assistant you already use (for example Claude) so you can ask it about your saved cases, dates and checklist. Agents that can edit their own configuration can use the setup prompt below. A connected assistant can see every profile in this account. Tokens expire after 90 days; revoke access here whenever you need to.</p>
    {message && <p role="status" className="agent-notice">{message}</p>}

    <ConnectPromptCard
      tokens={tokens}
      ready={ready}
      session={connectSession}
      onSessionChange={setConnectSession}
      onTokenCreated={(token) => { setTokens((current) => [token, ...current]); setNow(Date.now()); }}
      onBusyChange={setConnectBusy}
      busy={busy || refreshing}
    />

    <details className="agent-advanced">
      <summary>Advanced: create a token manually</summary>
      <p>Use this only if your assistant asks for the raw token or connector settings itself. The full manual steps are in the <a href="/agents" target="_blank" rel="noreferrer">connection guide (new tab)</a>.</p>
      {secret && <section className="agent-secret" aria-label="New token">
        <h3>Copy your token now</h3><p>This is the only time it is shown. Copy it before leaving this page. Keep it in your agent’s private credential settings; never paste it into chat.</p>
        <code>{secret.value}</code><div className="agent-buttons">
          <button type="button" className="primary" onClick={async () => { try { await navigator.clipboard.writeText(secret.value); setMessage("Token copied."); } catch { setMessage("Copy was unavailable. Select the token and copy it manually."); } }}>Copy token</button>
          <button type="button" className="secondary" onClick={() => setSecret(null)}>I saved it — dismiss</button>
        </div></section>}
      <form onSubmit={(event) => void create(event)} className="agent-form">
        <label>Token label<input required maxLength={80} value={label} placeholder="My personal agent" onChange={(event) => setLabel(event.target.value)} /></label>
        <label>Permission<select value={scopes} onChange={(event) => setScopes(event.target.value)}><option value="read">Read only</option><option value="write">Read + write</option></select></label>
        <button className="primary" disabled={!ready || busy || !!secret || !label.trim()}>Create token</button>
      </form>
    </details>

    <div className="agent-token-head">
      <h3>Your tokens</h3>
      <button type="button" className="secondary" disabled={refreshing || busy || connectBusy} onClick={() => void refreshTokens()}>{refreshing ? "Refreshing…" : "Refresh list"}</button>
    </div>
    {ready && !tokens.length && <p>No assistants connected yet. Copy a connect prompt above to connect your first one.</p>}
    <div className="agent-token-list">{tokens.map((token) => <article key={token.id}>
      <div><h4>{token.label}</h4><p>{token.scopes === "write" ? "Read + write" : "Read only"} · {token.revokedAt ? "Revoked" : new Date(token.expiresAt).getTime() <= now ? "Expired" : "Active"}</p>
      <p>Last used: {token.lastUsedAt ? formatTokenDateTime(token.lastUsedAt) : "Never"}<br />Created: {formatTokenDateTime(token.createdAt)}<br />Expires: {formatTokenDate(token.expiresAt)}</p>{!token.revokedAt && new Date(token.expiresAt).getTime() <= now && <p>Expired. Copy a fresh connect prompt above to replace it.</p>}</div>
      {!token.revokedAt && <button type="button" className="secondary" disabled={busy} onClick={() => void revoke(token.id)}>Revoke<span className="visually-hidden"> {token.label}</span></button>}
    </article>)}</div>
  </section>;
}
