import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

// Imports a TypeScript module from the repo for unit tests: transpiles it and
// every relative import it reaches into node_modules/.cache/ts-test-modules
// (so bare imports such as drizzle-orm still resolve from node_modules).
// Same approach as tests/uscis-torch.test.mjs, extended to multi-file modules.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const OUT = join(ROOT, "node_modules/.cache/ts-test-modules");

function resolveSource(fromFile, specifier) {
  const base = resolve(dirname(fromFile), specifier);
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`Cannot resolve ${specifier} from ${fromFile}`);
}

const outPath = (source) => join(OUT, relative(ROOT, source)).replace(/\.tsx?$/, ".mjs");

async function emit(source, seen) {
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
    let rel = relative(dirname(outPath(source)), outPath(dep));
    if (!rel.startsWith(".")) rel = `./${rel}`;
    return `${lead}${quote}${rel}${quote}`;
  });
  await mkdir(dirname(outPath(source)), { recursive: true });
  await writeFile(outPath(source), outputText);
  for (const dep of deps) await emit(dep, seen);
}

export async function importTs(repoPath) {
  const source = join(ROOT, repoPath);
  await emit(source, new Set());
  return import(pathToFileURL(outPath(source)).href);
}
