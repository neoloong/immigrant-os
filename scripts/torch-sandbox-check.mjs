#!/usr/bin/env node
/**
 * Live smoke check for the USCIS Torch Case Status API sandbox.
 *
 * Usage:
 *   USCIS_TORCH_CLIENT_ID=... USCIS_TORCH_CLIENT_SECRET=... \
 *     node scripts/torch-sandbox-check.mjs [receiptNumber]
 *
 * Defaults to the portal documentation's sample sandbox receipt
 * (EAC9999103402). Prints the token result (never the token itself or the
 * client secret) and the full case status response body so the sandbox
 * payload can be recorded verbatim.
 */
const baseUrl = (process.env.USCIS_TORCH_BASE_URL || "https://api-int.uscis.gov").replace(/\/+$/, "");
const clientId = process.env.USCIS_TORCH_CLIENT_ID;
const clientSecret = process.env.USCIS_TORCH_CLIENT_SECRET;
const receipt = process.argv[2] || "EAC9999103402";

if (!clientId || !clientSecret) {
  console.error("Set USCIS_TORCH_CLIENT_ID and USCIS_TORCH_CLIENT_SECRET in the environment first.");
  process.exit(2);
}

const tokenResponse = await fetch(`${baseUrl}/oauth/accesstoken`, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
  }).toString(),
});
const tokenPayload = await tokenResponse.json().catch(() => null);
if (!tokenResponse.ok || !tokenPayload?.access_token) {
  console.error(`token request failed: HTTP ${tokenResponse.status}`);
  console.error(JSON.stringify(tokenPayload, null, 2));
  process.exit(1);
}
console.log(
  `token: ok (expires_in=${tokenPayload.expires_in}, products=${JSON.stringify(tokenPayload.api_product_list_json ?? [])})`,
);

const statusResponse = await fetch(`${baseUrl}/case-status/${encodeURIComponent(receipt)}`, {
  headers: { authorization: `Bearer ${tokenPayload.access_token}` },
});
const statusPayload = await statusResponse.json().catch(() => null);
console.log(`case-status ${receipt}: HTTP ${statusResponse.status}`);
console.log(JSON.stringify(statusPayload, null, 2));
if (!statusResponse.ok) process.exit(1);
