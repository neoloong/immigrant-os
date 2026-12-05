import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../lib/uscis-torch.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const torch = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

// Payloads below are the verbatim shapes from the official portal docs:
// - token + case status examples: https://developer.uscis.gov/node/103
// - error format: https://developer.uscis.gov/get-started/sandbox
const TOKEN_PAYLOAD = {
  refresh_token_expires_in: "0",
  api_product_list: "[Case Status API - Sandbox, first-case-sbox]",
  api_product_list_json: ["Case Status API - Sandbox", "first-case-sbox"],
  organization_name: "uscis",
  token_type: "Bearer",
  issued_at: "1720723543834",
  client_id: "client-id-for-test",
  access_token: "sandbox-access-token",
  application_name: "app-uuid",
  scope: "",
  expires_in: "1799",
  refresh_count: "0",
  status: "approved",
};

const CASE_PAYLOAD = {
  case_status: {
    receiptNumber: "EAC9999103402",
    formType: "I-130",
    submittedDate: "09-05-2023 14:28:46",
    modifiedDate: "09-05-2023 14:28:46",
    current_case_status_text_en: "Case Approval Was Affirmed",
    current_case_status_desc_en:
      "The approval of your case, Receipt Number EAC9999103402, was affirmed and your case is in final review.",
    current_case_status_text_es: "Aprobación De Caso Reafirmada",
    current_case_status_desc_es:
      "Se ratificó la aprobación del caso para su Número de Recibo EAC9999103402.",
    hist_case_status: null,
  },
  message: "Query was successful for payload {'receipt_number': 'EAC9999103402'}",
};

const PROBLEM_PAYLOAD = {
  errors: [
    {
      code: "CASE_NOT_FOUND",
      message: "No case found for the given receipt number.",
      category: "case-status",
      reference: "https://developer.uscis.gov/",
      status: 404,
      traceId: "trace-for-test",
    },
  ],
};

const jsonResponse = (status, payload) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => payload,
  text: async () => JSON.stringify(payload),
});

const ENV = {
  USCIS_SYNC_ENABLED: "true",
  USCIS_TORCH_CLIENT_ID: "client-id-for-test",
  USCIS_TORCH_CLIENT_SECRET: "client-secret-for-test",
};

test("uscis torch: sync gate requires the flag and both credentials", () => {
  assert.equal(torch.isUscisSyncEnabled(ENV), true);
  assert.equal(torch.isUscisSyncEnabled({ ...ENV, USCIS_SYNC_ENABLED: "false" }), false);
  assert.equal(torch.isUscisSyncEnabled({ USCIS_TORCH_CLIENT_ID: "x", USCIS_TORCH_CLIENT_SECRET: "y" }), false);
  assert.equal(torch.isUscisSyncEnabled({ USCIS_SYNC_ENABLED: "true", USCIS_TORCH_CLIENT_ID: "x" }), false);
  assert.equal(torch.isUscisSyncEnabled({ USCIS_SYNC_ENABLED: "true", USCIS_TORCH_CLIENT_SECRET: "y" }), false);
  assert.equal(torch.isUscisSyncEnabled({}), false);
});

test("uscis torch: base URL defaults to the sandbox host", () => {
  assert.equal(torch.torchBaseUrl({}), "https://api-int.uscis.gov");
  assert.equal(torch.TORCH_SANDBOX_BASE_URL, "https://api-int.uscis.gov");
  assert.equal(torch.torchBaseUrl({ USCIS_TORCH_BASE_URL: "https://example.test/" }), "https://example.test");
  assert.equal(torch.TORCH_SANDBOX_SAMPLE_RECEIPT, "EAC9999103402");
});

test("uscis torch: token request uses client credentials against the sandbox endpoint", async () => {
  const calls = [];
  const fetchStub = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(200, TOKEN_PAYLOAD);
  };
  const token = await torch.requestTorchAccessToken(ENV, fetchStub);
  assert.equal(token.accessToken, "sandbox-access-token");
  assert.equal(token.expiresIn, 1799);
  assert.deepEqual(token.apiProducts, ["Case Status API - Sandbox", "first-case-sbox"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api-int.uscis.gov/oauth/accesstoken");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["content-type"], "application/x-www-form-urlencoded");
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get("grant_type"), "client_credentials");
  assert.equal(body.get("client_id"), "client-id-for-test");
  assert.equal(body.get("client_secret"), "client-secret-for-test");
});

test("uscis torch: token failure surfaces the problem message", async () => {
  const fetchStub = async () => jsonResponse(401, PROBLEM_PAYLOAD);
  await assert.rejects(torch.requestTorchAccessToken(ENV, fetchStub), (error) => {
    assert.equal(error.name, "TorchApiError");
    assert.equal(error.httpStatus, 401);
    assert.equal(error.message, "No case found for the given receipt number.");
    assert.equal(error.problem.code, "CASE_NOT_FOUND");
    return true;
  });
});

test("uscis torch: case status query parses the documented sandbox payload", async () => {
  const calls = [];
  const fetchStub = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/oauth/accesstoken")) return jsonResponse(200, TOKEN_PAYLOAD);
    return jsonResponse(200, CASE_PAYLOAD);
  };
  const status = await torch.fetchTorchCaseStatus(ENV, "EAC9999103402", fetchStub);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "https://api-int.uscis.gov/case-status/EAC9999103402");
  assert.equal(calls[1].init.headers.authorization, "Bearer sandbox-access-token");
  assert.equal(status.receiptNumber, "EAC9999103402");
  assert.equal(status.formType, "I-130");
  assert.equal(status.statusTextEn, "Case Approval Was Affirmed");
  assert.equal(status.statusTextEs, "Aprobación De Caso Reafirmada");
  assert.equal(status.submittedDate, "09-05-2023 14:28:46");
  assert.equal(status.history, null);
});

test("uscis torch: a sandbox not-found keeps the RFC-9457 message intact", async () => {
  const fetchStub = async (url) => {
    if (url.endsWith("/oauth/accesstoken")) return jsonResponse(200, TOKEN_PAYLOAD);
    return jsonResponse(404, PROBLEM_PAYLOAD);
  };
  await assert.rejects(torch.fetchTorchCaseStatus(ENV, "SRC0000000000", fetchStub), (error) => {
    assert.equal(error.name, "TorchApiError");
    assert.equal(error.httpStatus, 404);
    assert.equal(error.message, "No case found for the given receipt number.");
    assert.equal(error.problem.status, 404);
    assert.equal(error.problem.traceId, "trace-for-test");
    return true;
  });
});

test("uscis torch: problem parser tolerates non-problem payloads", () => {
  assert.equal(torch.parseProblemDetails(null), null);
  assert.equal(torch.parseProblemDetails({}), null);
  assert.equal(torch.parseProblemDetails({ errors: [] }), null);
  assert.equal(torch.parseProblemDetails("nope"), null);
  const parsed = torch.parseProblemDetails(PROBLEM_PAYLOAD);
  assert.equal(parsed.code, "CASE_NOT_FOUND");
  assert.equal(parsed.category, "case-status");
});

test("uscis torch: sync decision appends only on a real change", () => {
  assert.equal(torch.decideStatusSync("Case Was Received", "Case Was Approved"), "append");
  assert.equal(torch.decideStatusSync("Case Was Approved", "Case Was Approved"), "skip");
  assert.equal(torch.decideStatusSync("Case Was Approved", "  Case Was Approved  "), "skip");
  assert.equal(torch.decideStatusSync(null, ""), "skip");
  assert.equal(torch.decideStatusSync("", "Case Was Received"), "append");
});

test("uscis torch: sync glue writes through updateCaseStatus with the uscis_api source", async () => {
  const syncSource = await readFile(new URL("../lib/uscis-sync.ts", import.meta.url), "utf8");
  assert.match(syncSource, /updateCaseStatus\(/);
  assert.match(syncSource, /"uscis_api"/);
  const workerSource = await readFile(new URL("../worker/index.ts", import.meta.url), "utf8");
  assert.match(workerSource, /UscisTorchEnv/);
  const wrangler = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.doesNotMatch(wrangler, /USCIS_TORCH_CLIENT_SECRET/);
  assert.doesNotMatch(wrangler, /"USCIS_SYNC_ENABLED"\s*:\s*"true"/);
});
