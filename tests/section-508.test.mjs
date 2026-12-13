import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { importTs } from "./helpers/ts-module.mjs";

const root = resolve(import.meta.dirname, "..");
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

const [appCss, publicPagesSrc, pageTsx, agentSettingsTsx, extensionViewTsx, interactionsTsx] = await Promise.all([
  read("app/globals.css"),
  read("lib/public-pages.ts"),
  read("app/page.tsx"),
  read("app/agent-settings.tsx"),
  read("app/extension-view.tsx"),
  read("app/ui-interactions.tsx"),
]);

const { landingPage, privacyPage, supportPage, deleteAccountPage, brandedLoginPage } = await importTs("lib/public-pages.ts");
const { agentGuide } = await importTs("lib/agent-onboarding.ts");
const { httpBoundary } = await importTs("lib/http-boundary.ts");
const { MEMBER_COLORS } = await importTs("lib/family-members.ts");

// ---------------------------------------------------------------------------
// Helpers (no external dependencies)
// ---------------------------------------------------------------------------

function extractPublicCss(src) {
  const match = src.match(/const STYLE = `([\s\S]*?)`;/);
  assert.ok(match, "STYLE template literal not found in lib/public-pages.ts");
  return match[1];
}

const publicCss = extractPublicCss(publicPagesSrc);

function extractRootVars(css) {
  const vars = {};
  for (const match of css.matchAll(/:root\s*\{([^}]+)\}/g)) {
    for (const decl of match[1].split(";")) {
      const idx = decl.indexOf(":");
      if (idx === -1) continue;
      const key = decl.slice(0, idx).trim();
      const value = decl.slice(idx + 1).trim();
      if (key.startsWith("--")) vars[key] = value;
    }
  }
  return vars;
}

function resolveVar(expr, vars) {
  let out = expr.trim();
  for (let i = 0; i < 6; i++) {
    const next = out.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g, (_, name, fallback) =>
      vars[name] !== undefined ? vars[name] : fallback ? fallback.trim() : `var(${name})`,
    );
    if (next === out) break;
    out = next;
  }
  return out;
}

function hexToRgb(hex) {
  const raw = hex.trim().replace(/^#/, "");
  const full = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw;
  assert.match(full, /^[0-9a-f]{6}$/i, `expected 6-digit hex color, got ${hex}`);
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function resolveFontSizePx(rawVal, vars) {
  const val = resolveVar(rawVal, vars).replace(/!important$/i, "").trim();
  const px = val.match(/^([\d.]+)px$/i);
  if (px) return parseFloat(px[1]);
  const rem = val.match(/^([\d.]+)rem$/i);
  if (rem) return parseFloat(rem[1]) * 16;
  const em = val.match(/^([\d.]+)em$/i);
  if (em) return parseFloat(em[1]) * 16;
  const clamp = val.match(/^clamp\(\s*([^,]+),/i);
  if (clamp) return resolveFontSizePx(clamp[1], vars);
  return null;
}

function findSub14FontSizes(css, label) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const vars = extractRootVars(clean);
  const sub14 = [];
  const unresolved = [];
  let checked = 0;

  // Check explicit font-size declarations
  for (const m of clean.matchAll(/font-size\s*:\s*([^;{}]+)/gi)) {
    const raw = m[1].trim();
    if (/^(inherit|initial|unset|revert)$/i.test(raw)) continue;
    checked++;
    const px = resolveFontSizePx(raw, vars);
    if (px === null) unresolved.push(`${label}: font-size:${raw}`);
    else if (px < 14) sub14.push(`${label}: font-size:${raw} (${px.toFixed(2)}px)`);
  }

  // Check font shorthand sizes (e.g., `font:17px/1.6 Inter,...`)
  for (const m of clean.matchAll(/(?:^|[;{]\s*)font\s*:\s*([^;{}]+)/gi)) {
    const raw = m[1].trim();
    if (/^(inherit|initial|unset|revert)$/i.test(raw)) continue;
    const sizeMatch = raw.match(/(?:^|\s)(\d+(?:\.\d+)?(?:px|rem|em)|clamp\([^)]+\)|var\([^)]+\))(?:\s*\/\s*[\d.]+(?:px|rem|em|%)?)?\s+/i);
    if (!sizeMatch) continue;
    checked++;
    const px = resolveFontSizePx(sizeMatch[1], vars);
    if (px === null) unresolved.push(`${label}: font:${raw}`);
    else if (px < 14) sub14.push(`${label}: font:${raw} (${px.toFixed(2)}px)`);
  }

  return { checked, sub14, unresolved };
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&rsquo;|&lsquo;/g, "'")
    .replace(/&rdquo;|&ldquo;/g, '"')
    .replace(/&mdash;|&ndash;/g, " — ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function countSyllables(word) {
  let w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!w) return 0;
  const overrides = {
    us: 2, uscis: 5, mcp: 3, ai: 2, pdf: 3, pdfs: 3, ics: 3, api: 3,
    url: 3, urls: 3, json: 2, http: 4, dhs: 3, opt: 3, ead: 3, stem: 1,
    dso: 3, i94: 3, i20: 3, i539: 4, i765: 4, i485: 4, i797: 4, i140: 4,
    oauth: 2, email: 2, emails: 2, login: 2, online: 2, cloudflare: 2,
    immigrant: 3, immigration: 4, privacy: 3, verification: 5,
    delete: 2, deleted: 3, deleting: 3, deletion: 3,
    settings: 2, browser: 2, browsers: 2, storage: 2,
    calendar: 3, reminder: 3, reminders: 3, notification: 5, notifications: 5,
    eligibility: 6, administrative: 5, configuration: 5, authentication: 5,
    organization: 5, unauthorized: 4, automatically: 5, separately: 4,
    narrative: 3, narratives: 3,
  };
  if (overrides[w] !== undefined) return overrides[w];
  if (w.length <= 3) return 1;
  w = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "");
  const matches = w.match(/[aeiouy]{1,2}/g);
  return Math.max(1, matches ? matches.length : 1);
}

function measureEnglishReadability(html) {
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  assert.ok(mainMatch, "expected <main> in page HTML");
  const main = mainMatch[1]
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, " ")
    .replace(/<form\b[^>]*>[\s\S]*?<\/form>/gi, " ")
    .replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/gi, " ")
    .replace(/<textarea\b[^>]*>[\s\S]*?<\/textarea>/gi, " ")
    .replace(/<(?:p|span)\b[^>]*lang="zh[^"]*"[^>]*>[\s\S]*?<\/(?:p|span)>/gi, " ");

  const blocks = [];
  for (const m of main.matchAll(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const text = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    if (!text) continue;
    blocks.push({ tag: m[1].toLowerCase(), text });
  }

  const tokenize = (text) =>
    text
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/\b[\w.+-]+@[\w.-]+\.\w+\b/g, "email")
      .replace(/immigrant-os:[a-z0-9:-]+/gi, "storage key")
      .match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) ?? [];

  const sentences = [];
  for (const block of blocks) {
    if (/^(←\s*)?Back to Immigrant OS$/i.test(block.text)) continue;
    if (/^(Sign in|Already have access\?)\b.*(Privacy|Join open beta)/i.test(block.text)) continue;
    const normalized = block.text
      .replace(/https?:\/\/\S+/g, "link")
      .replace(/\b[\w.+-]+@[\w.-]+\.\w+\b/g, "email")
      .replace(/\bU\.S\./g, "US")
      .replace(/\be\.g\./gi, "eg")
      .replace(/\b\.ics\b/gi, "ics");
    for (const part of normalized.split(/(?<=[.!?])\s+/)) {
      if (tokenize(part).length > 0) sentences.push(part);
    }
  }

  const words = sentences.flatMap(tokenize);
  const syllables = words.reduce((sum, w) => sum + countSyllables(w), 0);
  const fkGrade = words.length > 0
    ? 0.39 * (words.length / Math.max(1, sentences.length)) + 11.8 * (syllables / words.length) - 15.59
    : 0;

  const longBlocks = blocks
    .map((b) => ({ ...b, words: (b.text.match(/\S+/g) ?? []).length }))
    .filter((b) => b.words >= 80);

  return { fkGrade, wordCount: words.length, sentenceCount: sentences.length, longBlocks };
}

// ---------------------------------------------------------------------------
// 1. Contrast ratios (WCAG 2.0 1.4.3 AA >= 4.5:1; WCAG 2.1 1.4.11 AA >= 3.0:1)
// ---------------------------------------------------------------------------

test("public CSS tokens meet WCAG text (>=4.5:1) and UI border/focus (>=3.0:1) contrast", () => {
  const v = extractRootVars(publicCss);
  assert.ok(v["--control-border"], "public CSS defines --control-border token");

  const textPairs = [
    ["--ink on --paper", v["--ink"], v["--paper"]],
    ["--ink on #fff", v["--ink"], "#ffffff"],
    ["--ink on --green-soft", v["--ink"], v["--green-soft"]],
    ["--ink on --cream", v["--ink"], v["--cream"]],
    ["--muted on --paper", v["--muted"], v["--paper"]],
    ["--muted on #fff (also ::placeholder)", v["--muted"], "#ffffff"],
    ["--green on --paper", v["--green"], v["--paper"]],
    ["--green on #fff", v["--green"], "#ffffff"],
    ["--green on --cream", v["--green"], v["--cream"]],
    ["--green on --green-soft", v["--green"], v["--green-soft"]],
    ["--green-2 on --paper", v["--green-2"], v["--paper"]],
    ["--green-2 on --green-soft", v["--green-2"], v["--green-soft"]],
    ["#fff on --green", "#ffffff", v["--green"]],
    ["#fff on --green-2", "#ffffff", v["--green-2"]],
    ["error alert", "#7a2e14", "#fdf1ed"],
  ];
  for (const [label, fg, bg] of textPairs) {
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= 4.5, `Public ${label} (${fg} on ${bg}) is ${ratio.toFixed(2)}:1, expected >= 4.5:1`);
  }

  const uiPairs = [
    ["--control-border on #fff", v["--control-border"], "#ffffff"],
    ["--control-border on --paper", v["--control-border"], v["--paper"]],
    ["focus --green-2 on #fff", v["--green-2"], "#ffffff"],
    ["focus --green-2 on --paper", v["--green-2"], v["--paper"]],
  ];
  for (const [label, fg, bg] of uiPairs) {
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= 3.0, `Public ${label} (${fg} on ${bg}) is ${ratio.toFixed(2)}:1, expected >= 3.0:1`);
  }

  // Interactive controls use --control-border (not old low-contrast #cbd7cd)
  assert.doesNotMatch(publicCss, /#cbd7cd/i);
  assert.match(publicCss, /\.field input\{[^}]*border:1px solid var\(--control-border\)/);
  assert.match(publicCss, /\.back\{[^}]*border:1px solid var\(--control-border\)/);
});

test("app CSS tokens and member palettes meet WCAG text (>=4.5:1) and UI border/focus (>=3.0:1) contrast", () => {
  const v = extractRootVars(appCss);
  assert.ok(v["--control-border"], "app/globals.css defines --control-border token");

  const textPairs = [
    ["--ink on --paper", v["--ink"], v["--paper"]],
    ["--ink on #fff", v["--ink"], "#ffffff"],
    ["--ink on --surface-2", v["--ink"], v["--surface-2"]],
    ["--muted on --paper", v["--muted"], v["--paper"]],
    ["--muted on #fff (also ::placeholder)", v["--muted"], "#ffffff"],
    ["--muted on --surface-2", v["--muted"], v["--surface-2"]],
    ["--faint on --paper", v["--faint"], v["--paper"]],
    ["--faint on #fff", v["--faint"], "#ffffff"],
    ["--green on --green-soft", v["--green"], v["--green-soft"]],
    ["--green on #fff", v["--green"], "#ffffff"],
    ["--green-2 on #fff", v["--green-2"], "#ffffff"],
    ["--green-2 on --paper", v["--green-2"], v["--paper"]],
    ["--green-2 on --green-soft", v["--green-2"], v["--green-soft"]],
    ["--green-2 on --warn-soft", v["--green-2"], v["--warn-soft"]],
    ["#fff on --green-2", "#ffffff", v["--green-2"]],
    ["#fff on --green", "#ffffff", v["--green"]],
    ["--warn on --warn-soft", v["--warn"], v["--warn-soft"]],
    ["--warn on #fff", v["--warn"], "#ffffff"],
    ["--red on --red-soft", v["--red"], v["--red-soft"]],
    ["--red on #fff", v["--red"], "#ffffff"],
    ["#fff on --red", "#ffffff", v["--red"]],
  ];
  for (const [label, fg, bg] of textPairs) {
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= 4.5, `App ${label} (${fg} on ${bg}) is ${ratio.toFixed(2)}:1, expected >= 4.5:1`);
  }

  const uiPairs = [
    ["--control-border on #fff", v["--control-border"], "#ffffff"],
    ["--control-border on --paper", v["--control-border"], v["--paper"]],
    ["--control-border on --surface-2", v["--control-border"], v["--surface-2"]],
    ["focus --green on #fff", v["--green"], "#ffffff"],
    ["focus --green-2 on #fff", v["--green-2"], "#ffffff"],
    ["focus --green-2 on --paper", v["--green-2"], v["--paper"]],
  ];
  for (const [label, fg, bg] of uiPairs) {
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= 3.0, `App ${label} (${fg} on ${bg}) is ${ratio.toFixed(2)}:1, expected >= 3.0:1`);
  }

  for (const [name, palette] of Object.entries(MEMBER_COLORS)) {
    const ratio = contrastRatio(palette.strong, palette.soft);
    assert.ok(ratio >= 4.5, `Member palette ${name} (${palette.strong} on ${palette.soft}) is ${ratio.toFixed(2)}:1, expected >= 4.5:1`);
  }

  // Inputs no longer fall back to low-contrast #c9d0cc
  assert.doesNotMatch(appCss, /#c9d0cc/i);
  assert.match(appCss, /border-color:var\(--control-border\)/);
});

// ---------------------------------------------------------------------------
// 2. Font sizes >= 14px, no text-transform: uppercase, no outline: none/0
// ---------------------------------------------------------------------------

test("no sub-14px font-size declarations exist in app/globals.css or public page CSS", () => {
  const pubVars = extractRootVars(publicCss);
  const appVars = extractRootVars(appCss);
  assert.ok(resolveFontSizePx(pubVars["--fs-xs"], pubVars) >= 14, "public --fs-xs >= 14px");
  assert.ok(resolveFontSizePx(appVars["--fs-xs"], appVars) >= 14, "app --fs-xs >= 14px");

  const pubResult = findSub14FontSizes(publicCss, "lib/public-pages.ts");
  const appResult = findSub14FontSizes(appCss, "app/globals.css");
  assert.ok(pubResult.checked >= 20, `expected >= 20 public font-size checks, got ${pubResult.checked}`);
  assert.ok(appResult.checked >= 150, `expected >= 150 app font-size checks, got ${appResult.checked}`);
  assert.deepEqual(pubResult.unresolved, [], "all public font sizes resolve cleanly");
  assert.deepEqual(appResult.unresolved, [], "all app font sizes resolve cleanly");
  assert.deepEqual(pubResult.sub14, [], `unexpected sub-14px public font sizes: ${pubResult.sub14.join(", ")}`);
  assert.deepEqual(appResult.sub14, [], `unexpected sub-14px app font sizes: ${appResult.sub14.join(", ")}`);
});

test("no text-transform: uppercase or bare outline: none/0 declarations exist in CSS", () => {
  assert.doesNotMatch(publicCss, /text-transform\s*:\s*uppercase/i);
  assert.doesNotMatch(appCss, /text-transform\s*:\s*uppercase/i);
  assert.doesNotMatch(publicCss, /outline\s*:\s*(?:none|0)\b/i);
  assert.doesNotMatch(appCss, /outline\s*:\s*(?:none|0)\b/i);
});

// ---------------------------------------------------------------------------
// 3. Skip links, main-content landmarks, :focus-visible, placeholders, links
// ---------------------------------------------------------------------------

test("public pages include skip link, main-content target, :focus-visible, placeholder style, underlined links, reduced-motion, and accurate lang", async () => {
  const notFoundHtml = await httpBoundary(
    new Request("https://immigrantos.com/nonexistent-508-check", { headers: { accept: "text/html" } }),
  ).text();

  const pages = [
    { name: "/", html: landingPage(), lang: "en" },
    { name: "/?wl=1", html: landingPage({ waitlistNotice: "Thanks." }), lang: "en" },
    { name: "/privacy", html: privacyPage(), lang: "en" },
    { name: "/support", html: supportPage("en"), lang: "en" },
    { name: "/support?lang=zh", html: supportPage("zh"), lang: "zh-CN" },
    { name: "/support?lang=zh-CN", html: supportPage("zh-CN"), lang: "zh-CN" },
    { name: "/delete-account", html: deleteAccountPage(), lang: "en" },
    { name: "/agents", html: agentGuide("https://immigrantos.com", false), lang: "en" },
    { name: "/auth/login", html: brandedLoginPage({ googleLogin: true }), lang: "en" },
    { name: "/auth/login?step=verify", html: brandedLoginPage({ step: "verify", email: "user@example.test", googleLogin: true }), lang: "en" },
    { name: "404", html: notFoundHtml, lang: "en" },
  ];

  for (const { name, html, lang } of pages) {
    assert.match(html, new RegExp(`<html lang="${lang}">`), `${name} has lang="${lang}"`);
    assert.match(html, /<a class="skip-link" href="#main-content">/, `${name} has skip-to-content link`);
    assert.match(html, /<main\b[^>]*id="main-content"[^>]*tabindex="-1"/, `${name} has #main-content landmark`);
    assert.equal((html.match(/<main\b/gi) ?? []).length, 1, `${name} has exactly one <main>`);
    assert.equal((html.match(/<h1\b/gi) ?? []).length, 1, `${name} has exactly one <h1>`);
    if (lang === "zh-CN") {
      assert.match(html, /<a class="skip-link" href="#main-content">跳到主要内容<\/a>/, `${name} localizes skip link`);
    }
  }

  assert.match(publicCss, /:focus-visible\{outline:3px solid var\(--green-2\)/);
  assert.match(publicCss, /input::placeholder,textarea::placeholder\{color:var\(--muted\);opacity:1\}/);
  assert.match(publicCss, /\.login-links button\{[^}]*text-decoration:underline/);
  assert.match(publicCss, /@media\(prefers-reduced-motion:reduce\)/);
});

test("app shell has skip link, main-content landmark, :focus-visible, placeholder style, and underlined body links", () => {
  // Landmark structure: outer wrapper is div.app-shell, content region is main#main-content
  assert.match(pageTsx, /<div className="app-shell">/);
  assert.match(
    pageTsx,
    /<a className="skip-link" href="#main-content" onClick=\{\(event\) => \{ event\.preventDefault\(\); document\.getElementById\("main-content"\)\?\.focus\(\); \}\}>Skip to main content<\/a>/,
  );
  assert.match(pageTsx, /<main id="main-content" tabIndex=\{-1\} className="app-main">/);
  assert.match(pageTsx, /<nav className="primary-nav" aria-label="Primary navigation">/);
  assert.match(pageTsx, /<nav className="bottom-nav" aria-label="Main navigation">/);

  // Skip link, focus-visible, placeholder, and underlined inline links in app/globals.css
  assert.match(appCss, /\.skip-link\{/);
  assert.match(appCss, /\.skip-link:focus\{/);
  assert.match(appCss, /main#main-content:focus\{outline-color:transparent\}/);
  assert.match(appCss, /:focus-visible\{/);
  assert.match(appCss, /input::placeholder,textarea::placeholder\{color:var\(--muted\);opacity:1\}/);
  assert.match(appCss, /(?:^|\n)a\{color:var\(--green-2\);text-decoration:underline;text-underline-offset:2px\}/);
  assert.match(appCss, /\.next-copy>a,\.action-copy details a,\.message a\{[^}]*text-decoration:underline/);
  assert.match(appCss, /\.ext-source\{[^}]*text-decoration:underline/);
  assert.match(appCss, /\.ext-source-list a\{[^}]*text-decoration:underline/);
});

// ---------------------------------------------------------------------------
// 4. Fixed dialogs (native <dialog> / aria-modal), form error role="alert",
//    keyboard-accessible disclosure, heading order
// ---------------------------------------------------------------------------

test("modal dialogs use native <dialog> or aria-modal with Escape and focus restoration", () => {
  // ProfileDialog & DocPreviewDialog use native <dialog>.showModal() (with open fallback) + onCancel + focus restore
  assert.match(pageTsx, /<dialog ref=\{dialogRef\} className="dialog-backdrop native-modal" aria-labelledby="profile-title" onCancel=\{\(event\) => \{ event\.preventDefault\(\); onClose\(\); \}\} onMouseDown=\{/);
  assert.match(pageTsx, /<dialog ref=\{ref\} className="doc-preview native-modal" aria-label=\{doc\.filename\} onCancel=/);
  assert.ok((pageTsx.match(/typeof node\.showModal === "function"/g) ?? []).length >= 2, "ProfileDialog and DocPreviewDialog check showModal()");
  assert.ok((pageTsx.match(/node\.setAttribute\("open", ""\)/g) ?? []).length >= 2, "ProfileDialog and DocPreviewDialog fall back to open attribute");
  assert.ok((pageTsx.match(/\.focus\(\{ preventScroll: true \}\)/g) ?? []).length >= 2, "native dialogs restore focus on unmount");

  // FamilySwitcher anchored popover keeps aria-modal="true", Escape, Tab trap, and focus restore
  assert.match(pageTsx, /className="switcher-panel" role="dialog" aria-modal="true" aria-labelledby=\{headingId\}/);
  assert.match(pageTsx, /event\.key === "Tab"/);
  assert.match(pageTsx, /event\.key === "Escape"/);

  // ActionSheet continues using native <dialog>.showModal()
  assert.match(interactionsTsx, /<dialog\b/);
  assert.match(interactionsTsx, /showModal\(\)/);
});

test("form errors use role=alert (and aria-describedby on public forms), plus status/heading/disclosure semantics", () => {
  // Public form error alerts + input association
  const waitlistErrHtml = landingPage({ waitlistError: "Please enter a valid email address." });
  assert.match(waitlistErrHtml, /<div id="waitlist-error" class="alert-error" role="alert">Please enter a valid email address\.<\/div>/);
  assert.match(waitlistErrHtml, /id="waitlist-email"[^>]*aria-invalid="true"[^>]*aria-describedby="waitlist-error"/);

  const loginEmailErrHtml = brandedLoginPage({ error: "Enter a valid email address." });
  assert.match(loginEmailErrHtml, /<div id="login-error" class="alert-error" role="alert">Enter a valid email address\.<\/div>/);
  assert.match(loginEmailErrHtml, /id="email"[^>]*aria-invalid="true"[^>]*aria-describedby="login-error"/);

  const loginVerifyErrHtml = brandedLoginPage({ step: "verify", email: "user@example.test", error: "Code expired." });
  assert.match(loginVerifyErrHtml, /<div id="login-error" class="alert-error" role="alert">Code expired\.<\/div>/);
  assert.match(loginVerifyErrHtml, /id="code"[^>]*aria-invalid="true"[^>]*aria-describedby="login-error"/);

  // Every .form-error element in app/page.tsx has role="alert"
  const formErrorTags = pageTsx.match(/<p\b[^>]*className="form-error"[^>]*>/g) ?? [];
  assert.ok(formErrorTags.length >= 5, `expected >= 5 .form-error elements in app/page.tsx, found ${formErrorTags.length}`);
  for (const tag of formErrorTags) {
    assert.match(tag, /\brole="alert"/, `missing role="alert" on ${tag}`);
  }

  // Status announcements & decorative spinner / brand mark hygiene
  assert.match(pageTsx, /className="search-count" role="status"/);
  // LoadingScreen keeps <main> landmark intact and places role="status" on inner <p>
  assert.doesNotMatch(pageTsx, /<main\b[^>]*className="center-screen"[^>]*role=/);
  assert.match(pageTsx, /<main className="center-screen"><Brand \/><span className="large-spinner" aria-hidden="true" \/><p role="status">Loading your immigration workspace…<\/p><\/main>/);
  assert.match(pageTsx, /className="brand-mark" aria-hidden="true"/);
  assert.match(pageTsx, /autoComplete=\{draft\.isPrimary \? "name" : undefined\}/);
  assert.match(extensionViewTsx, /className="ext-loading" role="status"/);

  // Planning date tag is a keyboard-focusable button disclosure (not hover-only span[title]) with >=44px hit target
  assert.match(pageTsx, /<button type="button" className="tag estimate" aria-expanded=\{showNote\} aria-controls=\{noteId\}/);
  assert.doesNotMatch(pageTsx, /<span className="tag estimate"[^>]*title=/);
  assert.match(appCss, /\.tag\.estimate\{[^}]*min-height:44px/);

  // Heading hierarchy fixes in agent-settings and extension-view
  assert.doesNotMatch(agentSettingsTsx, /<div className="agent-secret"[\s\S]*?<h2>Copy your token now<\/h2>/);
  assert.match(agentSettingsTsx, /<h3>Copy your token now<\/h3>/);
  assert.match(agentSettingsTsx, /<h4>\{token\.label\}<\/h4>/);
  assert.match(extensionViewTsx, /<h4>\{item\.title\}<\/h4>/);
});

// ---------------------------------------------------------------------------
// 4b. Behavioral tests on compiled app components and router hook
// ---------------------------------------------------------------------------

const cache = join(root, "node_modules/.cache");
await mkdir(cache, { recursive: true });
const tempDir = await mkdtemp(join(cache, "section-508-"));
let appComponents;
try {
  await build({
    stdin: {
      contents: `${pageTsx}\nexport { ProfileDialog, DocPreviewDialog, LoadingScreen };\nexport { useViewRouter } from './use-view-router';`,
      loader: "tsx",
      resolveDir: join(root, "app"),
    },
    bundle: true,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    packages: "external",
    outfile: join(tempDir, "components.mjs"),
    plugins: [{
      name: "hooks-508",
      setup(builder) {
        builder.onResolve({ filter: /^react$/ }, () => ({ path: "hooks-508", namespace: "hooks-508" }));
        builder.onLoad({ filter: /.*/, namespace: "hooks-508" }, () => ({
          contents: `
            export const useState = (...args) => globalThis.__s508.useState(...args);
            export const useEffect = (...args) => globalThis.__s508.useEffect(...args);
            export const useRef = (...args) => globalThis.__s508.useRef(...args);
            export const useId = () => globalThis.__s508.useId();
            export const useMemo = (fn) => fn();
          `,
        }));
      },
    }],
  });
  appComponents = await import(pathToFileURL(join(tempDir, "components.mjs")).href);
} finally {
  await rm(tempDir, { recursive: true, force: true });
}

function mountHook(renderFn) {
  const slots = [];
  let cursor = 0;
  let dirty = true;
  let value;
  let effects = [];
  const hooks = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [
        slots[i],
        (next) => {
          const v = typeof next === "function" ? next(slots[i]) : next;
          if (!Object.is(v, slots[i])) { slots[i] = v; dirty = true; }
        },
      ];
    },
    useRef(initial) { return hooks.useState(() => ({ current: initial }))[0]; },
    useId() { return hooks.useState(() => `s508-${cursor}`)[0]; },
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
      for (let i = 0; dirty && i < 20; i++) {
        dirty = false;
        cursor = 0;
        effects = [];
        globalThis.__s508 = hooks;
        value = renderFn();
        for (const effect of effects) effect();
      }
      assert.equal(dirty, false, "effects settle");
      return value;
    },
    dispose() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

function mockBrowser(t, hash = "") {
  const saved = Object.fromEntries(["window", "document", "requestAnimationFrame", "cancelAnimationFrame", "fetch"].map((k) => [k, globalThis[k]]));
  const cleanups = [];
  t.after(() => { cleanups.forEach((fn) => fn()); Object.assign(globalThis, saved); });
  const entries = [new URL(`https://example.test/${hash}`)];
  let index = 0;
  let frame = 0;
  let timer = 0;
  const events = new Map();
  const frames = new Map();
  const timers = new Map();
  const focusedIds = [];
  const history = {
    state: { framework: true },
    scrollRestoration: "auto",
    replaceState(_state, _title, nextHash) { entries[index] = new URL(nextHash, entries[index]); },
    pushState(_state, _title, nextHash) { entries.splice(index + 1); entries.push(new URL(nextHash, entries[index])); index++; },
  };
  const win = {
    get location() { return entries[index]; },
    history,
    scrollY: 0,
    matchMedia: () => ({ matches: true }),
    scrollTo(opts) { win.scrollY = opts?.top ?? 0; },
    addEventListener(type, fn) { if (!events.has(type)) events.set(type, new Set()); events.get(type).add(fn); },
    removeEventListener(type, fn) { events.get(type)?.delete(fn); },
    setTimeout(fn) { const id = ++timer; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  globalThis.window = win;
  globalThis.document = {
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    documentElement: { classList: { remove() {}, toggle() {} } },
    getElementById(id) { return { focus() { focusedIds.push(id); }, scrollIntoView() {} }; },
  };
  globalThis.requestAnimationFrame = (fn) => { frames.set(++frame, fn); return frame; };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  return {
    window: win,
    entries,
    focusedIds,
    dispose: (fn) => cleanups.push(fn),
    timers() { const work = [...timers.values()]; timers.clear(); work.forEach((fn) => fn()); },
    dispatchHash() { for (const type of ["popstate", "hashchange"]) for (const fn of events.get(type) ?? []) fn(); },
  };
}

const walkTree = (tree) => Array.isArray(tree)
  ? tree.flatMap(walkTree)
  : tree && typeof tree === "object"
    ? [tree, ...walkTree(tree.props?.children)]
    : [];

test("app skip link prevents default hash navigation, focuses #main-content, and router never resets view on #main-content", async (t) => {
  const b = mockBrowser(t, "#/cases");
  const syntheticProfile = {
    id: "self-1",
    isPrimary: true,
    displayName: "Alex",
    lifecycleStage: "F1",
    statusSubtype: "STUDENT",
    admissionBasis: "DS_TRANSITION",
    programEndDate: null,
    eadEndDate: null,
    i94ExpirationDate: null,
    passportExpirationDate: null,
    visaExpirationDate: null,
    priorityDate: null,
    greenCardSince: null,
    greenCardExpirationDate: null,
    naturalizationBasis: "five_year",
  };
  globalThis.fetch = async (url) => {
    const path = String(url);
    const json = path.includes("/api/profile")
      ? { profile: syntheticProfile, profiles: [syntheticProfile] }
      : path.includes("/api/plan")
        ? { plan: { items: [], missingFields: [] } }
        : path.includes("/api/documents")
          ? { documents: [] }
          : { cases: [] };
    return { ok: true, status: 200, async json() { return json; } };
  };

  const app = mountHook(() => appComponents.default());
  b.dispose(() => app.dispose());

  // Initial render is LoadingScreen: main landmark preserved, role="status" on inner <p>
  const loadingTree = app.render();
  assert.equal(loadingTree.type, appComponents.LoadingScreen);
  const loadingEl = appComponents.LoadingScreen();
  assert.equal(loadingEl.type, "main");
  assert.equal(loadingEl.props.role, undefined, "LoadingScreen <main> must not override main landmark with role");
  const statusNode = walkTree(loadingEl).find((n) => n.type === "p" && n.props?.role === "status");
  assert.ok(statusNode, "LoadingScreen renders inner <p role='status'>");

  // Finish loading workspace on #/cases
  b.timers();
  await new Promise((r) => setTimeout(r, 0));
  const shellTree = app.render();
  assert.equal(b.window.location.hash, "#/cases");
  assert.equal(b.entries.length, 1);

  const skipLink = walkTree(shellTree).find((n) => n.type === "a" && n.props?.className === "skip-link");
  assert.ok(skipLink, "rendered app shell includes a.skip-link");
  assert.equal(skipLink.props.href, "#main-content");
  assert.equal(typeof skipLink.props.onClick, "function", "app skip link must handle onClick to avoid hash router");

  let defaultPrevented = false;
  skipLink.props.onClick({ preventDefault() { defaultPrevented = true; } });
  assert.equal(defaultPrevented, true, "skip link onClick calls preventDefault()");
  assert.deepEqual(b.focusedIds, ["main-content"], "skip link focuses #main-content directly");
  assert.equal(b.window.location.hash, "#/cases", "skip link leaves hash untouched");
  assert.equal(b.entries.length, 1, "skip link adds no history entry");

  // Defense-in-depth: even if #main-content hits the hash router directly after start, view stays on cases
  const routerHook = mountHook(() => appComponents.useViewRouter(true, "self-1"));
  b.dispose(() => routerHook.dispose());
  let routeState = routerHook.render();
  assert.equal(routeState.view, "cases");
  b.window.history.pushState(b.window.history.state, "", "#main-content");
  b.dispatchHash();
  routeState = routerHook.render();
  assert.equal(routeState.view, "cases", "hashchange to #main-content must not fall back to home");
  assert.equal(b.window.location.hash, "#/cases", "router restores current view hash");
  assert.equal(b.focusedIds.at(-1), "main-content", "router focuses #main-content");
});

test("ProfileDialog uses mousedown-on-backdrop (ignoring drags from inputs) and supports open-attribute fallback", (t) => {
  const b = mockBrowser(t, "#/plan");
  let closed = 0;
  const profile = {
    id: "self-1",
    isPrimary: true,
    displayName: "Alex",
    lifecycleStage: "F1",
    statusSubtype: "STUDENT",
    admissionBasis: "DS_TRANSITION",
    programEndDate: null,
    eadEndDate: null,
    i94ExpirationDate: null,
    passportExpirationDate: null,
    visaExpirationDate: null,
    priorityDate: null,
    greenCardSince: null,
    greenCardExpirationDate: null,
    naturalizationBasis: "five_year",
  };
  const mounted = mountHook(() => appComponents.ProfileDialog({
    profile,
    onClose: () => { closed++; },
    onSaved: async () => {},
  }));
  b.dispose(() => mounted.dispose());

  const dialogEl = mounted.render();
  assert.equal(dialogEl.type, "dialog");
  assert.equal(dialogEl.props.onClick, undefined, "ProfileDialog must not close on click (drag-outside loses edits)");
  assert.equal(typeof dialogEl.props.onMouseDown, "function", "ProfileDialog closes via onMouseDown on backdrop");

  const dialogNode = { tag: "dialog" };
  const inputNode = { tag: "input" };
  // Mousedown inside input (e.g., selecting text and dragging outside) must NOT close
  dialogEl.props.onMouseDown({ target: inputNode, currentTarget: dialogNode });
  assert.equal(closed, 0, "mousedown starting inside dialog does not close");
  // Mousedown directly on backdrop closes
  dialogEl.props.onMouseDown({ target: dialogNode, currentTarget: dialogNode });
  assert.equal(closed, 1, "mousedown directly on backdrop closes");

  // Fallback when showModal is absent (older engines): sets/removes open attribute
  const attrs = new Map();
  const fallbackNode = {
    open: false,
    setAttribute(k, v) { attrs.set(k, v); this.open = k === "open"; },
    removeAttribute(k) { attrs.delete(k); if (k === "open") this.open = false; },
  };
  dialogEl.props.ref.current = fallbackNode;
  // Re-mount effect with ref attached by creating a fresh instance whose ref we populate via render
  const fallbackMounted = mountHook(() => {
    const el = appComponents.ProfileDialog({ profile, onClose: () => {}, onSaved: async () => {} });
    el.props.ref.current = fallbackNode;
    return el;
  });
  fallbackMounted.render();
  assert.equal(attrs.get("open"), "", "dialog fallback sets open attribute when showModal is missing");
  fallbackMounted.dispose();
  assert.equal(attrs.has("open"), false, "dialog fallback removes open attribute on unmount");
});

// ---------------------------------------------------------------------------
// 5. English public/policy pages Flesch-Kincaid grade <= 12 & paragraph length
//    (/support?lang=zh is Simplified Chinese and excluded from English FK)
// ---------------------------------------------------------------------------

test("English public and policy pages stay at Flesch-Kincaid grade <= 12 with no blocks >= 80 words", (t) => {
  const englishPages = [
    ["/", landingPage()],
    ["/privacy", privacyPage()],
    ["/support", supportPage("en")],
    ["/delete-account", deleteAccountPage()],
    ["/agents", agentGuide("https://immigrantos.com", false)],
    ["/auth/login", brandedLoginPage({ googleLogin: true })],
    ["/auth/login?step=verify", brandedLoginPage({ step: "verify", email: "user@example.test", googleLogin: true })],
  ];

  for (const [route, html] of englishPages) {
    const metrics = measureEnglishReadability(html);
    t.diagnostic(`${route}: FK grade ${metrics.fkGrade.toFixed(2)} (${metrics.wordCount} words, ${metrics.sentenceCount} sentences, ${metrics.longBlocks.length} blocks >= 80w)`);
    assert.ok(metrics.wordCount > 20, `${route} extracted non-trivial English prose`);
    assert.ok(metrics.fkGrade <= 12.0, `${route} FK grade ${metrics.fkGrade.toFixed(2)} exceeds 12.0`);
    assert.deepEqual(
      metrics.longBlocks,
      [],
      `${route} has prose blocks >= 80 words: ${metrics.longBlocks.map((b) => `${b.words}w`).join(", ")}`,
    );
  }
});
