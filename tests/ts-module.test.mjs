import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { importTs } from "./helpers/ts-module.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const exec = promisify(execFile);

test("TS imports reload changed dependencies and isolate concurrent graphs", async (t) => {
  const dir = await mkdtemp(join(root, "node_modules/.cache/ts-module-fixture-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = join(dir, "entry.ts"), dep = join(dir, "dep.ts");
  await writeFile(entry, 'export { value } from "./dep";');
  await writeFile(dep, 'export const value: string = "before";');
  const repoPath = relative(root, entry);
  assert.equal((await importTs(repoPath)).value, "before");
  await writeFile(dep, 'export const value: string = "after";');
  assert.equal((await importTs(repoPath)).value, "after");
  const modules = await Promise.all(Array.from({ length: 8 }, () => importTs(repoPath)));
  assert.ok(modules.every((m) => m.value === "after"));
});

test("parallel child processes import overlapping TS graphs and clean their own cache directories", async () => {
  const cache = join(root, "node_modules/.cache/ts-test-modules");
  const script = `
    import assert from "node:assert/strict";
    import { importTs } from "./tests/helpers/ts-module.mjs";
    for (let i = 0; i < 3; i++) {
      const [rules, assistant] = await Promise.all([importTs("lib/rules.ts"), importTs("lib/assistant-deterministic.ts")]);
      assert.equal(typeof rules.buildPlan, "function");
      assert.equal(typeof assistant.deterministicAnswer, "function");
      const plan = rules.buildPlan({ lifecycleStage: "GREEN_CARD" });
      assert.match(assistant.deterministicAnswer("export calendar", 1, plan).answer, /calendar alarms/);
    }
    console.log(process.pid);
  `;
  const children = await Promise.all(Array.from({ length: 6 }, () => exec(process.execPath, ["--input-type=module", "-e", script], { cwd: root })));
  const remaining = await readdir(cache);
  for (const { stdout } of children) assert.ok(!remaining.some((name) => name.startsWith(`${stdout.trim()}-`)), "child cache removed on exit");
});
