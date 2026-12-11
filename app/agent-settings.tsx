"use client";
import { useEffect, useState, type FormEvent } from "react";
import { buildConnectPrompt } from "../lib/agent-onboarding";

type Token = { id: string; label: string; scopes: "read" | "write"; createdAt: string; expiresAt: string; lastUsedAt: string | null; revokedAt: string | null };
async function tokensApi(init?: RequestInit, query = "") {
  const response = await fetch(`/api/agent-tokens${query}`, { ...init, cache: "no-store", headers: { "content-type": "application/json" } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Unable to manage tokens.");
  return data;
}
// Dates only (no seconds) so the token list stays readable.
const dateTime = (date: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date(date));

// "Connect your own AI assistant" section, shown on the Assistant page.
// Tokens are account-wide (not per profile). The primary path is one-click:
// copy a ready-made prompt, paste it into the user's own agent, and the agent
// configures itself and verifies the connection (the Ashore pattern). Manual
// token creation stays available under Advanced for agents that need the raw
// token or connector settings directly.
export default function AgentConnect() {
  const [now] = useState(() => Date.now());
  const [tokens, setTokens] = useState<Token[]>([]);
  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState("read");
  const [secret, setSecret] = useState<{ value: string; id: string } | null>(null);
  const [message, setMessage] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [connectScopes, setConnectScopes] = useState<"read" | "write">("read");
  const [connectPrompt, setConnectPrompt] = useState("");
  const [connectBusy, setConnectBusy] = useState(false);

  useEffect(() => {
    let active = true;
    tokensApi().then((data) => { if (active) { setTokens(data.tokens); setReady(true); } })
      .catch((error) => { if (active) setMessage(error.message); });
    return () => { active = false; };
  }, []);

  async function copyConnectPrompt() {
    setConnectBusy(true); setMessage("");
    try {
      const today = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date());
      const data = await tokensApi({ method: "POST", body: JSON.stringify({ label: `One-click connect · ${today}`, scopes: connectScopes }) });
      const prompt = buildConnectPrompt(window.location.origin, data.token, connectScopes, data.agentToken.expiresAt);
      setConnectPrompt(prompt);
      setTokens((current) => [data.agentToken, ...current]);
      try {
        await navigator.clipboard.writeText(prompt);
        setMessage("Connect prompt copied. Now paste it into your own agent — it will set itself up and confirm the connection back to you.");
      } catch {
        setMessage("The prompt is ready below. Select all of it and copy it, then paste it into your own agent.");
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to create the connect prompt."); }
    finally { setConnectBusy(false); }
  }

  async function create(event: FormEvent) {
    event.preventDefault(); setBusy(true); setMessage("");
    try {
      const data = await tokensApi({ method: "POST", body: JSON.stringify({ label, scopes }) });
      setSecret({ value: data.token, id: data.agentToken.id });
      setTokens((current) => [data.agentToken, ...current]); setLabel("");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to create token."); }
    finally { setBusy(false); }
  }
  async function revoke(id: string) {
    setBusy(true); setMessage("");
    try {
      await tokensApi({ method: "DELETE" }, `?id=${encodeURIComponent(id)}`);
      setTokens((current) => current.map((token) => token.id === id ? { ...token, revokedAt: new Date().toISOString() } : token));
      if (secret?.id === id) setSecret(null);
      setMessage("Token revoked. Your agent can no longer use it.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to revoke token."); }
    finally { setBusy(false); }
  }
  return <section className="section-block agent-settings" aria-labelledby="connect-agent-title">
    <div className="section-heading"><div><p className="eyebrow">Your own AI assistant</p><h2 id="connect-agent-title">Connect your own AI assistant</h2></div></div>
    <p>Connect an AI assistant you already use (for example Claude) so you can ask it about your saved cases, dates and checklist. Agents that can edit their own configuration can use the setup prompt below. A connected assistant can see every profile in this account. Tokens expire after 90 days; revoke access here whenever you need to.</p>
    {message && <p role="status" className="agent-notice">{message}</p>}

    <div className="connect-oneclick">
      <h3>Copy a setup prompt</h3>
      <p>Use this prompt with an agent that can edit its own configuration. Claude on the web or in Desktop chat cannot connect by pasting it into chat. Follow the <a href="/agents" target="_blank" rel="noreferrer">manual connector steps</a> instead.</p>
      <div className="scope-toggle" role="radiogroup" aria-label="Permission for the new connection">
        <label><input type="radio" name="connect-scopes" value="read" checked={connectScopes === "read"} onChange={() => setConnectScopes("read")} /><span><b>Read only (recommended)</b>The assistant can read cases, dates, tasks and document names — it cannot change anything.</span></label>
        <label><input type="radio" name="connect-scopes" value="write" checked={connectScopes === "write"} onChange={() => setConnectScopes("write")} /><span><b>Read + write</b>It can also correct dates or case status, mark tasks done, and add receipts when you confirm.</span></label>
      </div>
      <button className="primary" disabled={!ready || connectBusy} onClick={() => void copyConnectPrompt()}>{connectBusy ? "Preparing…" : "Copy connect prompt"}</button>
      <p className="agent-form-hint">Each copy creates a fresh token and a prompt that contains it. Paste the prompt only into your own agent — treat it like a password, and do not share it publicly or with other people.</p>
      {connectPrompt && <>
        <textarea className="connect-prompt" readOnly rows={14} value={connectPrompt} aria-label="Your connect prompt" onFocus={(event) => event.target.select()} />
        <div className="agent-buttons">
          <button className="secondary" onClick={async () => { try { await navigator.clipboard.writeText(connectPrompt); setMessage("Connect prompt copied again."); } catch { setMessage("Select the prompt text and copy it manually."); } }}>Copy again</button>
        </div>
      </>}
    </div>

    <details className="agent-advanced">
      <summary>Advanced: create a token manually</summary>
      <p>Use this only if your assistant asks for the raw token or connector settings itself. The full manual steps are in the <a href="/agents" target="_blank" rel="noreferrer">connection guide (new tab)</a>.</p>
      {secret && <section className="agent-secret" aria-label="New token">
        <h2>Copy your token now</h2><p>This is the only time it is shown. Copy it before leaving this page. Keep it in your agent’s private credential settings; never paste it into chat.</p>
        <code>{secret.value}</code><div className="agent-buttons">
          <button className="primary" onClick={async () => { try { await navigator.clipboard.writeText(secret.value); setMessage("Token copied."); } catch { setMessage("Copy was unavailable. Select the token and copy it manually."); } }}>Copy token</button>
          <button className="secondary" onClick={() => setSecret(null)}>I saved it — dismiss</button>
        </div></section>}
      <form onSubmit={(event) => void create(event)} className="agent-form">
        <label>Token label<input required maxLength={80} value={label} placeholder="My personal agent" onChange={(event) => setLabel(event.target.value)} /></label>
        <label>Permission<select value={scopes} onChange={(event) => setScopes(event.target.value)}><option value="read">Read only</option><option value="write">Read + write</option></select></label>
        <button className="primary" disabled={!ready || busy || !!secret || !label.trim()}>Create token</button>
      </form>
    </details>

    <h3>Your tokens</h3>
    {ready && !tokens.length && <p>No assistants connected yet. Copy a connect prompt above to connect your first one.</p>}
    <div className="agent-token-list">{tokens.map((token) => <article key={token.id}>
      <div><h3>{token.label}</h3><p>{token.scopes === "write" ? "Read + write" : "Read only"} · {token.revokedAt ? "Revoked" : new Date(token.expiresAt).getTime() <= now ? "Expired" : "Active"}</p>
      <p>Last used: {token.lastUsedAt ? dateTime(token.lastUsedAt) : "Never"}<br />Created: {dateTime(token.createdAt)}<br />Expires: {dateTime(token.expiresAt)}</p>{!token.revokedAt && new Date(token.expiresAt).getTime() <= now && <p>Expired. Copy a fresh connect prompt above to replace it.</p>}</div>
      {!token.revokedAt && <button className="secondary" disabled={busy} onClick={() => void revoke(token.id)}>Revoke<span className="visually-hidden"> {token.label}</span></button>}
    </article>)}</div>
  </section>;
}
