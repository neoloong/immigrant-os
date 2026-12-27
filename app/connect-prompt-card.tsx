"use client";
import { useEffect, useId, useState } from "react";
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
  const museGradientId = useId();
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
      {/* muse.ai official icon */}
      <li><svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">
        <path d="M24.6257 16.1214C28.2365 16.1214 30.8187 18.9408 30.8187 23.3643C30.8185 27.7868 30.1055 31.7765 28.9225 40.2466C28.0743 46.1813 26.62 55.2418 26.0132 59.0088C27.1782 56.7815 29.9074 51.5757 30.3914 50.5982C36.1081 39.061 42.0657 28.7544 43.7826 26.0254C46.0594 22.382 48.062 20.9229 51.1597 20.9229C52.7685 20.923 54.6826 21.7357 55.6315 22.819C56.9178 24.2895 57.1859 26.6602 57.1411 29.244C57.0738 33.2073 56.5599 39.5264 55.8553 46.5698C55.5416 49.7057 54.9365 56.1066 54.5288 60.4004C58.1883 53.8532 64.9609 41.8109 67.6921 37.6058C70.0727 33.9402 72.466 31.5797 75.6836 31.5796C78.4595 31.5796 81.8809 33.5416 81.6772 38.7573C81.3774 46.4556 80.2673 63.2232 79.7607 70.7479C83.1662 65.7913 87.6377 58.4543 89.3148 55.6966C91.0104 52.908 92.75 50.6542 95.3898 50.5778C98.0987 50.4995 99.913 52.341 99.9959 55.1839C100.078 58.0277 98.3835 61.2256 96.1344 64.856C93.6937 68.7957 90.9621 73.0123 87.6383 76.9491C84.3148 80.8856 81.2604 83.8782 76.5991 83.8786C72.4243 83.8786 69.4869 81.1043 69.283 76.0254C69.1768 73.364 69.6804 67.6405 70.0602 63.1673C70.5 57.9875 71.0315 52.9861 71.403 49.6786C67.7337 56.3979 60.0101 70.4676 56.5348 75.9603C53.1343 81.3339 51.4774 83.2269 47.8882 83.2275C44.2977 83.2275 42.7226 80.6416 42.6717 76.7497C42.6142 72.5285 45.7852 47.1821 46.8587 38.737C45.1183 42.4616 40.839 51.6056 38.1551 57.0435C35.5587 62.3055 31.204 71.3978 28.0436 76.6357C25.7668 80.4094 23.2092 83.2273 19.4173 83.2275C15.6252 83.2275 13.4847 80.6784 13.4847 76.5788C13.4847 72.4794 14.6716 65.6492 15.9465 57.1777C16.5839 53.0781 17.3108 48.6133 18.1315 43.8761C18.7324 40.448 19.7764 34.4169 20.4183 30.7129C17.502 35.2539 12.2536 43.4278 10.6567 45.8903C8.88113 48.6291 7.28747 50.626 4.64681 50.6266C1.7329 50.6266 0.000532901 48.3522 0 45.7113C0 43.0703 1.34323 41.0344 3.52376 37.4512C6.32403 32.8465 11.3578 26.57 14.1154 23.2747C17.3656 19.3912 20.6139 16.1219 24.6257 16.1214Z" fill={`url(#${museGradientId})`} />
        <defs>
            <linearGradient id={museGradientId} x1="133.245" y1="109.046" x2="24.9203" y2="-12.5565" gradientUnits="userSpaceOnUse">
              <stop offset="0.254808" stopColor="#0082FB" style={{ stopColor: "color(display-p3 0.0000 0.5098 0.9843)", stopOpacity: 1 }}/>
              <stop offset="0.697115" stopColor="#0064E0" style={{ stopColor: "color(display-p3 0.0000 0.3922 0.8784)", stopOpacity: 1 }}/>
              <stop offset="1" stopColor="#0040DC" style={{ stopColor: "color(display-p3 0.0000 0.2510 0.8627)", stopOpacity: 1 }}/>
            </linearGradient>
        </defs>
      </svg><strong>Muse</strong></li>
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
