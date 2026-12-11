import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

// Imports a TypeScript module from the repo for unit tests: transpiles it and
// every relative import it reaches into node_modules/.cache/ts-test-modules
// (so bare imports such as drizzle-orm still resolve from node_modules).
// Same approach as tests/uscis-torch.test.mjs, extended to multi-file modules.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CACHE = join(ROOT, "node_modules/.cache/ts-test-modules");
mkdirSync(CACHE, { recursive: true });
const RUN = mkdtempSync(join(CACHE, `${process.pid}-`));
// Never reuse another process's output (including after PID reuse). Normal
// exits remove only our directory; interrupted runs are cleared by npm ci.
process.once("exit", () => rmSync(RUN, { recursive: true, force: true }));

function resolveSource(fromFile, specifier) {
  const base = resolve(dirname(fromFile), specifier);
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`Cannot resolve ${specifier} from ${fromFile}`);
}

const outPath = (out, source) => join(out, relative(ROOT, source)).replace(/\.tsx?$/, ".mjs");

async function emit(source, seen, out) {
  if (seen.has(source)) return;
  seen.add(source);
  const text = await readFile(source, "utf8");
  let { outputText } = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: source,
  });
  const deps = [];
  outputText = outputText.replace(/(from\s+|import\s*\(\s*)(["'])(\.{1,2}\/[^"']+)\2/g, (_, lead, quote, specifier) => {
    const dep = resolveSource(source, specifier);
    deps.push(dep);
    let rel = relative(dirname(outPath(out, source)), outPath(out, dep));
    if (!rel.startsWith(".")) rel = `./${rel}`;
    return `${lead}${quote}${rel}${quote}`;
  });
  await mkdir(dirname(outPath(out, source)), { recursive: true });
  await writeFile(outPath(out, source), outputText);
  for (const dep of deps) await emit(dep, seen, out);
}

export async function importTs(repoPath) {
  const source = join(ROOT, repoPath);
  // A fresh graph per call also isolates concurrent imports in this process
  // and avoids Node's ESM cache returning an older source version. Publish to
  // the importer only after the entire graph is written; no other call reads it.
  const out = await mkdtemp(join(RUN, "graph-"));
  await emit(source, new Set(), out);
  return import(pathToFileURL(outPath(out, source)).href);
}
