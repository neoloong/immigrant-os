import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import worker from "../dist/server/index.js";

test("case center: categories, status history, family scope, document links", async (t) => {
  const mf = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('test'); } }", d1Databases: ["DB"], r2Buckets: ["BUCKET"] });
  try {
    const env = { DB: await mf.getD1Database("DB"), BUCKET: await mf.getR2Bucket("BUCKET"), ASSETS: { fetch: () => new Response("Not found", { status: 404 }) } };
    const call = async (owner, path, method = "GET", body) => {
      const headers = new Headers();
      if (owner) headers.set("oai-authenticated-user-email", owner);
      if (body && !(body instanceof FormData)) headers.set("content-type", "application/json");
      return worker.fetch(new Request(`http://localhost${path}`, { method, headers, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined }), env, { waitUntil() {}, passThroughOnException() {} });
    };
    const json = async (...args) => {
      const response = await call(...args);
      const value = await response.json();
      assert.ok(response.ok, JSON.stringify(value));
      return value;
    };
    const a = "case-center-a@example.test", b = "case-center-b@example.test";
    await json(a, "/api/profile", "PUT", { displayName: "Primary Person", lifecycleStage: "H1B", statusSubtype: "H1B" });
    const primaryId = (await json(a, "/api/profile")).profile.id;
    let h1bCase, gcCase, spouseCase;

    await t.test("case create stores category and filed date, and infers category from the form", async () => {
      h1bCase = (await json(a, "/api/cases", "POST", { receiptNumber: "IOE1111111111", formType: "I-129", nickname: "H-1B petition" })).case;
      assert.equal(h1bCase.category, "H1B");
      assert.equal(h1bCase.statusSource, "user");
      gcCase = (await json(a, "/api/cases", "POST", { receiptNumber: "IOE2222222222", formType: "I-485", category: "GREEN_CARD", filedDate: "2026-01-15" })).case;
      assert.equal(gcCase.category, "GREEN_CARD");
      assert.equal(gcCase.filedDate, "2026-01-15");
      const bad = await call(a, "/api/cases", "POST", { receiptNumber: "IOE3333333333", category: "BOGUS" });
      assert.equal(bad.status, 400);
      const badDate = await call(a, "/api/cases", "POST", { receiptNumber: "IOE3333333333", filedDate: "2026-02-30" });
      assert.equal(badDate.status, 400);
    });

    await t.test("status updates append to history, newest first", async () => {
      const before = (await json(a, `/api/cases?history=${h1bCase.id}`)).events;
      assert.equal(before.length, 1);
      assert.equal(before[0].statusText, "Not checked");
      const updated = (await json(a, "/api/cases", "PATCH", { id: h1bCase.id, statusText: "Case Was Received" })).case;
      assert.equal(updated.statusText, "Case Was Received");
      assert.ok(updated.lastCheckedAt);
      const after = (await json(a, `/api/cases?history=${h1bCase.id}`)).events;
      assert.equal(after.length, 2);
      assert.equal(after[0].statusText, "Case Was Received");
      assert.equal(after[1].statusText, "Not checked");
      const listed = (await json(a, "/api/cases")).cases.find((entry) => entry.id === h1bCase.id);
      assert.equal(listed.statusText, "Case Was Received");
      assert.equal((await call(b, "/api/cases", "PATCH", { id: h1bCase.id, statusText: "Hijacked" })).status, 404);
      assert.equal((await json(a, "/api/cases")).cases.find((entry) => entry.id === h1bCase.id).statusText, "Case Was Received");
    });

    await t.test("scope=all spans profiles of one owner and stays owner-isolated", async () => {
      const second = (await json(a, "/api/profile", "POST", { displayName: "Spouse", lifecycleStage: "F1", statusSubtype: "F1" })).profile;
      assert.ok(second?.id);
      spouseCase = (await json(a, "/api/cases", "POST", { receiptNumber: "MSC3333333333", formType: "I-539", profileId: second.id })).case;
      assert.equal(spouseCase.category, "VISITOR_EXT");
      const all = (await json(a, "/api/cases?scope=all")).cases;
      assert.equal(all.length, 3);
      assert.ok(all.some((entry) => entry.id === spouseCase.id && entry.profileId === second.id));
      assert.ok(all.some((entry) => entry.id === h1bCase.id && entry.profileId === primaryId));
      assert.equal((await json(b, "/api/cases?scope=all")).cases.length, 0);
      assert.equal((await json(a, `/api/cases?profileId=${encodeURIComponent(second.id)}`)).cases.length, 1);
    });

    await t.test("documents link to cases and unlink when the case is removed", async () => {
      const form = new FormData();
      form.set("file", new File(["%PDF-1.4\nnotice-bytes"], "receipt-notice.pdf", { type: "application/pdf" }));
      form.set("kind", "USCIS notice");
      form.set("caseId", gcCase.id);
      await json(a, "/api/documents", "POST", form);
      const allDocs = (await json(a, "/api/documents?scope=all")).documents;
      const linked = allDocs.find((entry) => entry.filename === "receipt-notice.pdf");
      assert.ok(linked);
      assert.equal(linked.caseId, gcCase.id);

      const badForm = new FormData();
      badForm.set("file", new File(["%PDF-1.4\nx"], "bogus.pdf", { type: "application/pdf" }));
      badForm.set("kind", "Other");
      badForm.set("caseId", "no-such-case");
      assert.equal((await call(a, "/api/documents", "POST", badForm)).status, 400);

      await json(a, `/api/cases?id=${gcCase.id}`, "DELETE");
      assert.equal((await call(a, `/api/cases?history=${gcCase.id}`)).status, 404);
      const afterDocs = (await json(a, "/api/documents?scope=all")).documents;
      assert.equal(afterDocs.find((entry) => entry.filename === "receipt-notice.pdf").caseId, null);
    });
  } finally {
    await mf.dispose();
  }
});
