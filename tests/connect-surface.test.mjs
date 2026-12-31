import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importTs } from "./helpers/ts-module.mjs";

// "Connect Your Own AI" must be reachable from the signed-in Home page and
// from the sign-in page, not only from the bottom of Settings. The block
// itself is one shared component (app/connect-prompt-card.tsx); these tests
// lock the three surfaces, the shared implementation and the sign-in page's
// security headers.
const root = resolve(import.meta.dirname, "..");
const read = (path) => readFile(join(root, path), "utf8");
const cache = join(root, "node_modules/.cache");
await mkdir(cache, { recursive: true });

const [pageSource, agentSettingsSource, cardSource] = await Promise.all([
  read("app/page.tsx"),
  read("app/agent-settings.tsx"),
  read("app/connect-prompt-card.tsx"),
]);

// --- Static render bundle (real React) -------------------------------------
const staticDir = await mkdtemp(join(cache, "connect-surface-static-"));
let components;
try {
  await build({
    stdin: {
      contents: `${pageSource}\nexport { HomeView, SettingsPage };\nexport { ConnectPromptCard, ConnectPromptPanel } from "./connect-prompt-card";`,
      loader: "tsx",
      resolveDir: join(root, "app"),
    },
    bundle: true,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    packages: "external",
    outfile: join(staticDir, "components.mjs"),
  });
  components = await import(pathToFileURL(join(staticDir, "components.mjs")).href);
} finally {
  await rm(staticDir, { recursive: true, force: true });
}

const render = (name, props) => renderToStaticMarkup(React.createElement(components[name], props));
const noop = () => {};
const person = { name: "Alex", possessive: "Alex’s", possessiveCap: "Alex’s", isSelf: true, named: true };
const profile = { id: "self", displayName: "Alex Example", isPrimary: true, stage: "H1B" };
const homeProps = { profile, person, plan: null, documents: [], cases: [], onNavigate: noop, onEdit: noop };

// The connect block on Home, cut out of the rendered page.
function homeConnectBlock(html) {
  const start = html.indexOf('<section class="home-card" aria-labelledby="home-connect">');
  assert.ok(start >= 0, "the Home page must render a Connect your own AI section");
  const end = html.indexOf("</section>", start);
  assert.ok(end > start, "the Home connect section must be closed");
  return html.slice(start, end);
}

// --- Interactive bundle (lightweight hook harness) --------------------------
const liveDir = await mkdtemp(join(cache, "connect-surface-live-"));
let live;
try {
  await build({
    stdin: { contents: `export { ConnectPromptCard, ConnectPromptPanel } from "./connect-prompt-card";`, loader: "tsx", resolveDir: join(root, "app") },
    bundle: true,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    packages: "external",
    outfile: join(liveDir, "card.mjs"),
    plugins: [{
      name: "connect-hooks",
      setup(builder) {
        builder.onResolve({ filter: /^react$/ }, () => ({ path: "hooks", namespace: "hooks" }));
        builder.onLoad({ filter: /.*/, namespace: "hooks" }, () => ({
          contents: `
            export const useState = (...args) => globalThis.__connectHooks.useState(...args);
            export const useEffect = (...args) => globalThis.__connectHooks.useEffect(...args);
            export const useRef = (...args) => globalThis.__connectHooks.useRef(...args);
            export const useId = () => globalThis.__connectHooks.useId();
            export const useMemo = (fn) => fn();
          `,
        }));
      },
    }],
  });
  live = await import(pathToFileURL(join(liveDir, "card.mjs")).href);
} finally {
  await rm(liveDir, { recursive: true, force: true });
}

const nodes = (tree) => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.props?.children)] : [];
const text = (tree) => Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.props?.children) : tree == null || typeof tree === "boolean" ? "" : String(tree);
const find = (tree, predicate) => nodes(tree).find(predicate);
const button = (tree, label) => find(tree, (node) => node.type === "button" && text(node) === label);
const renderComponents = (tree) => {
  if (Array.isArray(tree)) return tree.map(renderComponents);
  if (!tree || typeof tree !== "object" || !tree.props) return tree;
  if (typeof tree.type === "function") return renderComponents(tree.type(tree.props));
  if (tree.props.children === undefined) return tree;
  return { ...tree, props: { ...tree.props, children: renderComponents(tree.props.children) } };
};

function mount(renderFn) {
  const slots = [];
  let cursor = 0;
  let dirty = true;
  let value;
  let effects = [];
  const hooks = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (next) => {
        const v = typeof next === "function" ? next(slots[i]) : next;
        if (!Object.is(v, slots[i])) { slots[i] = v; dirty = true; }
      }];
    },
    useRef(initial) { return hooks.useState(() => ({ current: initial }))[0]; },
    useId() { return hooks.useState(() => `connect-${cursor}`)[0]; },
    useEffect(effect, deps) {
      const i = cursor++;
      const old = slots[i];
      if (!old || !deps || deps.some((d, n) => !Object.is(d, old.deps[n]))) {
        effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; });
      }
    },
  };
  return {
    render() {
      dirty = true;
      for (let i = 0; i < 20 && dirty; i++) {
        dirty = false;
        cursor = 0;
        effects = [];
        globalThis.__connectHooks = hooks;
        value = renderFn();
        for (const effect of effects) effect();
      }
      assert.equal(dirty, false, "effects settle");
      return value;
    },
    dispose() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

const flush = async () => {
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  await new Promise((resolve) => { setTimeout(resolve, 0); });
};

test("Home shows a permanent Connect your own AI block with the one-paste card", () => {
  const html = render("HomeView", homeProps);
  const block = homeConnectBlock(html);

  assert.match(block, /<h2 id="home-connect">Connect your own AI<\/h2>/);
  assert.match(block, /Ask your own AI about the cases, dates and tasks you saved here\./);
  // The shared card is rendered inline: the copy button, the permission choice
  // and the private-token warning are on the Home page, not behind a link.
  assert.match(block, /Copy this to your agent/);
  assert.equal((block.match(/<svg /g) ?? []).length, 4);
  assert.match(block, /Use an app that can add its own connectors. Pasting into a regular chat window will not connect./);
  assert.match(block, /Product names and logos belong to their owners. Immigrant OS is not affiliated with them./);
  assert.match(block, />Copy setup message</);
  assert.match(block, /name="connect-scopes"[^>]*value="read"/);
  assert.match(block, /name="connect-scopes"[^>]*value="write"/);
  assert.match(block, /Read only \(recommended\)/);
  assert.match(block, /Read \+ write/);
  assert.match(block, /treat it like a password/i);
  assert.match(block, /do not share it publicly/i);

  // Always visible: never collapsed, never hidden, never a menu.
  assert.doesNotMatch(block, /<details/i);
  assert.doesNotMatch(block, /\shidden\b/);
  assert.equal((block.match(/<svg [^>]*aria-hidden="true"/g) ?? []).length, 4);
  assert.doesNotMatch(block.replace(/<svg [^>]*>/g, ""), /aria-hidden="true"/);
  const apps = block.match(/<ul class="connect-apps"[^>]*>(.*?)<\/ul>/s)[1];
  assert.deepEqual([...apps.matchAll(/<li>(.*?)<\/li>/gs)].map(([_, item]) => item.replace(/<[^>]+>/g, "")),
    ["Muse", "ChatGPT", "Claude", "Gemini"]);
  assert.equal(block.split("Works with these agents").length, 2);
  assert.match(block, /<small class="connect-apps-label">Works with these agents<\/small>\s*<ul class="connect-apps"/);
  const muse = apps.split("</li>")[0];
  assert.match(muse, /^<li><svg viewBox="0 0 100 100"[^>]*>.*<\/svg><strong>Muse<\/strong>$/s);
  const [, path, gradient] = muse.match(/<path d="([^"]+)" fill="url\(#([^)]+)\)"/);
  assert.equal(createHash("sha256").update(path).digest("hex"), "2931eaf95e2b87ce146b337282d675721602743f4eb840850692470dbd68f74c");
  assert.ok(muse.includes(`<linearGradient id="${gradient}"`));
  assert.deepEqual([...muse.matchAll(/stop-color="(#[A-F0-9]+)"/g)].map(m => m[1]), ["#0082FB", "#0064E0", "#0040DC"]);
  assert.doesNotMatch(apps, /<(a|button)\b/);
  assert.doesNotMatch(block, /display:\s*none/i);

  // It sits between the quick grid and the legal note, on the Home page.
  assert.ok(html.indexOf("home-quick") < html.indexOf("home-connect"), "the connect block follows the quick grid");
  assert.ok(html.indexOf("home-connect") < html.indexOf("legal-note"), "the connect block precedes the legal note");
  assert.equal((html.match(/id="home-connect"/g) ?? []).length, 1, "one connect block on Home");
});

test("Settings keeps the whole AgentConnect section: one-click, Advanced and the token list", () => {
  const html = render("SettingsPage", { memberCount: 2, onManageFamily: noop, onConnect: noop });

  // One-click connect (the shared card).
  assert.match(html, /Connect your own AI assistant/);
  assert.match(html, /Copy this to your agent/);
  assert.match(html, />Copy setup message</);
  assert.match(html, /name="connect-scopes"[^>]*value="read"/);
  assert.match(html, /treat it like a password/i);
  // Advanced manual token creation and the token list stay in Settings.
  assert.match(html, /<details class="agent-advanced">/);
  assert.match(html, /Advanced: create a token manually/);
  assert.match(html, /placeholder="My personal agent"/);
  // The one-time secret block (shown after a manual token is created) stays in
  // the Advanced section of Settings.
  assert.match(agentSettingsSource, /<h3>Copy your token now<\/h3>/);
  assert.match(html, /Your tokens/);
  assert.match(html, /Refresh list/);
  // The existing entrance points are untouched.
  assert.match(html, /Connect your own AI ›/);
  assert.match(html, /id="connect"/);
});

test("the connect block has one implementation, shared by Home and Settings", () => {
  // The copy-one-paste wording and the minting path live in the shared
  // component only, so the two surfaces cannot drift apart.
  for (const marker of ["Copy setup message", "Create new setup message", "Copy again", "treat it like a password", "makeConnectTokenLabel", "buildConnectPrompt", "/api/agent-tokens"]) {
    assert.ok(cardSource.includes(marker), `the shared card must hold ${marker}`);
  }
  for (const marker of ["Copy setup message", "Create new setup message", "Copy again", "Copy this to your agent"]) {
    assert.ok(!pageSource.includes(marker), `the Home page must not re-implement ${marker}`);
    assert.ok(!agentSettingsSource.includes(marker), `Settings must not re-implement ${marker}`);
  }
  // Both surfaces render the same component.
  assert.match(pageSource, /<ConnectPromptPanel variant="inline" \/>/);
  assert.match(agentSettingsSource, /<ConnectPromptCard/);
  // The prompt itself is still built by the shared prompt module.
  assert.match(cardSource, /from "\.\.\/lib\/connect-prompt"/);
});

test("the Home copy button mints a token and copies the finished prompt", async (t) => {
  const savedFetch = globalThis.fetch;
  const savedWindow = globalThis.window;
  const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  t.after(() => {
    globalThis.fetch = savedFetch;
    globalThis.window = savedWindow;
    if (savedNavigator) Object.defineProperty(globalThis, "navigator", savedNavigator);
  });

  const posts = [];
  const token = `ios_${"a".repeat(64)}`;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), "https://app.example.test");
    const method = (init.method ?? "GET").toUpperCase();
    if (url.pathname !== "/api/agent-tokens") throw new Error(`unexpected request ${url.pathname}`);
    if (method === "GET") return Response.json({ tokens: [] });
    const body = JSON.parse(init.body);
    posts.push(body);
    return Response.json({
      token,
      agentToken: {
        id: "tok-1",
        label: body.label,
        scopes: body.scopes,
        createdAt: "2026-12-26T10:00:00.000Z",
        expiresAt: "2027-03-26T10:00:00.000Z",
        lastUsedAt: null,
        revokedAt: null,
      },
    }, { status: 201 });
  };
  const copies = [];
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { async writeText(value) { copies.push(value); } } },
  });
  globalThis.window = { location: { origin: "https://app.example.test" } };

  const view = mount(() => renderComponents(live.ConnectPromptPanel({ variant: "inline" })));
  t.after(() => view.dispose());
  view.render();
  await flush();
  let tree = view.render();

  assert.ok(button(tree, "Copy setup message"), "the Home block offers the copy button");
  assert.equal(posts.length, 0, "nothing is minted before the user asks");

  await button(tree, "Copy setup message").props.onClick();
  await flush();
  tree = view.render();

  assert.equal(posts.length, 1, "one token is minted");
  assert.equal(posts[0].scopes, "read");
  assert.match(posts[0].label, /^One-click connect · .*\d{1,2}:\d{2}/);
  assert.equal(copies.length, 1, "the prompt is copied to the clipboard");
  assert.ok(copies[0].includes(token), "the copied prompt carries the fresh token");
  assert.ok(copies[0].includes("https://app.example.test/mcp"), "the copied prompt carries the connector address");
  // The full prompt is shown in the block, not only on the clipboard.
  const textarea = find(tree, (node) => node.type === "textarea");
  assert.ok(textarea, "the finished prompt is shown in the block");
  assert.equal(textarea.props["aria-label"], "Your setup message");
  assert.ok(String(textarea.props.value).includes(token), "the shown prompt carries the fresh token");
  assert.ok(String(textarea.props.value).includes("https://app.example.test/mcp"));
});

test("the sign-in page offers the connect prompt template and a next=connect shortcut", async () => {
  const { default: worker } = await import("../dist/server/index.js");
  const context = { waitUntil() {}, passThroughOnException() {} };
  const env = {
    AUTH_MODE: "session",
    SESSION_SECRET: "connect-surface-secret-".repeat(4),
    BRANDED_LOGIN_ENABLED: "true",
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
  };
  const call = (path) => worker.fetch(new Request(`https://app.example.test${path}`), env, context);

  const response = await call("/auth/login");
  assert.equal(response.status, 200);
  // The sign-in page keeps its strict CSP: only the Cloudflare beacon host, no inline script.
  assert.equal(
    response.headers.get("content-security-policy"),
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; script-src https://static.cloudflareinsights.com; connect-src 'self'",
  );

  const html = await response.text();
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /<h2 id="login-connect-title">Connect your own AI<\/h2>/);
  assert.match(html, /Ask your own AI about the cases, dates and tasks you saved here\./);
  // The prompt template is shown in a read-only textarea with an obvious
  // placeholder instead of a real token.
  const template = html.match(/<textarea class="connect-template" readonly aria-label="Sample setup message">([\s\S]*?)<\/textarea>/);
  assert.ok(template, "the sign-in page shows the prompt template");
  assert.match(template[1], /Bearer YOUR PERSONAL TOKEN/);
  assert.match(template[1], /https:\/\/app\.example\.test\/mcp/);
  assert.match(template[1], /read only access; it expires on/);
  assert.match(template[1], /Use my Immigrant OS connector to help maintain my saved immigration records\./);
  assert.doesNotMatch(html, /ios_[a-f0-9]{64}/, "no real token ever reaches the sign-in page");
  // The token is filled in after sign-in; the visitor does not edit it.
  assert.match(html, /Immigrant OS fills in your personal token for you/);
  assert.match(html, /YOUR PERSONAL TOKEN is a placeholder, not a real token, and the expiry date shown is a sample\./);
  // The sign-in flow carries next=connect, so the next screen after sign-in is
  // the connect block itself.
  assert.match(html, /<a class="primary" href="\/auth\/login\?next=connect">Sign in and open Connect<\/a>/);
  assert.match(html, /Signing in takes you straight to the Connect block in your account/);

  // A page that already has a destination must not compete with it, and a
  // rejected next value is never reflected.
  const settings = await (await call("/auth/login?next=settings")).text();
  assert.doesNotMatch(settings, /next=connect/, "the next=settings page must not offer the connect shortcut");
  assert.doesNotMatch(settings, /Connect your own AI/, "the next=settings page keeps the connect section off");
  const rejected = await (await call("/auth/login?next=https%3A%2F%2Fevil.example")).text();
  assert.doesNotMatch(rejected, /next=connect/);
  assert.doesNotMatch(rejected, /name="next"/);
});

test("the sign-in page connect section is the same prompt the app builds", async () => {
  const { brandedLoginPage, connectLoginSection, connectPromptTemplate } = await importTs("lib/public-pages.ts");
  const { buildConnectPrompt, AGENT_PROMPT } = await importTs("lib/connect-prompt.ts");

  const section = connectLoginSection("https://app.example.test");
  assert.match(section, /class="connect-login"/);
  const template = section.match(/<textarea class="connect-template" readonly aria-label="Sample setup message">([\s\S]*?)<\/textarea>/);
  assert.ok(template);
  assert.match(template[1], /Bearer YOUR PERSONAL TOKEN/);
  assert.match(template[1], /https:\/\/app\.example\.test\/mcp/);
  assert.ok(template[1].includes(AGENT_PROMPT.split("\n")[0]), "the template carries the shared agent prompt");

  // The template is the shared prompt with a placeholder token, nothing else.
  const expected = buildConnectPrompt("https://app.example.test", "YOUR PERSONAL TOKEN", "read", new Date(Date.now() + 90 * 86400_000).toISOString());
  assert.equal(template[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'"), expected);

  // The section is part of the sign-in page and of the verify step.
  for (const page of [brandedLoginPage({ googleLogin: true }), brandedLoginPage({ step: "verify", email: "user@example.test", googleLogin: true })]) {
    assert.match(page, /Connect your own AI/);
    assert.match(page, /Sign in and open Connect/);
    assert.equal((page.match(/<h1\b/gi) ?? []).length, 1, "the connect section must not add a second h1");
  }
  assert.ok(connectPromptTemplate("https://app.example.test").includes("YOUR PERSONAL TOKEN"));
});
