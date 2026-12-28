import { PUBLIC_PAGE_HEADERS, publicPage } from "./public-pages";

// The app has a single SPA page at /. These prefixes are owned by auth,
// data routes, vinext or the hosting layer; keep their routing/auth intact.
const CANONICAL_HOST = "immigrantos.com";
// Staged HSTS for the canonical host only. This exact host already forces
// https in code (the http -> https redirect below), TLS is Cloudflare-managed,
// and the policy covers this host only, so a TLS lapse can be recovered when
// the max-age expires instead of for a year. Six months is a deliberate
// staging step: raise it to one year only after a DNS/TLS audit proves every
// subdomain serves https, and keep includeSubDomains and preload off until
// that audit exists. Other https hosts keep the existing short policy because
// their TLS state cannot be proven from this repository.
const CANONICAL_HSTS = "max-age=15768000";
const DEFAULT_HSTS = "max-age=86400";
const EXACT_ROUTES = new Set(["/", "/agents", "/llms.txt", "/privacy", "/support", "/delete-account", "/waitlist", "/mcp", "/api", "/auth", "/manifest.webmanifest", "/icon", "/window.svg", "/globe.svg", "/file.svg", "/og-image.png", "/signin-with-chatgpt", "/signout-with-chatgpt"]);
const ROUTE_PREFIXES = ["/api/", "/auth/", "/_vinext/", "/_next/", "/assets/", "/cdn-cgi/"];
const endpointError = "Incorrect MCP endpoint. Use https://immigrantos.com/mcp exactly (no trailing slash, not /sse).";

export function httpBoundary(request: Request): Response | null {
  const url = new URL(request.url);
  // This boundary belongs only to the canonical public host. Other hosts keep
  // their existing routing, assets and auth, including hosting-layer endpoints.
  // Use the request URL, never forwarded host/protocol headers.
  if (url.hostname !== CANONICAL_HOST) return null;
  if (url.protocol === "http:") {
    url.protocol = "https:";
    const status = request.method === "GET" || request.method === "HEAD" ? 301 : 308;
    return new Response(null, { status, headers: { location: url.href, "cache-control": "no-store" } });
  }
  if (url.pathname.startsWith("/mcp/") || url.pathname === "/sse" || url.pathname.startsWith("/sse/")) {
    return new Response(request.method === "HEAD" ? null : JSON.stringify({ error: endpointError }), {
      status: 404, headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  if (["/robots.txt", "/favicon.ico", "/favicon.svg"].includes(url.pathname)) {
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
    const robots = url.pathname === "/robots.txt";
    const body = robots ? "User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /auth/\nDisallow: /mcp\n" : FAVICON_SVG;
    return new Response(request.method === "HEAD" ? null : body, { headers: { "content-type": robots ? "text/plain; charset=utf-8" : "image/svg+xml", "x-content-type-options": "nosniff" } });
  }
  if (!EXACT_ROUTES.has(url.pathname) && !ROUTE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    const accept = (request.headers.get("accept") ?? "").toLowerCase();
    const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
    const wantsJson =
      (request.method !== "GET" && request.method !== "HEAD") ||
      contentType.includes("application/json") ||
      (accept.includes("application/json") && !accept.includes("text/html"));
    const html = !wantsJson;
    return new Response(request.method === "HEAD" ? null : html
      ? publicPage("Page not found · Immigrant OS", '<main class="wrap prose"><h1>Page not found</h1><p>This address does not lead to a page in Immigrant OS.</p><a class="secondary standalone-link" href="/">Return home</a></main>')
      : JSON.stringify({ error: "Not found." }), {
      status: 404, headers: html ? PUBLIC_PAGE_HEADERS : { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  return null;
}

export function withTransportHeaders(request: Request, response: Response): Response {
  const url = new URL(request.url);
  if (url.protocol !== "https:") return response;
  // Clone to support immutable redirect/asset response headers. The strong
  // policy is limited to the canonical host over https; no includeSubDomains
  // and no preload are promised for any host.
  const headers = new Headers(response.headers);
  headers.set("strict-transport-security", url.hostname === CANONICAL_HOST ? CANONICAL_HSTS : DEFAULT_HSTS);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// Keep the Worker fallback byte-for-byte identical to public/favicon.svg.
const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#174f3e"/><text x="16" y="24" text-anchor="middle" font-family="serif" font-size="26" fill="white">i</text></svg>`;
