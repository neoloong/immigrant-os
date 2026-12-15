import assert from "node:assert/strict";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

// Helpers for the local synthetic full-loop test.
//
// This module is imported first by that test, so everything installed here is
// in place before the built Worker is evaluated. Two protections live here:
//
// 1. A fetch stub that answers the mailer endpoint locally. The built Worker
//    captures the original fetch exactly once, when its module is evaluated
//    (`globalThis[Symbol.for("vinext.fetchCache.originalFetch")] ??= globalThis.fetch`),
//    and the vinext fetch cache routes every later global fetch call to that
//    captured function. A stub installed after that capture would never be
//    called and a real request would leave the process. The stub is therefore
//    put on the capture symbol as well as on globalThis.fetch, and the test
//    asserts that the captured fetch is the stub.
//
// 2. A console capture. A sign-in code, a deletion code, an agent token or a
//    credential must never be printed. The capture makes that checkable
//    instead of a promise in a comment. The captured lines are deliberately
//    not echoed in failure messages, so a secret cannot leak into the log.

const CAPTURE_KEY = Symbol.for("vinext.fetchCache.originalFetch");

if (globalThis[CAPTURE_KEY] !== undefined) {
  throw new Error(
    "The vinext fetch-cache module was already evaluated in this process, so the local " +
    "mailer stub can no longer guarantee that no request leaves the process. " +
    "Import tests/helpers/local-loop.mjs before the built Worker.",
  );
}

export const mail = [];
export const mailErrors = [];
export const consoleLines = [];

const pristineFetch = globalThis.fetch;

export const stubFetch = async (url, options) => {
  try {
    assert.equal(String(url), "https://api.resend.com/emails", "no real network permitted");
    mail.push(JSON.parse(options.body));
    return Response.json({ id: "synthetic-mail" });
  } catch (error) {
    mailErrors.push(`${String(url)} :: ${error?.message ?? error}`);
    throw error;
  }
};

globalThis.fetch = stubFetch;
globalThis[CAPTURE_KEY] = stubFetch;

for (const method of ["log", "info", "warn", "error", "debug"]) {
  console[method] = (...args) => {
    consoleLines.push(`${method}: ${args.map((value) => (typeof value === "string" ? value : String(value))).join(" ")}`);
  };
}

/** The built Worker must hold the local stub as its captured original fetch. */
export function assertMailerStubCaptured() {
  assert.equal(globalThis[CAPTURE_KEY], stubFetch, "the built Worker must capture the local mailer stub as the original fetch");
  assert.notEqual(globalThis[CAPTURE_KEY], pristineFetch, "the built Worker must not capture the real network fetch");
}

// Node prints this notice itself when the test opens its in-memory SQLite
// database. It is environmental noise, not output of the loop, so it is the
// one line the emptiness check tolerates. Every other line fails the test.
const KNOWN_NOISE = /ExperimentalWarning: SQLite is an experimental feature/;

/**
 * Nothing may be printed, and no secret value may appear in what was printed.
 * The captured lines are counted, never echoed, so a secret cannot reach the
 * log through a failure message.
 */
export function assertNoConsoleOutput(secrets = []) {
  for (const secret of secrets) {
    if (!secret) continue;
    for (const line of consoleLines) {
      assert.equal(line.includes(secret), false, "a secret value reached the console");
    }
  }
  const printed = consoleLines.filter((line) => !KNOWN_NOISE.test(line));
  assert.equal(
    printed.length,
    0,
    `the loop printed ${printed.length} console line(s) other than the known Node SQLite experimental notice`,
  );
}

const BUNDLE_URL = new URL("../../dist/server/index.js", import.meta.url);
const SOURCE_DIRS = ["app", "lib", "worker", "db", "build", "public"];
const SOURCE_FILES = ["vite.config.ts", "next.config.ts", "wrangler.jsonc", "package.json"];

/**
 * The built Worker must not be older than the sources it is built from.
 * `npm test` builds first, so this only fires for a bare `node --test` run
 * against a stale bundle, where the test would otherwise prove nothing about
 * the current source.
 */
export async function assertBundleFresh() {
  let bundleStat;
  try {
    bundleStat = await stat(BUNDLE_URL);
  } catch {
    throw new Error("dist/server/index.js is missing: run `npm run build` (or `npm test`, which builds first).");
  }
  let newest = { path: "", mtimeMs: 0 };
  const consider = async (path) => {
    const info = await stat(path);
    if (info.mtimeMs > newest.mtimeMs) newest = { path, mtimeMs: info.mtimeMs };
  };
  for (const dir of SOURCE_DIRS) {
    const entries = await readdir(new URL(`../../${dir}/`, import.meta.url), { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      await consider(join(entry.parentPath, entry.name));
    }
  }
  for (const file of SOURCE_FILES) {
    await consider(new URL(`../../${file}`, import.meta.url).pathname);
  }
  assert.ok(
    newest.mtimeMs <= bundleStat.mtimeMs,
    `the built Worker (dist/server/index.js) is older than ${newest.path}: run \`npm run build\` ` +
    "(or `npm test`, which builds first) before running this test against the bundle.",
  );
}
