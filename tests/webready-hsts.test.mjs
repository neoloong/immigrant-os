import assert from "node:assert/strict";
import test from "node:test";
import { importTs } from "./helpers/ts-module.mjs";

// HSTS policy locks (web-readiness round, 2026-12-14). The canonical host
// carries the staged strong policy; every other https host keeps the existing
// short policy; http responses carry no policy at all.
const { withTransportHeaders } = await importTs("lib/http-boundary.ts");

const CANONICAL_POLICY = "max-age=15768000";
const SHORT_POLICY = "max-age=86400";

function reply(headers = {}) {
  return new Response("synthetic", { status: 200, headers });
}

const policyHeaders = (response) => [...response.headers.entries()].filter(([key]) => key === "strict-transport-security");

test("HSTS: the canonical https host gets the staged strong policy with no includeSubDomains and no preload", () => {
  const response = withTransportHeaders(new Request("https://immigrantos.com/"), reply());
  const policy = response.headers.get("strict-transport-security");
  assert.equal(policy, CANONICAL_POLICY);
  assert.doesNotMatch(policy, /includeSubDomains/i);
  assert.doesNotMatch(policy, /preload/i);
  assert.equal(policyHeaders(response).length, 1);
  assert.equal(response.status, 200);
});

test("HSTS: www and every other https host keep the existing short policy", () => {
  for (const url of [
    "https://www.immigrantos.com/",
    "https://app.immigrantos.com/",
    "https://immigrantos.com.example.test/",
    "https://immigrant-os.neoloong.workers.dev/",
    "https://immigrant-os.neoloong.chatgpt.site/",
  ]) {
    const response = withTransportHeaders(new Request(url), reply());
    assert.equal(response.headers.get("strict-transport-security"), SHORT_POLICY, url);
    assert.doesNotMatch(response.headers.get("strict-transport-security"), /includeSubDomains|preload/i, url);
    assert.equal(policyHeaders(response).length, 1, url);
  }
});

test("HSTS: http responses carry no policy", () => {
  for (const url of ["http://immigrantos.com/", "http://www.immigrantos.com/", "http://immigrant-os.neoloong.workers.dev/"]) {
    const response = withTransportHeaders(new Request(url), reply());
    assert.equal(response.headers.get("strict-transport-security"), null, url);
  }
});

test("HSTS: an existing policy header is overwritten, never appended or duplicated", () => {
  const existing = "max-age=31536000; includeSubDomains; preload";
  const canonical = withTransportHeaders(new Request("https://immigrantos.com/"), reply({ "strict-transport-security": existing }));
  assert.equal(canonical.headers.get("strict-transport-security"), CANONICAL_POLICY);
  assert.equal(policyHeaders(canonical).length, 1);
  const other = withTransportHeaders(new Request("https://other.example.test/"), reply({ "strict-transport-security": existing }));
  assert.equal(other.headers.get("strict-transport-security"), SHORT_POLICY);
  assert.equal(policyHeaders(other).length, 1);
});

test("HSTS: other response headers and the body survive the policy change", async () => {
  const response = withTransportHeaders(new Request("https://immigrantos.com/privacy"), reply({ "cache-control": "private, no-store", "x-synthetic": "kept" }));
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("x-synthetic"), "kept");
  assert.equal(await response.text(), "synthetic");
});
