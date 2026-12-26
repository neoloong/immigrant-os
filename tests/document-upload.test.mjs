import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { importTs } from "./helpers/ts-module.mjs";

const { default: worker } = await import("../dist/server/index.js");
const limits = await importTs("lib/upload-limits.ts");
const signatures = await importTs("lib/file-signatures.ts");

const {
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_LABEL,
  UPLOAD_CONTENTS_MISMATCH_MESSAGE,
  UPLOAD_EMPTY_MESSAGE,
  UPLOAD_TOO_LARGE_MESSAGE,
  apiFailureMessage,
} = limits;

const ctx = { waitUntil() {}, passThroughOnException() {} };
const owner = "upload@example.test";

// Minimal files that really start with the signature of their format.
const PDF_BYTES = new Uint8Array(Buffer.from("%PDF-1.4\n1 0 obj\n<< >>\nendobj\ntrailer\n<< >>\n%%EOF\n"));
const PNG_BYTES = new Uint8Array(Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54,
  0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
  0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]));
const JPEG_BYTES = new Uint8Array(Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]));
const TEXT_BYTES = new Uint8Array(Buffer.from("This is a note, not a photo or a PDF.\n"));
const RANDOM_BYTES = new Uint8Array(16 * 1024).map((_, index) => (index * 37 + 11) % 256);

async function fixture(t) {
  const DB = sqliteD1();
  t.after(() => DB.close());
  for (const file of (await readdir(new URL("../drizzle", import.meta.url))).filter((f) => f.endsWith(".sql")).sort()) {
    DB.exec(await readFile(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
  }
  const objects = new Map();
  const puts = [];
  const BUCKET = {
    async put(key, value, options) { puts.push({ key, value, options }); objects.set(key, value); },
    async get(key) { return objects.has(key) ? { body: new Blob([objects.get(key)]).stream() } : null; },
    async delete(key) { objects.delete(key); },
    async list({ prefix }) {
      return { objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })), truncated: false };
    },
  };
  const env = {
    AUTH_MODE: "dispatch", AGENT_MCP_ENABLED: "true", ASSISTANT_LLM_ENABLED: "false",
    DB, BUCKET, ASSETS: { fetch: () => new Response(null, { status: 404 }) },
  };
  const upload = (bytes, filename, type) => {
    const form = new FormData();
    form.set("file", new File([bytes], filename, { type }));
    return worker.fetch(new Request("https://upload.test/api/documents", {
      method: "POST",
      headers: { "oai-authenticated-user-email": owner, origin: "https://upload.test" },
      body: form,
    }), env, ctx);
  };
  const storedDocuments = async () => (await DB.prepare("SELECT filename, mime_type, size_bytes FROM documents WHERE owner=?").bind(owner).all()).results;
  return { DB, BUCKET, objects, puts, upload, storedDocuments };
}

test("uploads: the stored type comes from the file contents, not from the browser", async (t) => {
  const f = await fixture(t);

  await t.test("random bytes named like a photo are refused with a readable message", async () => {
    const response = await f.upload(RANDOM_BYTES, "fake.jpg", "image/jpeg");
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, UPLOAD_CONTENTS_MISMATCH_MESSAGE);
    assert.match(UPLOAD_CONTENTS_MISMATCH_MESSAGE, /don't match a PDF, JPEG, or PNG/);
    assert.deepEqual(await f.storedDocuments(), []);
    assert.equal(f.objects.size, 0, "nothing may reach storage");
  });

  await t.test("a renamed text file is refused whatever it is called", async () => {
    for (const [filename, type] of [["notes.png", "image/png"], ["notes.pdf", "application/pdf"], ["notes.jpg", "image/jpeg"]]) {
      const response = await f.upload(TEXT_BYTES, filename, type);
      assert.equal(response.status, 400, filename);
      assert.equal((await response.json()).error, UPLOAD_CONTENTS_MISMATCH_MESSAGE, filename);
    }
    assert.deepEqual(await f.storedDocuments(), []);
    assert.equal(f.objects.size, 0);
  });

  await t.test("contents that disagree with the declared type are refused", async () => {
    for (const [bytes, filename, type] of [
      [PNG_BYTES, "photo.jpg", "image/jpeg"],
      [JPEG_BYTES, "photo.png", "image/png"],
      [PDF_BYTES, "scan.jpg", "image/jpeg"],
      [PDF_BYTES, "scan.png", "image/png"],
    ]) {
      const response = await f.upload(bytes, filename, type);
      assert.equal(response.status, 400, filename);
      assert.equal((await response.json()).error, UPLOAD_CONTENTS_MISMATCH_MESSAGE, filename);
    }
    assert.deepEqual(await f.storedDocuments(), []);
    assert.equal(f.objects.size, 0);
  });

  await t.test("a real PDF, JPEG and PNG are accepted and stored with their own type", async () => {
    for (const [bytes, filename, type] of [
      [PDF_BYTES, "scan.pdf", "application/pdf"],
      [JPEG_BYTES, "photo.jpg", "image/jpeg"],
      [PNG_BYTES, "photo.png", "image/png"],
    ]) {
      const response = await f.upload(bytes, filename, type);
      assert.equal(response.status, 201, await response.clone().text());
      const { document } = await response.json();
      assert.equal(document.mimeType, type, filename);
      assert.equal(document.sizeBytes, bytes.length, filename);
      const stored = (await f.storedDocuments()).find((row) => row.filename === filename);
      assert.equal(stored.mime_type, type, filename);
    }
    assert.equal(f.objects.size, 3);
    for (const put of f.puts) {
      const type = put.options?.httpMetadata?.contentType;
      assert.ok(["application/pdf", "image/jpeg", "image/png"].includes(type), "stored content type");
      assert.ok(put.value instanceof ArrayBuffer || ArrayBuffer.isView(put.value), "the bytes are reused for storage");
    }
  });

  await t.test("the stored type is the type of the bytes", async () => {
    const response = await f.upload(PDF_BYTES, "scan.pdf", "application/pdf");
    assert.equal(response.status, 201);
    const { document } = await response.json();
    assert.equal(document.mimeType, "application/pdf");
  });
});

test("uploads: unsupported formats are still refused before anything is read", async (t) => {
  const f = await fixture(t);
  for (const [filename, type] of [["tool.exe", "application/x-msdownload"], ["bundle.zip", "application/zip"], ["notes.txt", "text/plain"]]) {
    const response = await f.upload(RANDOM_BYTES, filename, type);
    assert.equal(response.status, 400, filename);
    assert.equal((await response.json()).error, "Only PDF, JPEG, and PNG files are supported.", filename);
  }
  assert.deepEqual(await f.storedDocuments(), []);
  assert.equal(f.objects.size, 0);
});

test("uploads: an empty file is refused with a readable message", async (t) => {
  const f = await fixture(t);
  const response = await f.upload(new Uint8Array(), "empty.pdf", "application/pdf");
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, UPLOAD_EMPTY_MESSAGE);
  assert.deepEqual(await f.storedDocuments(), []);
});

test("uploads: the size limit is the one the app promises, with a friendly error above it", async (t) => {
  const f = await fixture(t);
  const atLimit = new Uint8Array(MAX_UPLOAD_BYTES);
  atLimit.set(PDF_BYTES.subarray(0, 8), 0);
  const accepted = await f.upload(atLimit, "big.pdf", "application/pdf");
  assert.equal(accepted.status, 201, await accepted.clone().text());
  assert.equal((await accepted.json()).document.sizeBytes, MAX_UPLOAD_BYTES);

  const overLimit = new Uint8Array(MAX_UPLOAD_BYTES + 1);
  overLimit.set(PDF_BYTES.subarray(0, 8), 0);
  const refused = await f.upload(overLimit, "too-big.pdf", "application/pdf");
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error, UPLOAD_TOO_LARGE_MESSAGE);
  assert.match(UPLOAD_TOO_LARGE_MESSAGE, /10 MB/);
});

test("uploads: the shared limit is one number and stays under the framework body cap", async () => {
  assert.equal(MAX_UPLOAD_BYTES, 10 * 1024 * 1024);
  assert.equal(MAX_UPLOAD_LABEL, "10 MB");
  assert.equal(signatures.sniffFileType(PDF_BYTES), "application/pdf");
  assert.equal(signatures.sniffFileType(JPEG_BYTES), "image/jpeg");
  assert.equal(signatures.sniffFileType(PNG_BYTES), "image/png");
  assert.equal(signatures.sniffFileType(RANDOM_BYTES), null);

  // Every multipart POST passes the framework's server-action body guard
  // before the route handler runs, so that guard must stay above the file
  // limit (plus the multipart envelope) or large uploads are refused before
  // the app can answer with its own message.
  const bundle = await readFile(new URL("../dist/server/index.js", import.meta.url), "utf8");
  const match = /__MAX_ACTION_BODY_SIZE = (\d+);/.exec(bundle);
  assert.ok(match, "the built Worker must carry the configured body size limit");
  assert.ok(Number(match[1]) > MAX_UPLOAD_BYTES, `the framework body cap ${match[1]} must stay above ${MAX_UPLOAD_BYTES}`);

  // The limit is stated in one place only: no screen or answer may repeat a
  // hardcoded number that can drift away from the enforced one.
  for (const file of ["app/page.tsx", "app/api/documents/route.ts", "lib/assistant-deterministic.ts"]) {
    const text = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /\b\d+(\.\d+)? ?MB\b/, `${file} must not repeat the limit`);
  }
});

test("uploads: a failed request reads as a sentence, not as a status code", () => {
  assert.equal(apiFailureMessage(413), UPLOAD_TOO_LARGE_MESSAGE);
  assert.equal(apiFailureMessage(413, ""), UPLOAD_TOO_LARGE_MESSAGE);
  assert.equal(apiFailureMessage(413, undefined), UPLOAD_TOO_LARGE_MESSAGE);
  assert.equal(apiFailureMessage(400, "That case does not belong to this profile."), "That case does not belong to this profile.");
  assert.equal(apiFailureMessage(500), "Request failed (500).");
  assert.equal(apiFailureMessage(500, null), "Request failed (500).");
});
