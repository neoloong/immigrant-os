import assert from "node:assert/strict";
import test from "node:test";

const developmentPreviewMeta =
  /<meta(?=[^>]*\bname=["']codex-preview["'])(?=[^>]*\bcontent=["']development["'])[^>]*>/i;

test("built app renders preview metadata and exactly one cover viewport", async () => {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  const response = await worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html", "oai-authenticated-user-email": "preview@immigrantos.local" },
    }),
    {
      AUTH_MODE: "dispatch",
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );

  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-type") ?? "",
    /^text\/html\b/i,
  );
  const html = await response.text();
  assert.match(html, developmentPreviewMeta);
  const viewports = html.match(/<meta\b(?=[^>]*\bname=["']viewport["'])[^>]*>/gi) ?? [];
  assert.equal(viewports.length, 1, "the built app must render exactly one viewport meta");
  assert.match(viewports[0], /width=device-width/);
  assert.match(viewports[0], /initial-scale=1/);
  assert.match(viewports[0], /viewport-fit=cover/);
  assert.doesNotMatch(viewports[0], /maximum-scale|minimum-scale|user-scalable/);
});
