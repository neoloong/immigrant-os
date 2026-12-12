import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveAppPageHead } from "../node_modules/vinext/dist/server/app-page-head.js";
import { MetadataHead, ViewportHead } from "../node_modules/vinext/dist/shims/metadata.js";

test("vinext's unbundled dev head renderer emits one cover viewport from the actual layout", async () => {
  const root = resolve(import.meta.dirname, "..");
  const cache = join(root, "node_modules/.cache");
  await mkdir(cache, { recursive: true });
  const temp = await mkdtemp(join(cache, "viewport-render-"));
  try {
    // Only styling/font loading is stubbed. Metadata, viewport and layout markup
    // come from the actual app, resolved/rendered by vinext's dev source modules.
    await build({
      entryPoints: [join(root, "app/layout.tsx")], bundle: true, platform: "node",
      format: "esm", jsx: "automatic", packages: "external", loader: { ".css": "empty" },
      outfile: join(temp, "layout.mjs"),
      plugins: [{ name: "test-fonts", setup(build) {
        build.onResolve({ filter: /^next\/font\/google$/ }, () => ({ path: "fonts", namespace: "test-fonts" }));
        build.onLoad({ filter: /.*/, namespace: "test-fonts" }, () => ({ contents: "export const Geist = () => ({ variable: '' }); export const Geist_Mono = Geist;" }));
      } }],
    });
    const layout = await import(pathToFileURL(join(temp, "layout.mjs")).href);
    const head = await resolveAppPageHead({ layoutModules: [layout], pageModule: null, params: {}, routePath: "/", metadataRoutes: [] });
    const html = renderToStaticMarkup(React.createElement(layout.default, null,
      React.createElement(MetadataHead, { metadata: head.metadata }),
      React.createElement(ViewportHead, { viewport: head.viewport }),
      React.createElement("main", null, "Synthetic app content"),
    ));
    const metas = html.match(/<meta\b(?=[^>]*\bname="viewport")[^>]*>/g) ?? [];
    assert.equal(metas.length, 1);
    assert.match(metas[0], /content="width=device-width, initial-scale=1, viewport-fit=cover"/);
    assert.doesNotMatch(metas[0], /maximum-scale|minimum-scale|user-scalable/);
    assert.match(html, /name="theme-color" content="#ffffff"/);
  } finally { await rm(temp, { recursive: true, force: true }); }
});
