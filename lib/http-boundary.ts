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
const EXACT_ROUTES = new Set(["/", "/agents", "/llms.txt", "/privacy", "/support", "/delete-account", "/waitlist", "/mcp", "/api", "/auth", "/manifest.webmanifest", "/icon", "/window.svg", "/globe.svg", "/file.svg", "/signin-with-chatgpt", "/signout-with-chatgpt"]);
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
const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
<defs>
<linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1">
  <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.20"/>
  <stop offset="0.45" stop-color="#FFFFFF" stop-opacity="0"/>
</linearGradient>
</defs>
<rect x="0" y="0" width="1024" height="1024" rx="225" fill="#18275C"/><rect x="0" y="0" width="1024" height="1024" rx="225" fill="url(#sheen)" opacity="0.25"/><circle cx="512" cy="492" r="322" fill="none" stroke="#D9B45C" stroke-width="7"/><circle cx="512" cy="492" r="268" fill="none" stroke="#D9B45C" stroke-width="4"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(602.5,770.7) rotate(10.0) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(421.5,770.7) rotate(170.0) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(644.7,753.2) rotate(1.1) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(379.3,753.2) rotate(178.9) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(683.6,729.5) rotate(-7.8) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(340.4,729.5) rotate(187.8) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(718.3,700.0) rotate(-16.8) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(305.7,700.0) rotate(196.8) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(748.1,665.5) rotate(-25.7) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(275.9,665.5) rotate(205.7) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(772.2,626.8) rotate(-34.6) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(251.8,626.8) rotate(214.6) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(789.9,584.8) rotate(-43.5) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(234.1,584.8) rotate(223.5) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(800.9,540.6) rotate(-52.5) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(223.1,540.6) rotate(232.5) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(805.0,495.1) rotate(-61.4) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(219.0,495.1) rotate(241.4) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(801.9,449.7) rotate(-70.3) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(222.1,449.7) rotate(250.3) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(791.8,405.2) rotate(-79.2) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(232.2,405.2) rotate(259.2) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(775.0,362.9) rotate(-88.2) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(249.0,362.9) rotate(268.2) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(751.8,323.6) rotate(-97.1) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(272.2,323.6) rotate(277.1) scale(-0.85,0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(722.8,288.5) rotate(-106.0) scale(0.85)"/><path d="M0,0 C14,-11 34,-11 58,0 C34,11 14,11 0,0 Z" fill="#D9B45C" transform="translate(301.2,288.5) rotate(286.0) scale(-0.85,0.85)"/><polygon points="735.2,514.4 738.1,523.3 747.6,523.3 739.9,528.9 742.9,537.9 735.2,532.3 727.6,537.9 730.5,528.9 722.9,523.3 732.3,523.3" fill="#D9B45C"/><polygon points="713.4,581.6 716.3,590.6 725.7,590.6 718.1,596.1 721.0,605.1 713.4,599.6 705.7,605.1 708.6,596.1 701.0,590.6 710.4,590.6" fill="#D9B45C"/><polygon points="671.8,638.8 674.7,647.8 684.2,647.8 676.5,653.3 679.4,662.3 671.8,656.8 664.2,662.3 667.1,653.3 659.4,647.8 668.9,647.8" fill="#D9B45C"/><polygon points="614.6,680.4 617.5,689.3 627.0,689.4 619.3,694.9 622.2,703.9 614.6,698.3 607.0,703.9 609.9,694.9 602.2,689.4 611.7,689.3" fill="#D9B45C"/><polygon points="547.4,702.2 550.3,711.2 559.7,711.2 552.1,716.8 555.0,725.7 547.4,720.2 539.7,725.7 542.6,716.8 535.0,711.2 544.4,711.2" fill="#D9B45C"/><polygon points="476.6,702.2 479.6,711.2 489.0,711.2 481.4,716.8 484.3,725.7 476.6,720.2 469.0,725.7 471.9,716.8 464.3,711.2 473.7,711.2" fill="#D9B45C"/><polygon points="409.4,680.4 412.3,689.3 421.8,689.4 414.1,694.9 417.0,703.9 409.4,698.3 401.8,703.9 404.7,694.9 397.0,689.4 406.5,689.3" fill="#D9B45C"/><polygon points="352.2,638.8 355.1,647.8 364.6,647.8 356.9,653.3 359.8,662.3 352.2,656.8 344.6,662.3 347.5,653.3 339.8,647.8 349.3,647.8" fill="#D9B45C"/><polygon points="310.6,581.6 313.6,590.6 323.0,590.6 315.4,596.1 318.3,605.1 310.6,599.6 303.0,605.1 305.9,596.1 298.3,590.6 307.7,590.6" fill="#D9B45C"/><polygon points="288.8,514.4 291.7,523.3 301.1,523.3 293.5,528.9 296.4,537.9 288.8,532.3 281.1,537.9 284.1,528.9 276.4,523.3 285.9,523.3" fill="#D9B45C"/><polygon points="288.8,443.6 291.7,452.6 301.1,452.6 293.5,458.2 296.4,467.2 288.8,461.6 281.1,467.2 284.1,458.2 276.4,452.6 285.9,452.6" fill="#D9B45C"/><polygon points="310.6,376.4 313.6,385.4 323.0,385.4 315.4,390.9 318.3,399.9 310.6,394.4 303.0,399.9 305.9,390.9 298.3,385.4 307.7,385.4" fill="#D9B45C"/><polygon points="352.2,319.2 355.1,328.2 364.6,328.2 356.9,333.7 359.8,342.7 352.2,337.2 344.6,342.7 347.5,333.7 339.8,328.2 349.3,328.2" fill="#D9B45C"/><polygon points="409.4,277.6 412.3,286.6 421.8,286.6 414.1,292.2 417.0,301.1 409.4,295.6 401.8,301.1 404.7,292.2 397.0,286.6 406.5,286.6" fill="#D9B45C"/><polygon points="614.6,277.6 617.5,286.6 627.0,286.6 619.3,292.2 622.2,301.1 614.6,295.6 607.0,301.1 609.9,292.2 602.2,286.6 611.7,286.6" fill="#D9B45C"/><polygon points="671.8,319.2 674.7,328.2 684.2,328.2 676.5,333.7 679.4,342.7 671.8,337.2 664.2,342.7 667.1,333.7 659.4,328.2 668.9,328.2" fill="#D9B45C"/><polygon points="713.4,376.4 716.3,385.4 725.7,385.4 718.1,390.9 721.0,399.9 713.4,394.4 705.7,399.9 708.6,390.9 701.0,385.4 710.4,385.4" fill="#D9B45C"/><polygon points="735.2,443.6 738.1,452.6 747.6,452.6 739.9,458.2 742.9,467.2 735.2,461.6 727.6,467.2 730.5,458.2 722.9,452.6 732.3,452.6" fill="#D9B45C"/><polygon points="512.0,252.0 519.6,275.5 544.3,275.5 524.4,290.0 532.0,313.5 512.0,299.0 492.0,313.5 499.6,290.0 479.7,275.5 504.4,275.5" fill="none" stroke="#D9B45C" stroke-width="5" stroke-linejoin="round"/>
<g fill="none" stroke="#D9B45C" stroke-width="7" stroke-linejoin="round" stroke-linecap="round">
  <path d="M512,428 C462,404 402,400 356,414 L356,612 C402,598 462,602 512,626
           C562,602 622,598 668,612 L668,414 C622,400 562,404 512,428 Z"/>
  <path d="M512,428 L512,626"/>
</g>
<g fill="#121E49" stroke="#D9B45C" stroke-width="6" stroke-linejoin="round">
  <path d="M322,796 L402,782 L402,862 L322,848 L348,822 Z"/>
  <path d="M702,796 L622,782 L622,862 L702,848 L676,822 Z"/>
  <path d="M382,772 L642,772 L642,856 L382,856 Z" fill="#18275C"/>
</g>
</svg>`;
