import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import worker from "../dist/server/index.js";

test("one-click connect: minted token self-checks over MCP, guide teaches the one-paste flow", async (t) => {
  const mf = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('test'); } }", d1Databases: ["DB"], r2Buckets: ["BUCKET"] });
  try {
    const env = { DB: await mf.getD1Database("DB"), BUCKET: await mf.getR2Bucket("BUCKET"), ASSETS: { fetch: () => new Response("Not found", { status: 404 }) }, AGENT_MCP_ENABLED: "true" };
    const ctx = { waitUntil() {}, passThroughOnException() {} };
    const a = "connect-a@example.test";
    const web = async (path, method = "GET", body) => {
      const headers = new Headers({ "oai-authenticated-user-email": a });
      if (body) headers.set("content-type", "application/json");
      const response = await worker.fetch(new Request(`http://localhost${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, ctx);
      return response;
    };
    const rpc = async (token, method, params = {}) => {
      const response = await worker.fetch(new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }), env, ctx);
      return response;
    };
    let minted;

    await t.test("minting a one-click token returns a 90-day credential", async () => {
      const response = await web("/api/agent-tokens", "POST", { label: "One-click connect · Nov 29, 2026", scopes: "read" });
      assert.ok(response.ok, await response.clone().text());
      minted = await response.json();
      assert.match(minted.token, /^ios_[a-f0-9]{64}$/);
      assert.equal(minted.agentToken.label, "One-click connect · Nov 29, 2026");
      assert.equal(minted.agentToken.scopes, "read");
      const days = (new Date(minted.agentToken.expiresAt).getTime() - Date.now()) / 86400000;
      assert.ok(days > 89 && days <= 90.1, `expiry ${days} days out`);
    });

    await t.test("the minted token passes the prompt's self-check (list_profiles, list_cases)", async () => {
      const tools = await (await rpc(minted.token, "tools/list")).json();
      // A read-scope token sees only the 7 read tools; the self-check needs just two of them.
      assert.equal(tools.result.tools.length, 7);
      assert.ok(tools.result.tools.some((tool) => tool.name === "list_profiles"));
      assert.ok(tools.result.tools.some((tool) => tool.name === "list_cases"));
      const profiles = await (await rpc(minted.token, "tools/call", { name: "list_profiles", arguments: {} })).json();
      assert.equal(profiles.result.isError, false);
      const cases = await (await rpc(minted.token, "tools/call", { name: "list_cases", arguments: {} })).json();
      assert.equal(cases.result.isError, false);
      assert.deepEqual(cases.result.structuredContent.cases, []);
      assert.match(cases.result.structuredContent.limitation, /legal deadline or eligibility determination/);
      // A read-scope token cannot write, even when the prompt asks nicely.
      const write = await (await rpc(minted.token, "tools/call", { name: "add_case", arguments: { receiptNumber: "IOE1234567890" } })).json();
      assert.ok(write.error?.code === -32003 || write.result?.isError === true, JSON.stringify(write));
    });

    await t.test("revoking the token ends the connection", async () => {
      const response = await web(`/api/agent-tokens?id=${encodeURIComponent(minted.agentToken.id)}`, "DELETE");
      assert.ok(response.ok);
      assert.equal((await rpc(minted.token, "tools/list")).status, 401);
    });

    await t.test("/agents guide leads with the one-paste flow and keeps the starter prompt", async () => {
      const response = await worker.fetch(new Request("http://localhost/agents"), env, ctx);
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.doesNotMatch(html, /\bprompts?\b/i);
      assert.ok(html.includes("You can't connect by pasting this into ChatGPT on the web or the Gemini app."));
      assert.ok(html.includes("Copy setup message"), "guide names the one-click button");
      assert.ok(html.includes("Paste this into Codex, Claude Code or Google Antigravity"), "guide has the one-paste section");
      assert.ok(html.includes("Manual setup"), "manual path remains documented");
      assert.ok(html.includes("Use my Immigrant OS connector to help maintain my saved immigration records."), "starter prompt still embedded");
    });
  } finally {
    await mf.dispose();
  }
});
