#!/usr/bin/env node
/**
 * Reproducible, no-new-dependency Section 508 / WCAG 2.0 & 2.1 AA audit script
 * for Immigrant OS.
 *
 * Run:
 *   node scripts/accessibility-audit.mjs
 *
 * What it checks:
 * 1. Contrast ratios (WCAG 2.x relative luminance) for actually-used color pairs
 *    resolved dynamically from lib/public-pages.ts, app/globals.css, and
 *    lib/family-members.ts (normal text 4.5:1, large text / UI / focus 3:1,
 *    disabled controls labeled WCAG-exempt).
 * 2. Font sizes resolved to px from CSS rules in lib/public-pages.ts and
 *    app/globals.css, flagging declarations <14px.
 * 3. Readability & typography for English public pages (/, /privacy, /support,
 *    /delete-account, /agents, /auth/login, /auth/login?step=verify, 404):
 *    Flesch-Kincaid grade level (<=12), paragraph lengths, all-caps runs and
 *    CSS text-transform: uppercase, column measure (px/ch) desktop & mobile,
 *    and basic typo heuristics. (/support?lang=zh explicitly excluded from FK.)
 * 4. Static HTML checks on generated public pages and static JSX/CSS source
 *    checks on logged-in app components (lang, title, viewport, skip link,
 *    headings, landmarks, img alt, labels, accessible names, tabindex,
 *    clickable non-interactive elements, outline: none, dialog/modal patterns,
 *    reduced-motion, link styling).
 * 5. Headless Chrome rendered layout/reflow/overflow/computed-style checks on
 *    unauthenticated local public pages at 1280px, 390px, and 320px widths
 *    (falls back with recorded error if Chrome is unavailable).
 *
 * Local/synthetic only. Never touches production, databases, or login sessions.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { importTs } from "../tests/helpers/ts-module.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

// ---------------------------------------------------------------------------
// 1. Color & WCAG contrast math
// ---------------------------------------------------------------------------

function parseColor(raw) {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (s === "white") return { r: 255, g: 255, b: 255, a: 1 };
  if (s === "black") return { r: 0, g: 0, b: 0, a: 1 };
  if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (hex) {
    const h = hex[1];
    if (h.length === 3 || h.length === 4) {
      return {
        r: parseInt(h[0] + h[0], 16),
        g: parseInt(h[1] + h[1], 16),
        b: parseInt(h[2] + h[2], 16),
        a: h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1,
      };
    }
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }
  const rgba = s.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
  if (rgba) {
    let a = 1;
    if (rgba[4] !== undefined) {
      a = rgba[4].endsWith("%") ? parseFloat(rgba[4]) / 100 : parseFloat(rgba[4]);
    }
    return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), a };
  }
  return null;
}

function compositeOver(fg, bg) {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
    a,
  };
}

function applyOpacity(color, opacity) {
  return { r: color.r, g: color.g, b: color.b, a: color.a * opacity };
}

function toHex(c) {
  const h = (n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

function relativeLuminance(c) {
  const lin = (channel) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

function contrastRatio(fgRaw, bgRaw, extraOpacity = 1) {
  const bg = parseColor(bgRaw);
  let fg = parseColor(fgRaw);
  if (!fg || !bg) return null;
  if (extraOpacity < 1) fg = applyOpacity(fg, extraOpacity);
  const effectiveFg = fg.a < 1 ? compositeOver(fg, bg) : fg;
  const l1 = relativeLuminance(effectiveFg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return {
    ratio: (lighter + 0.05) / (darker + 0.05),
    fgHex: toHex(effectiveFg),
    bgHex: toHex(bg),
  };
}

function extractRootVars(css) {
  const vars = {};
  const re = /:root\s*\{([^}]+)\}/g;
  let m;
  while ((m = re.exec(css))) {
    const decls = m[1].split(";");
    for (const d of decls) {
      const idx = d.indexOf(":");
      if (idx === -1) continue;
      const k = d.slice(0, idx).trim();
      const v = d.slice(idx + 1).trim();
      if (k.startsWith("--")) vars[k] = v;
    }
  }
  return vars;
}

function resolveToken(expr, vars) {
  if (!expr) return expr;
  let out = expr.trim();
  for (let i = 0; i < 6; i++) {
    const next = out.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g, (_, name, fallback) => {
      if (vars[name] !== undefined) return vars[name];
      return fallback ? fallback.trim() : `var(${name})`;
    });
    if (next === out) break;
    out = next;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. CSS parser for font-size, text-transform: uppercase, outline: none, max-width
// ---------------------------------------------------------------------------

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

function parseCssRules(rawCss) {
  const css = stripCssComments(rawCss);
  const rules = [];
  let i = 0;
  const len = css.length;
  const lineAt = (pos) => css.slice(0, pos).split("\n").length;

  function parseBlock(mediaContext = null) {
    while (i < len) {
      while (i < len && /\s/.test(css[i])) i++;
      if (i >= len || css[i] === "}") {
        i++;
        return;
      }
      const start = i;
      let header = "";
      while (i < len && css[i] !== "{" && css[i] !== ";" && css[i] !== "}") {
        header += css[i++];
      }
      if (i >= len) break;
      if (css[i] === ";") {
        i++;
        continue;
      }
      if (css[i] === "}") {
        i++;
        return;
      }
      // css[i] === "{"
      i++;
      const selector = header.trim().replace(/\s+/g, " ");
      const line = lineAt(start);
      if (selector.startsWith("@media") || selector.startsWith("@container") || selector.startsWith("@supports")) {
        const nextContext = mediaContext ? `${mediaContext} & ${selector}` : selector;
        parseBlock(nextContext);
      } else if (selector.startsWith("@keyframes") || selector.startsWith("@-webkit-keyframes")) {
        let depth = 1;
        while (i < len && depth > 0) {
          if (css[i] === "{") depth++;
          else if (css[i] === "}") depth--;
          i++;
        }
      } else {
        const bodyStart = i;
        let depth = 1;
        while (i < len && depth > 0) {
          if (css[i] === "{") depth++;
          else if (css[i] === "}") depth--;
          i++;
        }
        const body = css.slice(bodyStart, i - 1);
        const declarations = [];
        let cur = "";
        let paren = 0;
        let quote = null;
        for (let j = 0; j < body.length; j++) {
          const ch = body[j];
          if (quote) {
            cur += ch;
            if (ch === quote && body[j - 1] !== "\\") quote = null;
          } else if (ch === '"' || ch === "'") {
            quote = ch;
            cur += ch;
          } else if (ch === "(") {
            paren++;
            cur += ch;
          } else if (ch === ")") {
            paren = Math.max(0, paren - 1);
            cur += ch;
          } else if (ch === ";" && paren === 0) {
            if (cur.trim()) declarations.push(cur.trim());
            cur = "";
          } else {
            cur += ch;
          }
        }
        if (cur.trim()) declarations.push(cur.trim());
        const props = declarations
          .map((d) => {
            const idx = d.indexOf(":");
            if (idx === -1) return null;
            return { prop: d.slice(0, idx).trim().toLowerCase(), value: d.slice(idx + 1).trim() };
          })
          .filter(Boolean);
        rules.push({ selector, media: mediaContext, line, props });
      }
    }
  }
  parseBlock(null);
  return rules;
}

function resolveFontSizePx(rawVal, vars, baseEmPx = 16) {
  const val = resolveToken(rawVal, vars).replace(/!important$/i, "").trim();
  const px = val.match(/^([\d.]+)px$/i);
  if (px) return { px: parseFloat(px[1]), note: "px" };
  const rem = val.match(/^([\d.]+)rem$/i);
  if (rem) return { px: parseFloat(rem[1]) * 16, note: "rem (16px root)" };
  const em = val.match(/^([\d.]+)em$/i);
  if (em) return { px: parseFloat(em[1]) * baseEmPx, note: `em (${baseEmPx}px base)` };
  const clamp = val.match(/^clamp\(\s*([^,]+),/i);
  if (clamp) {
    const inner = resolveFontSizePx(clamp[1].trim(), vars, baseEmPx);
    return inner ? { px: inner.px, note: `clamp min (${clamp[1].trim()})` } : null;
  }
  return null;
}

function extractFontFromShorthand(val) {
  // Matches e.g. `17px/1.6 Inter,...` or `16px/1.5 ui-monospace`
  const m = val.match(/(?:^|\s)(\d+(?:\.\d+)?(?:px|rem|em)|clamp\([^)]+\)|var\([^)]+\))(?:\s*\/\s*[\d.]+(?:px|rem|em|%)?)?\s+/i);
  return m ? m[1] : null;
}

// ---------------------------------------------------------------------------
// 3. Text extraction, Flesch-Kincaid, paragraph length, all-caps, typos
// ---------------------------------------------------------------------------

function decodeEntities(str) {
  return str
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&rsquo;/g, "'")
    .replace(/&lsquo;/g, "'")
    .replace(/&rdquo;/g, '"')
    .replace(/&ldquo;/g, '"')
    .replace(/&mdash;/g, " — ")
    .replace(/&ndash;/g, " – ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function stripTags(html) {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function extractMainHtml(html) {
  const m = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  return m ? m[1] : html;
}

function stripNonProseFromMain(mainHtml, { excludeCodeBlocks = true } = {}) {
  let s = mainHtml
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, " ")
    .replace(/<form\b[^>]*>[\s\S]*?<\/form>/gi, " ")
    .replace(/<div\b[^>]*class="[^"]*\bhp\b[^"]*"[^>]*>[\s\S]*?<\/div>/gi, " ")
    .replace(/<p\b[^>]*lang="zh[^"]*"[^>]*>[\s\S]*?<\/p>/gi, " ")
    .replace(/<span\b[^>]*lang="zh[^"]*"[^>]*>[\s\S]*?<\/span>/gi, " ");
  if (excludeCodeBlocks) {
    s = s
      .replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/gi, " ")
      .replace(/<textarea\b[^>]*>[\s\S]*?<\/textarea>/gi, " ");
  }
  return s;
}

function extractProseBlocks(mainHtml, opts) {
  const cleaned = stripNonProseFromMain(mainHtml, opts);
  const blocks = [];
  const re = /<(p|li|h[1-6]|summary)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(cleaned))) {
    const tag = m[1].toLowerCase();
    const text = stripTags(m[2]);
    if (!text) continue;
    blocks.push({ tag, text });
  }
  return blocks;
}

function countSyllables(word) {
  let w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!w) return 0;
  // Common immigration/tech acronyms read letter-by-letter or known syllable count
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
  w = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "");
  w = w.replace(/^y/, "");
  const matches = w.match(/[aeiouy]{1,2}/g);
  return Math.max(1, matches ? matches.length : 1);
}

function tokenizeWords(text) {
  // Exclude URLs/emails/code identifiers with colons or slashes from distorting word/syllable counts,
  // but keep hyphenated English words split cleanly.
  const cleaned = text
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\b[\w.+-]+@[\w.-]+\.\w+\b/g, "email")
    .replace(/immigrant-os:[a-z0-9:-]+/gi, "storage key");
  const raw = cleaned.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || [];
  return raw;
}

function splitSentences(blocks) {
  const sentences = [];
  for (const b of blocks) {
    // Only count prose paragraphs and list items in sentence-length FK; headings/summaries excluded from FK prose
    if (b.tag !== "p" && b.tag !== "li") continue;
    // Skip short navigation-only link lines (e.g. "Back to Immigrant OS" or "Sign in · Privacy · Join open beta")
    if (/^(←\s*)?Back to Immigrant OS$/i.test(b.text.trim())) continue;
    if (/^(Sign in|Already have access\?)\b.*(Privacy|Join open beta)/i.test(b.text.trim())) continue;
    const normalized = b.text
      .replace(/https?:\/\/\S+/g, "link")
      .replace(/\b[\w.+-]+@[\w.-]+\.\w+\b/g, "email")
      .replace(/\bU\.S\./g, "US")
      .replace(/\be\.g\./gi, "eg")
      .replace(/\b\.ics\b/gi, "ics");
    const parts = normalized
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => tokenizeWords(s).length > 0);
    sentences.push(...parts);
  }
  return sentences;
}

function computeReadability(mainHtml, opts) {
  const blocks = extractProseBlocks(mainHtml, opts);
  const sentences = splitSentences(blocks);
  const words = sentences.flatMap(tokenizeWords);
  const syllables = words.reduce((acc, w) => acc + countSyllables(w), 0);
  const wordCount = words.length;
  const sentenceCount = Math.max(1, sentences.length);
  const fkGrade = wordCount > 0 ? 0.39 * (wordCount / sentenceCount) + 11.8 * (syllables / wordCount) - 15.59 : 0;
  const fleschEase = wordCount > 0 ? 206.835 - 1.015 * (wordCount / sentenceCount) - 84.6 * (syllables / wordCount) : 0;

  const paragraphs = blocks
    .filter((b) => b.tag === "p" || b.tag === "li")
    .map((b) => ({
      tag: b.tag,
      words: (b.text.match(/\S+/g) || []).length,
      preview: b.text.slice(0, 90) + (b.text.length > 90 ? "…" : ""),
    }));

  // All-caps runs in visible prose (excluding known short acronyms & DELETE keyword)
  const ALLOWED_CAPS = new Set([
    "US", "USA", "USCIS", "DHS", "MCP", "AI", "PDF", "PDFS", "JPEG", "PNG", "ICS",
    "HTTP", "JSON", "API", "URL", "SSE", "EN", "CN", "OPT", "STEM", "EAD", "DSO",
    "PERM", "LPR", "FOIA", "FIRST", "VAWA", "DELETE", "YOUR", "TOKEN", "PASTE", "HERE",
    "WT", "WB", "OS", "I", "A",
  ]);
  const allCapsRuns = [];
  for (const b of blocks) {
    // 2+ consecutive all-caps words of length >= 2 (excluding allowed acronyms)
    const runMatches = b.text.match(/\b[A-Z]{2,}(?:\s+[A-Z]{2,})+\b/g) || [];
    for (const run of runMatches) {
      const tokens = run.split(/\s+/);
      if (tokens.every((t) => ALLOWED_CAPS.has(t))) continue;
      allCapsRuns.push({ tag: b.tag, run, preview: b.text.slice(0, 80) });
    }
  }

  // Basic typo heuristics: doubled words, double spaces inside text, mismatched punctuation
  const typos = [];
  for (const b of blocks) {
    const dup = b.text.match(/\b([A-Za-z]+)\s+\1\b/gi);
    if (dup) typos.push({ type: "repeated-word", match: dup.join(", "), preview: b.text.slice(0, 90) });
    const commonMistakes = b.text.match(/\b(teh|recieve|seperate|occured|untill|wich|thier|accomodate|definately|goverment|eligibilty|imigration|documnet|verificaton|notifcation|privcy)\b/gi);
    if (commonMistakes) typos.push({ type: "spelling", match: commonMistakes.join(", "), preview: b.text.slice(0, 90) });
  }

  return {
    wordCount,
    sentenceCount: sentences.length,
    syllables,
    avgWordsPerSentence: wordCount / sentenceCount,
    avgSyllablesPerWord: wordCount ? syllables / wordCount : 0,
    fkGrade,
    fleschEase,
    paragraphs,
    maxParagraphWords: paragraphs.reduce((m, p) => Math.max(m, p.words), 0),
    longParagraphs80: paragraphs.filter((p) => p.words >= 80),
    allCapsRuns,
    typos,
  };
}

// ---------------------------------------------------------------------------
// 4. Static HTML checks (public pages) & JSX checks (logged-in app)
// ---------------------------------------------------------------------------

function auditPublicHtml(route, html, expectedLang) {
  const issues = [];
  const info = {};

  // lang
  const htmlTag = html.match(/<html\b[^>]*>/i)?.[0] ?? "";
  const langMatch = htmlTag.match(/\blang=["']([^"']+)["']/i);
  info.lang = langMatch ? langMatch[1] : null;
  if (!info.lang) issues.push({ sev: "HIGH", wcag: "3.1.1 (A)", msg: "Missing <html lang> attribute" });
  else if (expectedLang && info.lang !== expectedLang) {
    issues.push({ sev: "HIGH", wcag: "3.1.1 (A)", msg: `<html lang="${info.lang}"> does not match expected "${expectedLang}"` });
  }

  // title
  const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
  info.title = titleMatch ? decodeEntities(titleMatch[1].trim()) : null;
  if (!info.title) issues.push({ sev: "HIGH", wcag: "2.4.2 (A)", msg: "Missing or empty <title>" });

  // viewport
  const viewports = html.match(/<meta\b[^>]*name=["']viewport["'][^>]*>/gi) || [];
  info.viewportCount = viewports.length;
  info.viewport = viewports[0]?.match(/content=["']([^"']+)["']/i)?.[1] ?? null;
  if (viewports.length !== 1) issues.push({ sev: "HIGH", wcag: "1.4.4 (AA)", msg: `Expected 1 viewport meta tag, found ${viewports.length}` });
  if (info.viewport && /user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*[01](\.0+)?\b/i.test(info.viewport)) {
    issues.push({ sev: "HIGH", wcag: "1.4.4 (AA)", msg: `Viewport restricts zoom: ${info.viewport}` });
  }

  // skip link
  const hasSkipLink = /<a\b[^>]*href=["']#(main|content|main-content)[^"']*["'][^>]*>/i.test(html);
  info.hasSkipLink = hasSkipLink;
  if (!hasSkipLink) issues.push({ sev: "MEDIUM", wcag: "2.4.1 (A)", msg: "Missing skip-to-main-content link" });

  // landmarks
  info.landmarks = {
    header: (html.match(/<header\b/gi) || []).length,
    main: (html.match(/<main\b/gi) || []).length,
    footer: (html.match(/<footer\b/gi) || []).length,
    nav: (html.match(/<nav\b/gi) || []).length,
  };
  if (info.landmarks.main !== 1) issues.push({ sev: "HIGH", wcag: "1.3.1 (A)", msg: `Expected 1 <main>, found ${info.landmarks.main}` });
  const navTags = html.match(/<nav\b[^>]*>/gi) || [];
  if (navTags.length > 1) {
    const unlabeled = navTags.filter((t) => !/\baria-label(?:ledby)?=/i.test(t));
    if (unlabeled.length) issues.push({ sev: "LOW", wcag: "1.3.1 (A)", msg: `${unlabeled.length} of ${navTags.length} <nav> landmarks lack aria-label` });
  }

  // headings
  const headings = [];
  const hRe = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  let hm;
  while ((hm = hRe.exec(html))) {
    headings.push({ level: Number(hm[1]), text: stripTags(hm[2]) });
  }
  info.headings = headings;
  const h1Count = headings.filter((h) => h.level === 1).length;
  if (h1Count !== 1) issues.push({ sev: "MEDIUM", wcag: "1.3.1 / 2.4.6", msg: `Expected 1 <h1>, found ${h1Count}` });
  for (let idx = 1; idx < headings.length; idx++) {
    if (headings[idx].level > headings[idx - 1].level + 1) {
      issues.push({
        sev: "MEDIUM",
        wcag: "1.3.1 (A)",
        msg: `Skipped heading level: h${headings[idx - 1].level} ("${headings[idx - 1].text}") -> h${headings[idx].level} ("${headings[idx].text}")`,
      });
    }
  }

  // img alt
  const imgs = html.match(/<img\b[^>]*>/gi) || [];
  for (const img of imgs) {
    if (!/\balt=/i.test(img)) issues.push({ sev: "HIGH", wcag: "1.1.1 (A)", msg: `<img> without alt attribute: ${img.slice(0, 80)}` });
  }

  // form controls without label/aria-label
  const labelFors = new Set();
  const lfRe = /<label\b[^>]*\bfor=["']([^"']+)["']/gi;
  let lfm;
  while ((lfm = lfRe.exec(html))) labelFors.add(lfm[1]);
  // Find controls inside wrapping <label>...</label>
  const htmlWithoutWrappedLabels = html.replace(/<label\b[^>]*>[\s\S]*?<\/label>/gi, "");
  const ctrlRe = /<(input|select|textarea)\b[^>]*>/gi;
  let cm;
  while ((cm = ctrlRe.exec(htmlWithoutWrappedLabels))) {
    const tag = cm[0];
    if (/\btype=["']hidden["']/i.test(tag)) continue;
    const id = tag.match(/\bid=["']([^"']+)["']/i)?.[1];
    const hasAria = /\baria-label(?:ledby)?=["'][^"']+["']/i.test(tag);
    if (!hasAria && (!id || !labelFors.has(id))) {
      issues.push({ sev: "HIGH", wcag: "1.3.1 / 3.3.2 (A)", msg: `Form control without label/aria-label: ${tag.slice(0, 100)}` });
    }
  }

  // buttons & links without accessible name
  const btnRe = /<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let bm;
  while ((bm = btnRe.exec(html))) {
    const attrs = bm[2];
    const innerText = stripTags(bm[3]);
    const aria = attrs.match(/\baria-label=["']([^"']+)["']/i)?.[1];
    if (!innerText && !aria) {
      issues.push({ sev: "HIGH", wcag: "4.1.2 (A)", msg: `<${bm[1]}> without accessible name: <${bm[1]}${attrs.slice(0, 60)}>` });
    }
  }

  // positive tabindex
  const posTab = html.match(/\btabindex=["']([1-9]\d*)["']/gi) || [];
  for (const t of posTab) {
    issues.push({ sev: "MEDIUM", wcag: "2.4.3 (A)", msg: `Positive tabindex found: ${t}` });
  }

  // inline onclick on non-interactive elements
  const nonIntClick = html.match(/<(div|span|p|li|section|article|tr|td)\b[^>]*\bonclick=/gi) || [];
  for (const el of nonIntClick) {
    issues.push({ sev: "HIGH", wcag: "2.1.1 (A)", msg: `onclick on non-interactive element: ${el.slice(0, 80)}` });
  }

  // Check if <style> has prefers-reduced-motion
  const styleText = (html.match(/<style>([\s\S]*?)<\/style>/i) || [])[1] || "";
  info.hasReducedMotion = /prefers-reduced-motion/i.test(styleText);
  if (!info.hasReducedMotion) {
    issues.push({ sev: "LOW", wcag: "2.3.3 (AAA / best practice)", msg: "Public page stylesheet has no @media (prefers-reduced-motion: reduce) rule" });
  }

  return { route, info, issues };
}

function auditAppSourceFiles(files) {
  const findings = [];
  for (const relPath of files) {
    const full = join(ROOT, relPath);
    const src = readFileSync(full, "utf8");
    const lines = src.split("\n");

    const add = (lineNum, sev, wcag, msg, snippet) => {
      findings.push({ file: relPath, line: lineNum, sev, wcag, msg, snippet: (snippet || "").trim().slice(0, 120) });
    };

    lines.forEach((line, idx) => {
      const n = idx + 1;

      // Positive tabIndex
      if (/\btabIndex=\{\s*[1-9]\d*\s*\}|\btabIndex=["'][1-9]\d*["']/.test(line)) {
        add(n, "MEDIUM", "2.4.3 (A)", "Positive tabIndex", line);
      }

      // Click/mouse handlers on non-interactive elements
      const clickMatches = line.matchAll(/<(div|span|p|li|section|article|h[1-6]|tr|td)\b([^>]*?)\b(onClick|onMouseDown)=/g);
      for (const m of clickMatches) {
        const attrs = m[2];
        // Backdrop click-to-dismiss with role="presentation" or aria-hidden="true" is noted separately
        const isBackdrop = /backdrop|doc-preview|stopPropagation/.test(line) || /role="presentation"|aria-hidden="true"/.test(attrs);
        add(
          n,
          isBackdrop ? "INFO" : "HIGH",
          "2.1.1 / 4.1.2 (A)",
          isBackdrop ? `Pointer handler on backdrop/container <${m[1]}> (ensure Esc & keyboard close exist)` : `Click handler on non-interactive <${m[1]}>`,
          m[0],
        );
      }

      // <img> without alt
      const imgMatches = line.matchAll(/<img\b([^>]*)>/g);
      for (const m of imgMatches) {
        if (!/\balt=/.test(m[1])) add(n, "HIGH", "1.1.1 (A)", "<img> missing alt attribute", m[0]);
      }

      // <svg> without aria-hidden or aria-label/role=img
      const svgMatches = line.matchAll(/<svg\b([^>]*)>/g);
      for (const m of svgMatches) {
        if (!/\baria-hidden=/.test(m[1]) && !/\baria-label/.test(m[1]) && !/\brole="img"/.test(m[1])) {
          add(n, "MEDIUM", "1.1.1 (A)", "<svg> without aria-hidden or accessible name", m[0]);
        }
      }

      // Form error paragraph without role="alert"
      if (/className="form-error"/.test(line) && !/role="alert"/.test(line)) {
        add(n, "MEDIUM", "4.1.3 (AA, WCAG 2.1)", 'Form error (.form-error) missing role="alert"', line);
      }

      // Search count without role="status"
      if (/className="search-count"/.test(line) && !/role="status"/.test(line)) {
        add(n, "LOW", "4.1.3 (AA, WCAG 2.1)", 'Search result count (.search-count) missing role="status"', line);
      }

      // Hover-only title tooltip on non-interactive span
      if (/<span\b[^>]*\btitle=/.test(line) || /<p\b[^>]*\btitle=/.test(line)) {
        add(n, "MEDIUM", "1.4.13 / 2.1.1 (AA/A)", "title attribute tooltip on non-focusable element (hover-only content)", line);
      }

      // Custom modal dialog not using native <dialog>
      if (/role="dialog"/.test(line) && !/<dialog\b/.test(line)) {
        add(n, "HIGH", "2.1.2 / 2.4.3 (A)", 'Custom role="dialog" (check Escape key, focus movement, focus trap, and focus restoration)', line);
      }

      // Decorative brand-mark without aria-hidden
      if (/className="brand-mark"/.test(line) && !/aria-hidden/.test(line)) {
        add(n, "LOW", "1.1.1 (A)", 'Decorative .brand-mark image missing aria-hidden="true"', line);
      }

      // <button> icon-only check: match full JSX opening tag (handling `=>` inside `{...}`)
      let bi = 0;
      while ((bi = line.indexOf("<button", bi)) !== -1) {
        let j = bi + 7;
        let brace = 0;
        let q = null;
        while (j < line.length) {
          const ch = line[j];
          if (q) {
            if (ch === q && line[j - 1] !== "\\") q = null;
          } else if (ch === '"' || ch === "'") {
            q = ch;
          } else if (ch === "{") {
            brace++;
          } else if (ch === "}") {
            brace = Math.max(0, brace - 1);
          } else if (ch === ">" && brace === 0) {
            break;
          }
          j++;
        }
        const openTag = line.slice(bi, j + 1);
        if (/className="[^"]*icon-action/.test(openTag) && !/aria-label=/.test(openTag)) {
          add(n, "HIGH", "4.1.2 (A)", "Icon-only button missing aria-label", openTag);
        }
        bi = j + 1;
      }

      // autoFocus can disorient screen readers / keyboard users
      if (/\bautoFocus\b/.test(line)) {
        add(n, "INFO", "2.4.3 (A)", "autoFocus used (verify intentional on explicit user action)", line);
      }
    });

    // File-level landmark & skip-link checks for app/page.tsx
    if (relPath === "app/page.tsx") {
      if (!/skip-link|Skip to/i.test(src)) {
        add(302, "MEDIUM", "2.4.1 (A)", "Logged-in app shell (<main className=\"app-shell\">) has no skip-to-content link", '<main className="app-shell">');
      }
      const mainNavLabels = src.match(/<nav\b[^>]*aria-label="Main navigation"/g) || [];
      if (mainNavLabels.length > 1) {
        add(318, "MEDIUM", "1.3.1 / 2.4.1 (A)", `Duplicate <nav aria-label="Main navigation"> landmarks (${mainNavLabels.length} instances in DOM simultaneously)`, mainNavLabels.join(" | "));
      }
      if (/<main className="app-shell">[\s\S]*?<aside className="app-sidebar">/.test(src)) {
        add(302, "MEDIUM", "1.3.1 (A)", "<main className=\"app-shell\"> wraps sidebar <aside> and <nav> landmarks instead of wrapping only main content", '<main className="app-shell"> -> <aside className="app-sidebar">');
      }
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// 5. Headless Chrome CDP rendered check (desktop 1280, mobile 390, reflow 320)
// ---------------------------------------------------------------------------

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

async function runChromeAudit(pages) {
  const chromeBin = findChromeBinary();
  if (!chromeBin) {
    return { ok: false, error: "No Chrome/Chromium binary found on system." };
  }
  if (typeof WebSocket === "undefined") {
    return { ok: false, error: "Global WebSocket unavailable in this Node runtime." };
  }

  const pageMap = new Map(pages.map((p) => [p.route, p.html]));
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const key = reqUrl.search ? `${reqUrl.pathname}${reqUrl.search}` : reqUrl.pathname;
    const html = pageMap.get(key) ?? pageMap.get(reqUrl.pathname);
    if (html === undefined) {
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      res.end(pageMap.get("/404") || "<h1>Not found</h1>");
      return;
    }
    const status = key === "/404" ? 404 : 200;
    res.writeHead(status, {
      "content-type": "text/html; charset=utf-8",
      // Keep the real CSP — CDP Runtime.evaluate runs outside page CSP.
      "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    });
    res.end(html);
  });

  const userDataDir = mkdtempSync(join(tmpdir(), "ios-508-chrome-"));
  let proc = null;
  let ws = null;
  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(0, "127.0.0.1", resolveListen);
    });
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    proc = spawn(chromeBin, [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-extensions",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ], { stdio: ["ignore", "pipe", "pipe"] });

    const wsUrl = await new Promise((resolveWs, rejectWs) => {
      let stderrBuf = "";
      const timeout = setTimeout(() => rejectWs(new Error(`Timed out waiting for Chrome DevTools URL. stderr: ${stderrBuf.slice(-400)}`)), 12000);
      proc.stderr.on("data", (chunk) => {
        stderrBuf += chunk.toString();
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timeout);
          resolveWs(m[1]);
        }
      });
      proc.once("exit", (code) => {
        clearTimeout(timeout);
        rejectWs(new Error(`Chrome exited early with code ${code}. stderr: ${stderrBuf.slice(-400)}`));
      });
    });

    // Discover page target websocket URL
    const debugOrigin = wsUrl.replace(/^ws:\/\//, "http://").replace(/\/devtools\/.*$/, "");
    const targets = await fetch(`${debugOrigin}/json/list`).then((r) => r.json());
    const pageTarget = targets.find((t) => t.type === "page") || targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error("Could not find page target in Chrome DevTools /json/list.");
    }

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener("open", res, { once: true });
      ws.addEventListener("error", (e) => rej(new Error(`CDP WebSocket error: ${e.message || "unknown"}`)), { once: true });
    });

    let msgId = 0;
    const pending = new Map();
    const eventWaiters = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method) {
        for (let idx = eventWaiters.length - 1; idx >= 0; idx--) {
          if (eventWaiters[idx].method === msg.method) {
            const w = eventWaiters.splice(idx, 1)[0];
            clearTimeout(w.timer);
            w.res(msg.params);
          }
        }
      }
    });

    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = ++msgId;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`CDP ${method} timed out`));
      }, 10000);
      pending.set(id, {
        res: (v) => { clearTimeout(timer); res(v); },
        rej: (e) => { clearTimeout(timer); rej(e); },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });

    const waitEvent = (method, ms = 8000) => new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error(`Timed out waiting for ${method}`)), ms);
      eventWaiters.push({ method, res, timer });
    });

    await send("Page.enable");
    await send("Runtime.enable");

    const viewports = [
      { name: "desktop-1280", width: 1280, height: 900, mobile: false },
      { name: "mobile-390", width: 390, height: 844, mobile: true },
      { name: "reflow-320", width: 320, height: 568, mobile: true },
    ];

    const results = [];
    for (const page of pages) {
      const vpResults = {};
      for (const vp of viewports) {
        await send("Emulation.setDeviceMetricsOverride", {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: vp.mobile ? 2 : 1,
          mobile: vp.mobile,
        });
        const loadP = waitEvent("Page.loadEventFired");
        await send("Page.navigate", { url: `${baseUrl}${page.route}` });
        await loadP;

        const evalRes = await send("Runtime.evaluate", {
          returnByValue: true,
          expression: `(() => {
            const docEl = document.documentElement;
            const innerWidth = window.innerWidth;
            const scrollWidth = docEl.scrollWidth;
            const overflowPx = Math.max(0, scrollWidth - innerWidth);

            // Measure main/prose column width (prefer narrowest content column)
            const mainEl = document.querySelector("main.prose") || document.querySelector("main .login-shell") || document.querySelector("main");
            let colPx = null;
            let colCh = null;
            if (mainEl) {
              const r = mainEl.getBoundingClientRect();
              const cs = getComputedStyle(mainEl);
              const padL = parseFloat(cs.paddingLeft) || 0;
              const padR = parseFloat(cs.paddingRight) || 0;
              colPx = Math.round(r.width - padL - padR);
              // Approximate ch width using a temporary hidden measurement or 0.52 * fontSize
              const fs = parseFloat(getComputedStyle(document.body).fontSize) || 16;
              colCh = Math.round(colPx / (fs * 0.52));
            }

            // Collect overflowing elements, sub-14px text elements, and uppercase elements
            const overflowing = [];
            const sub14 = [];
            const uppercase = [];
            const seenSub = new Set();
            const all = document.querySelectorAll("body *");
            for (const el of all) {
              const cs = getComputedStyle(el);
              if (cs.display === "none" || cs.visibility === "hidden" || el.closest(".hp")) continue;
              const r = el.getBoundingClientRect();
              if (r.width === 0 && r.height === 0) continue;
              if (r.right > innerWidth + 1.5 && r.left < innerWidth + 500) {
                if (overflowing.length < 10) {
                  overflowing.push({
                    tag: el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\\s+/).join(".") : ""),
                    right: Math.round(r.right),
                    width: Math.round(r.width),
                    text: (el.textContent || "").trim().slice(0, 40),
                  });
                }
              }
              const hasDirectText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
              if (hasDirectText) {
                const fs = parseFloat(cs.fontSize);
                if (fs < 13.95) {
                  const key = el.tagName + "|" + el.className + "|" + fs.toFixed(1);
                  if (!seenSub.has(key)) {
                    seenSub.add(key);
                    sub14.push({
                      selector: el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\\s+/).join(".") : ""),
                      fontSizePx: Number(fs.toFixed(2)),
                      text: (el.textContent || "").trim().slice(0, 45),
                    });
                  }
                }
                if (cs.textTransform === "uppercase") {
                  uppercase.push({
                    selector: el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\\s+/).join(".") : ""),
                    text: (el.textContent || "").trim().slice(0, 45),
                  });
                }
              }
            }
            return { innerWidth, scrollWidth, overflowPx, colPx, colCh, overflowing, sub14, uppercase };
          })()`,
        });
        vpResults[vp.name] = evalRes.result.value;
      }
      results.push({ route: page.route, viewports: vpResults });
    }
    return { ok: true, chromeBin, results };
  } catch (err) {
    return { ok: false, chromeBin, error: err instanceof Error ? err.message : String(err) };
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { proc?.kill("SIGKILL"); } catch { /* ignore */ }
    try { server.close(); } catch { /* ignore */ }
    try { rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// Main execution
// ---------------------------------------------------------------------------

const publicPagesMod = await importTs("lib/public-pages.ts");
const agentMod = await importTs("lib/agent-onboarding.ts");
const familyMod = await importTs("lib/family-members.ts");

const publicTsSrc = readFileSync(join(ROOT, "lib/public-pages.ts"), "utf8");
const publicStyleMatch = publicTsSrc.match(/const STYLE = `([\s\S]*?)`;/);
const publicCss = publicStyleMatch ? publicStyleMatch[1] : "";
const publicStyleStartLine = publicStyleMatch
  ? publicTsSrc.slice(0, publicStyleMatch.index).split("\n").length
  : 1;

const appCss = readFileSync(join(ROOT, "app/globals.css"), "utf8");

const publicVars = extractRootVars(publicCss);
const appVars = extractRootVars(appCss);
const pubC = (expr) => resolveToken(expr, publicVars);
const appC = (expr) => resolveToken(expr, appVars);

function extractPlaceholderSpec(css, vars, fallbackColor) {
  const m = css.match(/::placeholder\s*\{([^}]+)\}/);
  if (!m) return { defined: false, color: fallbackColor, opacity: 0.54 };
  const body = m[1];
  const colorM = body.match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
  const opM = body.match(/(?:^|;)\s*opacity\s*:\s*([\d.]+)/i);
  return {
    defined: true,
    color: colorM ? resolveToken(colorM[1].trim(), vars) : fallbackColor,
    opacity: opM ? parseFloat(opM[1]) : 1,
  };
}
const pubPh = extractPlaceholderSpec(publicCss, publicVars, resolveToken("var(--ink)", publicVars));
const appPh = extractPlaceholderSpec(appCss, appVars, resolveToken("var(--ink)", appVars));
const appLinkUnderlined = parseCssRules(appCss).some(
  (r) =>
    /(?:^|,\s*)a(?:\s|$)/.test(r.selector) &&
    !/:hover/.test(r.selector) &&
    r.props.some((p) => p.prop === "text-decoration" && /underline/i.test(p.value)),
);

function extractBorderColor(css, selectorRe, vars, fallback) {
  const rules = parseCssRules(css);
  let last = fallback;
  for (const r of rules) {
    if (!selectorRe.test(r.selector)) continue;
    for (const p of r.props) {
      if (p.prop === "border-color") last = resolveToken(p.value, vars);
      else if (p.prop === "border") {
        const m = p.value.match(/(#[0-9a-f]{3,8}|var\([^)]+\)|rgba?\([^)]+\))/i);
        if (m) last = resolveToken(m[1], vars);
      }
    }
  }
  return last;
}
const pubInputBorder = extractBorderColor(publicCss, /^\.field input$/, publicVars, "#cbd7cd");
const pubBackBorder = extractBorderColor(publicCss, /^\.back$/, publicVars, pubC("var(--line)"));
const appInputBorder = extractBorderColor(appCss, /\.field input/, appVars, "#c9d0cc");
const appControlBorder = extractBorderColor(appCss, /^\.secondary$/, appVars, appC("var(--line-strong)"));

// Build generated public HTML pages (unauthenticated, synthetic origin)
const origin = "https://immigrantos.com";
const generatedPages = [
  { route: "/", label: "Landing (/)", lang: "en", policy: false, html: publicPagesMod.landingPage() },
  { route: "/?wl=1", label: "Landing waitlist banner (/?wl=1)", lang: "en", policy: false, html: publicPagesMod.landingPage({ waitlistNotice: publicPagesMod.UNIFORM_WAITLIST_MESSAGE }) },
  { route: "/privacy", label: "Privacy note (/privacy)", lang: "en", policy: true, html: publicPagesMod.privacyPage() },
  { route: "/support", label: "Support EN (/support)", lang: "en", policy: true, html: publicPagesMod.supportPage("en") },
  { route: "/support?lang=zh", label: "Support ZH (/support?lang=zh)", lang: "zh-CN", policy: true, html: publicPagesMod.supportPage("zh") },
  { route: "/delete-account", label: "Delete account (/delete-account)", lang: "en", policy: true, html: publicPagesMod.deleteAccountPage() },
  { route: "/agents", label: "AI Agent guide (/agents)", lang: "en", policy: true, html: agentMod.agentGuide(origin, true) },
  { route: "/auth/login", label: "Login email step (/auth/login)", lang: "en", policy: false, html: publicPagesMod.brandedLoginPage({ step: "email", googleLogin: true }) },
  { route: "/auth/login?step=verify", label: "Login verify step (/auth/login?step=verify)", lang: "en", policy: false, html: publicPagesMod.brandedLoginPage({ step: "verify", email: "example@immigrantos.local", googleLogin: true }) },
  { route: "/404", label: "Not found (404)", lang: "en", policy: false, html: publicPagesMod.publicPage("Page not found · Immigrant OS", '<main class="wrap prose"><h1>Page not found</h1><p>This address does not lead to a page in Immigrant OS.</p><a class="secondary" href="/">Return home</a></main>') },
];

// --- SECTION 1: CONTRAST TABLE ---
console.log("==============================================================================");
console.log("IMMIGRANT OS — AUTOMATED SECTION 508 / WCAG ACCESSIBILITY AUDIT");
console.log("Date:", new Date().toISOString());
console.log("Repo:", ROOT);
console.log("Note: Local/source audit only. No production data or authenticated sessions.");
console.log("==============================================================================\n");

console.log("## 1. CONTRAST RATIOS (ACTUALLY-USED COLOR PAIRS)\n");
console.log("Thresholds: Normal text >= 4.5:1 (WCAG 2.0 1.4.3 AA), Large text >= 3.0:1 (1.4.3 AA),");
console.log("UI components & focus indicators >= 3.0:1 (WCAG 2.1 1.4.11 AA). Disabled controls are WCAG-exempt.\n");

// Helper to verify token exists in stylesheet before listing
const contrastPairs = [
  // ---- Public pages (lib/public-pages.ts) ----
  { surface: "Public", usage: "Body text (--ink on --paper)", fg: pubC("var(--ink)"), bg: pubC("var(--paper)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Card/header text (--ink on #fff)", fg: pubC("var(--ink)"), bg: "#fff", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Notice banner text (--ink on --green-soft)", fg: pubC("var(--ink)"), bg: pubC("var(--green-soft)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Boundaries box text (--ink on --cream)", fg: pubC("var(--ink)"), bg: pubC("var(--cream)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Muted lead/footer/links (--muted on --paper)", fg: pubC("var(--muted)"), bg: pubC("var(--paper)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Muted card copy/hints (--muted on #fff)", fg: pubC("var(--muted)"), bg: "#fff", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Link color (--green on --paper)", fg: pubC("var(--green)"), bg: pubC("var(--paper)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Link / secondary btn (--green on #fff)", fg: pubC("var(--green)"), bg: "#fff", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Link on boundaries (--green on --cream)", fg: pubC("var(--green)"), bg: pubC("var(--cream)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Link on notice (--green on --green-soft)", fg: pubC("var(--green)"), bg: pubC("var(--green-soft)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Hero eyebrow (--green-2 on --paper, 12px)", fg: pubC("var(--green-2)"), bg: pubC("var(--paper)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Optional .tag badge (--green-2 on --green-soft, 12px)", fg: pubC("var(--green-2)"), bg: pubC("var(--green-soft)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Primary / submit btn (#fff on --green)", fg: "#fff", bg: pubC("var(--green)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Submit btn hover (#fff on --green-2)", fg: "#fff", bg: pubC("var(--green-2)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Error alert (#7a2e14 on #fdf1ed)", fg: "#7a2e14", bg: "#fdf1ed", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Input/btn border (.field input on #fff)", fg: pubInputBorder, bg: "#fff", threshold: 3.0, wcag: "1.4.11 (2.1 AA)" },
  { surface: "Public", usage: "Input/btn border (.field input on --paper)", fg: pubInputBorder, bg: pubC("var(--paper)"), threshold: 3.0, wcag: "1.4.11 (2.1 AA)" },
  { surface: "Public", usage: "Back link / card border (.back on --paper)", fg: pubBackBorder, bg: pubC("var(--paper)"), threshold: 3.0, wcag: "1.4.11 (2.1 AA)" },
  { surface: "Public", usage: "Focus ring (--green-2 on --paper)", fg: pubC("var(--green-2)"), bg: pubC("var(--paper)"), threshold: 3.0, wcag: "1.4.11 (2.1 AA)" },
  { surface: "Public", usage: "Focus ring (--green-2 on #fff)", fg: pubC("var(--green-2)"), bg: "#fff", threshold: 3.0, wcag: "1.4.11 (2.1 AA)" },
  { surface: "Public", usage: pubPh.defined ? "Styled ::placeholder on #fff" : "Unstyled ::placeholder (Firefox default --ink @ .54 on #fff)", fg: pubPh.color, bg: "#fff", opacity: pubPh.opacity, threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "Public", usage: "Link vs body text (--green vs --ink; prose links ARE underlined)", fg: pubC("var(--green)"), bg: pubC("var(--ink)"), threshold: 3.0, wcag: "1.4.1 (2.0 A)", exemptReason: "N/A (underlined)" },

  // ---- App UI (app/globals.css) ----
  { surface: "App", usage: "Body text (--ink on --paper)", fg: appC("var(--ink)"), bg: appC("var(--paper)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Card text (--ink on #fff)", fg: appC("var(--ink)"), bg: "#fff", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Surface-2 text (--ink on --surface-2)", fg: appC("var(--ink)"), bg: appC("var(--surface-2)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Viewing bar text (--ink on --warn-soft)", fg: appC("var(--ink)"), bg: appC("var(--warn-soft)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Muted text (--muted on --paper)", fg: appC("var(--muted)"), bg: appC("var(--paper)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Muted text (--muted on #fff)", fg: appC("var(--muted)"), bg: "#fff", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Muted text (--muted on --surface-2)", fg: appC("var(--muted)"), bg: appC("var(--surface-2)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Neutral .tag / .rel-tag (--muted on #eff2f0)", fg: appC("var(--muted)"), bg: "#eff2f0", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Missing card copy (--muted on --warn-soft)", fg: appC("var(--muted)"), bg: appC("var(--warn-soft)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Faint text (--faint on --paper)", fg: appC("var(--faint)"), bg: appC("var(--paper)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Faint text (--faint on #fff)", fg: appC("var(--faint)"), bg: "#fff", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Faint text (--faint on --surface-2)", fg: appC("var(--faint)"), bg: appC("var(--surface-2)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Active nav / accent tag (--green on --green-soft)", fg: appC("var(--green)"), bg: appC("var(--green-soft)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Text button / link (--green on #fff)", fg: appC("var(--green)"), bg: "#fff", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Eyebrow / links / summary (--green-2 on #fff)", fg: appC("var(--green-2)"), bg: "#fff", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Eyebrow / back-link (--green-2 on --paper)", fg: appC("var(--green-2)"), bg: appC("var(--paper)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "All-done / quick-icon (--green-2 on --green-soft)", fg: appC("var(--green-2)"), bg: appC("var(--green-soft)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Missing-card button (--green-2 on --warn-soft)", fg: appC("var(--green-2)"), bg: appC("var(--warn-soft)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Primary btn / user msg (#fff on --green-2)", fg: "#fff", bg: appC("var(--green-2)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Primary btn hover (#fff on --green)", fg: "#fff", bg: appC("var(--green)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Warn tag / draft label (--warn on --warn-soft)", fg: appC("var(--warn)"), bg: appC("var(--warn-soft)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Warn text (--warn on #fff)", fg: appC("var(--warn)"), bg: "#fff", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Stage change note (#6e4a37 on --warn-soft)", fg: "#6e4a37", bg: appC("var(--warn-soft)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Missing-card chip (#6e4a37 on #fff)", fg: "#6e4a37", bg: "#fff", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Form error (--red on --red-soft)", fg: appC("var(--red)"), bg: appC("var(--red-soft)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Danger heading / text (--red on #fff)", fg: appC("var(--red)"), bg: "#fff", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Destructive btn (#fff on --red)", fg: "#fff", bg: appC("var(--red)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Stale case age (#b3261e on #fff)", fg: "#b3261e", bg: "#fff", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Stale case age (#b3261e on --surface-2)", fg: "#b3261e", bg: appC("var(--surface-2)"), threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Image file badge (#3d4f6b on #eef1f6)", fg: "#3d4f6b", bg: "#eef1f6", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Toast text (#fff on #16271f)", fg: "#fff", bg: "#16271f", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Toast icon (#9bd6b8 on #16271f)", fg: "#9bd6b8", bg: "#16271f", threshold: 3.0, wcag: "1.4.11 (2.1 AA)" },
  { surface: "App", usage: "Toast error text (#fff on #6e2a22)", fg: "#fff", bg: "#6e2a22", threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: "Toast error icon (#ffc9bd on #6e2a22)", fg: "#ffc9bd", bg: "#6e2a22", threshold: 3.0, wcag: "1.4.11 (2.1 AA)" },
  // UI borders & focus in App
  { surface: "App", usage: "Input border (.field input on #fff)", fg: appInputBorder, bg: "#fff", threshold: 3.0, wcag: "1.4.11 (2.1 AA)" },
  { surface: "App", usage: "Control/secondary border (.secondary on #fff)", fg: appControlBorder, bg: "#fff", threshold: 3.0, wcag: "1.4.11 (2.1 AA)" },
  { surface: "App", usage: "Focus outline (--green-2 on #fff)", fg: appC("var(--green-2)"), bg: "#fff", threshold: 3.0, wcag: "1.4.11 (2.1 AA)" },
  { surface: "App", usage: "Focus outline (--green-2 on --paper)", fg: appC("var(--green-2)"), bg: appC("var(--paper)"), threshold: 3.0, wcag: "1.4.11 (2.1 AA)" },
  { surface: "App", usage: "Focus ring shadow (--green-ring on #fff)", fg: appC("var(--green-ring)"), bg: "#fff", threshold: 3.0, wcag: "1.4.11 (2.1 AA, secondary ring)" },
  { surface: "App", usage: appPh.defined ? "Styled ::placeholder on #fff" : "Unstyled ::placeholder (Firefox default --ink @ .54 on #fff)", fg: appPh.color, bg: "#fff", opacity: appPh.opacity, threshold: 4.5, wcag: "1.4.3 (2.0 AA)" },
  { surface: "App", usage: appLinkUnderlined ? "Inline body link (--green-2 vs --muted; underlined)" : "Inline body link vs --muted text (Tailwind removes underline)", fg: appC("var(--green-2)"), bg: appC("var(--muted)"), threshold: 3.0, wcag: "1.4.1 (2.0 A, no underline)", exemptReason: appLinkUnderlined ? "N/A (underlined)" : undefined },
  { surface: "App", usage: appLinkUnderlined ? "Bare <a> in AccountDeletion/CaseNudge (styled & underlined)" : "Bare <a> inside AccountDeletion/CaseNudge (inherits --ink, no underline)", fg: appC("var(--ink)"), bg: appC("var(--ink)"), threshold: 3.0, wcag: "1.4.1 (2.0 A, indistinguishable)", exemptReason: appLinkUnderlined ? "N/A (underlined)" : undefined },
  // Disabled (WCAG-exempt — labeled explicitly)
  { surface: "App", usage: "Disabled primary btn (#fff on --green-2 @ opacity .55 over #fff)", fg: "#fff", bg: toHex(compositeOver(applyOpacity(parseColor(appC("var(--green-2)")), 0.55), parseColor("#fff"))), threshold: 4.5, wcag: "1.4.3 (Exempt: inactive)", exemptReason: "EXEMPT (disabled)" },
  { surface: "App", usage: "Disabled secondary btn (--ink @ opacity .55 on #fff)", fg: appC("var(--ink)"), bg: "#fff", opacity: 0.55, threshold: 4.5, wcag: "1.4.3 (Exempt: inactive)", exemptReason: "EXEMPT (disabled)" },
];

// Member colors from lib/family-members.ts
for (const [name, c] of Object.entries(familyMod.MEMBER_COLORS)) {
  contrastPairs.push({
    surface: "App/Member",
    usage: `Member avatar ${name} (${c.strong} on ${c.soft})`,
    fg: c.strong,
    bg: c.soft,
    threshold: 4.5,
    wcag: "1.4.3 (2.0 AA)",
  });
}

let contrastFailCount = 0;
const pad = (s, n) => String(s).padEnd(n);
console.log(
  `${pad("Surface", 11)} | ${pad("Usage", 56)} | ${pad("FG -> BG", 19)} | ${pad("Ratio", 7)} | ${pad("Req", 5)} | Status`,
);
console.log("-".repeat(126));
for (const item of contrastPairs) {
  const res = contrastRatio(item.fg, item.bg, item.opacity ?? 1);
  if (!res) {
    console.log(`${pad(item.surface, 11)} | ${pad(item.usage, 56)} | ${pad("UNPARSED", 19)} | ${pad("N/A", 7)} | ${pad(item.threshold, 5)} | WARN`);
    continue;
  }
  const pass = res.ratio >= item.threshold;
  const status = item.exemptReason ? item.exemptReason : pass ? "PASS" : `FAIL [${item.wcag}]`;
  if (!pass && !item.exemptReason) contrastFailCount++;
  console.log(
    `${pad(item.surface, 11)} | ${pad(item.usage, 56)} | ${pad(`${res.fgHex} / ${res.bgHex}`, 19)} | ${pad(`${res.ratio.toFixed(2)}:1`, 7)} | ${pad(`${item.threshold}:1`, 5)} | ${status}`,
  );
}
console.log(`\nContrast failures (non-exempt): ${contrastFailCount}\n`);

// --- SECTION 2: FONT SIZES (<14px) ---
console.log("## 2. FONT SIZES RESOLVED TO PX (FLAGGING <14px)\n");

function auditFontSizes(css, vars, fileLabel, lineOffset, baseBodyPx) {
  const rules = parseCssRules(css);
  const allDecls = [];
  for (const r of rules) {
    for (const p of r.props) {
      let rawSize = null;
      if (p.prop === "font-size") rawSize = p.value;
      else if (p.prop === "font") rawSize = extractFontFromShorthand(p.value);
      if (!rawSize) continue;
      const resolved = resolveFontSizePx(rawSize, vars, baseBodyPx);
      allDecls.push({
        file: fileLabel,
        line: r.line + lineOffset - 1,
        media: r.media || "base",
        selector: r.selector,
        raw: rawSize,
        px: resolved ? resolved.px : null,
        note: resolved ? resolved.note : "unresolved",
      });
    }
  }
  return allDecls;
}

const pubFonts = auditFontSizes(publicCss, publicVars, "lib/public-pages.ts", publicStyleStartLine, 17);
const appFonts = auditFontSizes(appCss, appVars, "app/globals.css", 1, 16);
const allFonts = [...pubFonts, ...appFonts];
const sub14Fonts = allFonts.filter((d) => d.px !== null && d.px < 14);
const unresolvedFonts = allFonts.filter((d) => d.px === null);

console.log(`Total font-size declarations parsed: ${allFonts.length} (Public: ${pubFonts.length}, App: ${appFonts.length})`);
console.log(`Declarations < 14px: ${sub14Fonts.length} (Unresolved: ${unresolvedFonts.length})\n`);
for (const d of sub14Fonts) {
  console.log(`  FAIL (<14px) | ${d.file}:${d.line} | [${d.media}] ${d.selector} -> ${d.raw} = ${d.px.toFixed(2)}px (${d.note})`);
}
if (unresolvedFonts.length) {
  console.log("\nUnresolved font declarations:");
  for (const d of unresolvedFonts) {
    console.log(`  INFO | ${d.file}:${d.line} | ${d.selector} -> ${d.raw}`);
  }
}

// --- SECTION 3: TEXT-TRANSFORM UPPERCASE & OUTLINE: NONE IN CSS ---
console.log("\n## 3. CSS CHECKS: text-transform: uppercase, outline: none/0, column measure\n");

function inspectCssPatterns(css, fileLabel, lineOffset) {
  const rules = parseCssRules(css);
  const upper = [];
  const outlines = [];
  const maxWidths = [];
  for (const r of rules) {
    for (const p of r.props) {
      if (p.prop === "text-transform" && /uppercase/i.test(p.value)) {
        upper.push({ file: fileLabel, line: r.line + lineOffset - 1, media: r.media || "base", selector: r.selector, value: p.value });
      }
      if (p.prop === "outline" && /^(none|0)\b/i.test(p.value)) {
        outlines.push({ file: fileLabel, line: r.line + lineOffset - 1, media: r.media || "base", selector: r.selector, value: p.value });
      }
      if (p.prop === "max-width" && /\.(wrap|prose|login-shell|waitlist-card|page|assistant-page|legal-note)/.test(r.selector)) {
        maxWidths.push({ file: fileLabel, line: r.line + lineOffset - 1, media: r.media || "base", selector: r.selector, value: p.value });
      }
    }
  }
  return { upper, outlines, maxWidths };
}

const pubCssPat = inspectCssPatterns(publicCss, "lib/public-pages.ts", publicStyleStartLine);
const appCssPat = inspectCssPatterns(appCss, "app/globals.css", 1);

console.log("text-transform: uppercase declarations:");
for (const u of [...pubCssPat.upper, ...appCssPat.upper]) {
  console.log(`  FLAG | ${u.file}:${u.line} | [${u.media}] ${u.selector} { text-transform: ${u.value} }`);
}
console.log("\noutline: none / 0 declarations (verify focus replacement exists):");
for (const o of [...pubCssPat.outlines, ...appCssPat.outlines]) {
  console.log(`  CHECK | ${o.file}:${o.line} | [${o.media}] ${o.selector} { outline: ${o.value} }`);
}
console.log("\nKey container max-width declarations (column measure):");
for (const mw of [...pubCssPat.maxWidths, ...appCssPat.maxWidths]) {
  const pxM = mw.value.match(/^(\d+)px$/);
  const estCh = pxM ? ` (~${Math.round(Number(pxM[1]) / (17 * 0.52))}ch at 17px / ~${Math.round(Number(pxM[1]) / (16 * 0.52))}ch at 16px)` : "";
  console.log(`  INFO | ${mw.file}:${mw.line} | [${mw.media}] ${mw.selector} { max-width: ${mw.value} }${estCh}`);
}

// --- SECTION 4: READABILITY, PARAGRAPH LENGTHS, ALL-CAPS, TYPOS ---
console.log("\n## 4. READABILITY (FLESCH-KINCAID GRADE <= 12), PARAGRAPH LENGTHS, ALL-CAPS, TYPOS\n");
console.log("Extraction method: Imports real HTML generators from lib/public-pages.ts and lib/agent-onboarding.ts,");
console.log("extracts <p> and <li> blocks inside <main> (excluding <header>, <footer>, <nav>, <form>, zh spans,");
console.log("and <pre>/<textarea> code blocks). /support?lang=zh is excluded from English Flesch-Kincaid because");
console.log("FK requires English word/syllable counting and is meaningless for CJK text.\n");

for (const page of generatedPages) {
  if (page.lang === "zh-CN") {
    console.log(`Page: ${page.label}`);
    console.log("  Flesch-Kincaid: EXCLUDED (Simplified Chinese page; English syllable-based FK formula does not apply.)");
    const mainHtml = extractMainHtml(page.html);
    const pRe = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
    const lens = [];
    let pm;
    while ((pm = pRe.exec(mainHtml))) lens.push(stripTags(pm[1]).length);
    console.log(`  Chinese <p> count: ${lens.length}, max chars per <p>: ${Math.max(0, ...lens)}\n`);
    continue;
  }
  const mainHtml = extractMainHtml(page.html);
  const r = computeReadability(mainHtml, { excludeCodeBlocks: true });
  const fkStatus = page.policy ? (r.fkGrade <= 12 ? "PASS (<=12)" : "FAIL (>12)") : (r.fkGrade <= 12 ? "PASS (<=12)" : "INFO (>12, non-policy)");
  console.log(`Page: ${page.label}`);
  console.log(`  Words: ${r.wordCount} | Sentences: ${r.sentenceCount} | Syllables: ${r.syllables}`);
  console.log(`  Avg words/sentence: ${r.avgWordsPerSentence.toFixed(1)} | Avg syllables/word: ${r.avgSyllablesPerWord.toFixed(2)}`);
  console.log(`  Flesch-Kincaid Grade: ${r.fkGrade.toFixed(2)} -> ${fkStatus} | Flesch Reading Ease: ${r.fleschEase.toFixed(1)}`);
  console.log(`  Blocks (<p>/<li>): ${r.paragraphs.length} | Max block words: ${r.maxParagraphWords} | Blocks >=80 words: ${r.longParagraphs80.length}`);
  for (const lp of r.longParagraphs80) {
    console.log(`    LONG BLOCK (${lp.words} words, <${lp.tag}>): "${lp.preview}"`);
  }
  if (r.allCapsRuns.length) {
    for (const ac of r.allCapsRuns) {
      console.log(`    ALL-CAPS RUN (<${ac.tag}>): "${ac.run}" in "${ac.preview}"`);
    }
  } else {
    console.log("  All-caps prose runs: none");
  }
  if (r.typos.length) {
    for (const t of r.typos) {
      console.log(`    TYPO CANDIDATE (${t.type}): "${t.match}" in "${t.preview}"`);
    }
  } else {
    console.log("  Heuristic typo scan: 0 hits (manual proofreading still required)");
  }
  console.log("");
}

// --- SECTION 5: STATIC HTML CHECKS (PUBLIC PAGES) ---
console.log("## 5. STATIC HTML CHECKS (GENERATED PUBLIC PAGES)\n");
for (const page of generatedPages) {
  const res = auditPublicHtml(page.route, page.html, page.lang);
  console.log(`Route: ${page.route} | lang=${res.info.lang} | title="${res.info.title}" | viewport=${res.info.viewport} | h1=${res.info.headings.filter((h) => h.level === 1).length} | landmarks=${JSON.stringify(res.info.landmarks)} | skipLink=${res.info.hasSkipLink}`);
  if (!res.issues.length) {
    console.log("  No static issues detected.");
  } else {
    for (const iss of res.issues) {
      console.log(`  [${iss.sev}] (${iss.wcag}) ${iss.msg}`);
    }
  }
}

// --- SECTION 6: STATIC SOURCE CHECKS (LOGGED-IN APP TSX) ---
console.log("\n## 6. STATIC SOURCE CHECKS (LOGGED-IN APP TSX)\n");
const appFiles = [
  "app/layout.tsx",
  "app/page.tsx",
  "app/account-settings.tsx",
  "app/agent-settings.tsx",
  "app/notification-settings.tsx",
  "app/case-recheck-reminder.tsx",
  "app/ui-interactions.tsx",
  "app/extension-view.tsx",
  "app/icon.tsx",
];
const appFindings = auditAppSourceFiles(appFiles);
console.log(`Total static source findings across ${appFiles.length} app files: ${appFindings.length}\n`);
for (const f of appFindings) {
  console.log(`  [${f.sev}] (${f.wcag}) ${f.file}:${f.line} — ${f.msg}`);
  if (f.snippet) console.log(`      ${f.snippet}`);
}

// --- SECTION 7: TERMS ROUTE CHECK ---
console.log("\n## 7. PUBLIC TERMS ROUTE EXISTENCE CHECK\n");
const workerSrc = readFileSync(join(ROOT, "worker/index.ts"), "utf8");
const boundarySrc = readFileSync(join(ROOT, "lib/http-boundary.ts"), "utf8");
const hasTermsWorker = /["']\/terms["']/.test(workerSrc);
const hasTermsBoundary = /["']\/terms["']/.test(boundarySrc);
const hasTermsApp = existsSync(join(ROOT, "app/terms"));
console.log(`  worker/index.ts handles /terms: ${hasTermsWorker}`);
console.log(`  lib/http-boundary.ts allows /terms: ${hasTermsBoundary}`);
console.log(`  app/terms directory exists: ${hasTermsApp}`);
console.log(`  Conclusion: ${hasTermsWorker || hasTermsBoundary || hasTermsApp ? "Terms route exists" : "NO public /terms route exists (unknown paths return 404 on immigrantos.com)."}`);

// --- SECTION 8: HEADLESS CHROME RENDERED CHECK ---
console.log("\n## 8. HEADLESS CHROME RENDERED CHECK (1280px, 390px, 320px)\n");
const chromeAudit = await runChromeAudit(generatedPages);
if (!chromeAudit.ok) {
  console.log(`  Headless Chrome check FAILED / UNAVAILABLE: ${chromeAudit.error}`);
  console.log("  Relying on static CSS/HTML analysis above; no rendered evidence fabricated.");
} else {
  console.log(`  Chrome binary: ${chromeAudit.chromeBin}`);
  console.log("  Measured unauthenticated local public pages via CDP Emulation.setDeviceMetricsOverride:\n");
  for (const row of chromeAudit.results) {
    console.log(`  Route: ${row.route}`);
    for (const [vpName, m] of Object.entries(row.viewports)) {
      const ovStatus = m.overflowPx > 0 ? `FAIL (+${m.overflowPx}px overflow)` : "PASS (0px overflow)";
      console.log(`    ${pad(vpName, 12)} | scrollWidth=${m.scrollWidth}/${m.innerWidth} -> ${ovStatus} | mainCol=${m.colPx}px (~${m.colCh}ch) | sub14=${m.sub14.length} | uppercase=${m.uppercase.length}`);
      for (const o of m.overflowing) {
        console.log(`      OVERFLOW: ${o.tag} right=${o.right}px width=${o.width}px "${o.text}"`);
      }
      if (vpName === "desktop-1280") {
        for (const s of m.sub14) {
          console.log(`      RENDERED <14px: ${s.selector} (${s.fontSizePx}px) "${s.text}"`);
        }
        for (const u of m.uppercase) {
          console.log(`      RENDERED UPPERCASE: ${u.selector} "${u.text}"`);
        }
      }
    }
  }
}

console.log("\n==============================================================================");
console.log("AUDIT COMPLETE");
console.log("==============================================================================");
