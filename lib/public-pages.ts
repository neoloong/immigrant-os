import { ACCOUNT_DELETION_BOUNDARIES, ACCOUNT_DELETION_SCOPE, DELETION_CONFIRMATION_NOTE } from "./account-data";
import { loginHref, parseLoginNext, type LoginNext } from "./login-next";
import { STAGE_LABELS } from "./status-labels";
import { buildConnectPrompt } from "./connect-prompt";
// Standalone public pages (landing at `/` for visitors without a valid
// session, and `/privacy`). They contain no user data and load only the
// same-origin brand image (`/favicon.svg`), with no app bundles, third-party
// assets or executable scripts (`default-src 'none'; img-src 'self'`; the
// landing page's JSON-LD is an inert data block), so they can be
// exposed through an Access bypass without exposing anything else.

// The owner confirms or replaces this address before launch.
export const ACCESS_REQUEST_EMAIL = "neoloong@gmail.com";
const DELETION_REQUEST_HREF = `mailto:${ACCESS_REQUEST_EMAIL}?subject=${encodeURIComponent("Immigrant OS data deletion request")}`;
const PRIVACY_HELP_HREF = `mailto:${ACCESS_REQUEST_EMAIL}?subject=${encodeURIComponent("Immigrant OS privacy or data correction request")}`;
// Access requests are collected by the waitlist form in the landing page's
// #access section (POST /waitlist), not by email.
export const WAITLIST_HREF = "/#access";
// Successful form submissions redirect (303, POST/Redirect/GET) to this
// generic landing URL. The marker carries no waitlist state: new, duplicate,
// already-approved and honeypot submissions all land on the same URL and
// see the same banner (with its Sign in link). The fragment scrolls the banner into view.
export const WAITLIST_THANKS_PARAM = "wl";
export const WAITLIST_THANKS_HREF = `/?${WAITLIST_THANKS_PARAM}=1#access`;
export const UNIFORM_WAITLIST_MESSAGE =
  "Thanks. Continue to sign in with the email address you submitted.";
// Existing login flow: /auth/login -> /auth/access (Access-protected) -> session -> /.
const SIGN_IN_HREF = "/auth/login";

export const PUBLIC_PAGE_HEADERS: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  // `/` varies by sign-in state; never let a shared cache store either variant.
  "cache-control": "private, no-store",
  "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
};

export const LOGIN_PAGE_HEADERS: Record<string, string> = {
  ...PUBLIC_PAGE_HEADERS,
  "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

export const LANDING_PAGE_HEADERS: Record<string, string> = {
  ...PUBLIC_PAGE_HEADERS,
  // The landing page carries the waitlist form, so its own forms may post
  // back to this origin (the same relaxation the login pages use).
  "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

export function publicPageResponse(request: Request, html: string): Response {
  if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  return new Response(request.method === "HEAD" ? null : html, { headers: PUBLIC_PAGE_HEADERS });
}

export function loginPageResponse(request: Request, html: string, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(request.method === "HEAD" ? null : html, {
    status,
    headers: { ...LOGIN_PAGE_HEADERS, ...extraHeaders },
  });
}

export function landingPageResponse(request: Request, html: string, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(request.method === "HEAD" ? null : html, {
    status,
    headers: { ...LANDING_PAGE_HEADERS, ...extraHeaders },
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const STYLE = `
:root{color-scheme:light;--sat:env(safe-area-inset-top,0px);--sab:env(safe-area-inset-bottom,0px);--sal:env(safe-area-inset-left,0px);--sar:env(safe-area-inset-right,0px);--tabbar-h:56px;--topbar-h:52px;--gutter:16px;--hit:44px;--btn-h:44px;--fs-xs:14px;--fs-sm:14px;--fs-base:16px;--fs-md:17px;--fs-lg:20px;--fs-xl:26px;--faint:#59635e;--ink:#17231f;--muted:#5d6b65;--line:#e2e7e2;--control-border:#76867e;--paper:#f8f9f6;--green:#174f3e;--green-2:#2f725c;--green-soft:#e8f1ec;--cream:#f5f0e6;--orange:#b8552d}
*{box-sizing:border-box}html{background:var(--paper)}body{margin:0;background:var(--paper);color:var(--ink);font:17px/1.6 Inter,system-ui,-apple-system,"Segoe UI",Arial,sans-serif}
:focus-visible{outline:3px solid var(--green-2);outline-offset:2px}
a{color:var(--green)}a:focus-visible{outline:3px solid var(--green-2);outline-offset:3px;border-radius:6px}
input::placeholder,textarea::placeholder{color:var(--muted);opacity:1}
.skip-link{position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden}
.skip-link:focus{left:12px;top:12px;width:auto;height:auto;overflow:visible;z-index:100;background:var(--green);color:#fff;padding:10px 16px;border-radius:10px;text-decoration:none;font-weight:650;min-height:44px;display:inline-flex;align-items:center}
.wrap{max-width:1040px;margin:0 auto;padding:0 max(20px,var(--sar)) 0 max(20px,var(--sal))}
header{border-bottom:1px solid var(--line);background:#fff;padding-top:var(--sat)}
header .wrap{display:flex;align-items:center;justify-content:space-between;min-height:60px}
.brand{display:flex;align-items:center;gap:10px;font-size:18px;font-weight:650;letter-spacing:-.4px;text-decoration:none;color:var(--ink)}
.brand-mark{width:31px;height:31px;border-radius:9px;overflow:hidden}
.brand-mark img{width:100%;height:100%;display:block}
.signin{font-size:15px;font-weight:600;text-decoration:none;padding:8px 16px;border:1px solid var(--control-border);border-radius:10px;background:#fff}
.hero{padding:72px 0 48px}.eyebrow{font-size:14px;letter-spacing:.02em;color:var(--green-2);font-weight:750;margin:0 0 14px}
h1{font-size:clamp(2.1rem,5vw,3.3rem);line-height:1.1;letter-spacing:-1.2px;margin:0 0 20px;max-width:780px}
.lead{font-size:1.18rem;color:var(--muted);max-width:680px;margin:0 0 30px}
.actions{display:flex;flex-wrap:wrap;gap:12px;align-items:center}
.primary{display:inline-block;background:var(--green);color:#fff;text-decoration:none;font-weight:650;padding:13px 22px;border-radius:11px}
.secondary{display:inline-block;color:var(--green);text-decoration:none;font-weight:650;padding:13px 18px;border-radius:11px;border:1px solid var(--control-border);background:#fff}
section{padding:36px 0}h2{font-size:1.6rem;letter-spacing:-.5px;margin:0 0 18px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;padding:0;margin:0;list-style:none}
.card{background:#fff;border:1px solid var(--line);border-radius:14px;padding:22px;box-shadow:0 18px 55px rgba(26,43,35,.05)}
.card h3{margin:0 0 8px;font-size:1.05rem}.card p{margin:0;color:var(--muted);font-size:.97rem}
.tag{display:inline-block;font-size:14px;font-weight:700;letter-spacing:0;color:var(--green-2);background:var(--green-soft);border-radius:999px;padding:2px 9px;margin-left:6px;vertical-align:1px}
.boundaries{background:var(--cream);border:1px solid #e6dcc8;border-radius:16px;padding:26px 28px}
.boundaries ul{margin:0;padding-left:20px}.boundaries li{margin:.45em 0}
.prose{max-width:720px;padding:56px max(20px,var(--sar)) 56px max(20px,var(--sal))}.prose h1{font-size:2.4rem}.prose h2{font-size:1.25rem;margin-top:2rem}.prose li{margin:.4em 0}
.login-shell{max-width:540px;margin:0 auto;padding:20px 0 24px}.login-shell h1{font-size:26px;margin:0 0 12px}.login-shell .lead{font-size:1.02rem;margin:0 0 22px}
.login-card{background:#fff;border:1px solid var(--line);border-radius:16px;padding:20px;box-shadow:0 18px 55px rgba(26,43,35,.06);margin-bottom:24px}
.field{margin-bottom:16px}.field label{display:block;font-size:.92rem;font-weight:650;margin-bottom:6px;color:var(--ink)}
.field input{width:100%;font:inherit;font-size:16px;padding:12px 14px;border:1px solid var(--control-border);border-radius:10px;background:#fff;color:var(--ink)}
.field input:focus{outline:3px solid var(--green-2);outline-offset:1px;border-color:var(--green)}
.field input.code-input{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;height:56px;font-size:22px;letter-spacing:.3em;text-align:center}
.btn-submit{width:100%;border:0;cursor:pointer;font:inherit;font-weight:650;background:var(--green);color:#fff;padding:13px 20px;border-radius:11px}
.btn-submit:hover{background:var(--green-2)}.btn-submit:focus-visible{outline:3px solid var(--green-2);outline-offset:3px}
.auth-divider{display:flex;align-items:center;gap:12px;margin:18px 0;color:var(--muted);font-size:14px}
.auth-divider::before,.auth-divider::after{content:"";flex:1;height:1px;background:var(--line)}
.btn-google{display:flex;align-items:center;justify-content:center;width:100%;text-decoration:none;font:inherit;font-weight:650;color:var(--ink);background:#fff;border:1px solid var(--control-border);padding:12px 20px;border-radius:11px}
.btn-google:hover{background:var(--paper);border-color:var(--green-2)}.btn-google:focus-visible{outline:3px solid var(--green-2);outline-offset:3px}
.notice{background:var(--green-soft);border:1px solid #c3dbce;color:var(--ink);border-radius:12px;padding:13px 15px;font-size:.95rem;margin-bottom:18px}
.notice-signin{display:inline-block;margin-top:10px;text-decoration:none;font-weight:650;background:var(--green);color:#fff;padding:9px 18px;border-radius:10px}
.notice-signin:hover{background:var(--green-2)}.notice-signin:focus-visible{outline:3px solid var(--green-2);outline-offset:3px}
.alert-error{background:#fdf1ed;border:1px solid #eabfb0;color:#7a2e14;border-radius:12px;padding:13px 15px;font-size:.95rem;margin-bottom:18px}
.login-links{display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px;margin-top:16px;font-size:.92rem;color:var(--muted)}
.login-verify{padding-top:12px}.login-verify h1{margin-bottom:8px}.login-verify .lead{margin-bottom:12px;font-size:15px}.login-verify .login-card{padding:16px}.login-verify .field{margin-bottom:12px}.login-verify .login-links{margin-top:4px;gap:4px 8px}.login-verify .login-links a{padding:0}.login-verify .code-hint{margin-top:8px}
.code-hint{color:var(--muted);font-size:.92rem;margin:14px 0 0}
.connect-login{margin-top:28px;padding-top:22px;border-top:1px solid var(--line)}
.connect-login h2{font-size:1.15rem;letter-spacing:-.3px;margin:0 0 10px}
.connect-login p{font-size:.95rem;color:var(--muted);margin:0 0 12px}
.connect-template{box-sizing:border-box;width:100%;height:240px;padding:14px;border:1px solid var(--control-border);border-radius:12px;background:#fff;color:var(--ink);font:16px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.connect-login-cta{margin:16px 0 12px}
.connect-login-cta a.primary{display:inline-flex;align-items:center;justify-content:center;min-height:44px}
.waitlist-card{background:#fff;border:1px solid var(--line);border-radius:16px;padding:28px;box-shadow:0 18px 55px rgba(26,43,35,.06);max-width:640px;margin:0 0 18px}
.waitlist-zh{color:var(--muted);font-size:.98rem;margin:-4px 0 18px}
.field .optional{color:var(--muted);font-weight:400}
.hp{position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden}
footer{border-top:1px solid var(--line);margin-top:40px;padding:26px 0 calc(24px + var(--sab));color:var(--muted);font-size:14px}
footer .wrap{display:flex;flex-wrap:wrap;gap:18px;justify-content:space-between}footer nav{display:flex;gap:18px}
.agent-guide pre,.agent-guide textarea{box-sizing:border-box;width:100%;padding:16px;background:#fff;border:1px solid var(--line);border-radius:12px;white-space:pre-wrap;overflow-wrap:anywhere;font:16px/1.5 ui-monospace,monospace}.agent-guide textarea{height:360px;border-color:var(--control-border)}.agent-guide code{overflow-wrap:anywhere}.agent-guide summary{min-height:44px;cursor:pointer;align-content:center}.agent-guide details{margin-top:2rem;background:#fff;border:1px solid var(--control-border);border-radius:12px;padding:12px 16px}.back,.agent-links a,.standalone-link,.notice-signin{display:inline-flex;min-height:44px;min-width:44px;align-items:center}.back{padding:0 16px;border:1px solid var(--control-border);border-radius:10px;text-decoration:none}
input,select,textarea{font-size:16px}button,a.signin,.brand,.actions>a,.login-links a,.access-links a,footer a{min-height:44px;display:inline-flex;align-items:center;justify-content:center}button{min-width:44px}.btn-submit{min-height:48px}.login-links form{margin:0}.login-links button{font:inherit;color:var(--green);background:none;border:0;padding:0;cursor:pointer;text-decoration:underline;text-underline-offset:2px}.login-card>p{font-size:14px}.login-shell .lead{overflow-wrap:anywhere}.wrap{overflow-wrap:anywhere}footer nav{flex-wrap:wrap}.brand{flex-shrink:0}.signin{white-space:nowrap}.field input{scroll-margin-block:24px}
@media(max-width:600px){body{font-size:16px}.hero{padding:44px 0 28px}.boundaries{padding:20px}footer nav a{display:inline-flex;align-items:center;min-height:44px;padding:10px 8px}.login-links a{display:inline-flex;align-items:center;min-height:44px;padding:10px 6px}.access-links a{display:inline-flex;align-items:center;min-height:44px;padding:10px 6px}}
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;animation-duration:.01ms!important;transition:none!important}}
`;

const DEFAULT_DESCRIPTION = "A personal tracker for your and your family's US immigration dates, receipts and documents.";
const LANDING_TITLE = "Immigrant OS · Personal tracker for immigration dates and documents";
const OG_IMAGE_URL = "https://immigrantos.com/og-image.png";

// Machine-readable facts about the live web app only. Keep ratings, user
// counts, downloads and price tiers out: none of them exist to be stated.
const LANDING_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: "Immigrant OS",
  url: "https://immigrantos.com",
  description: DEFAULT_DESCRIPTION,
  applicationCategory: "UtilitiesApplication",
  operatingSystem: "Web",
  image: OG_IMAGE_URL,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
};

// Head metadata for the landing page only; other public pages do not get it.
const LANDING_HEAD = `<meta property="og:title" content="${LANDING_TITLE}"><meta property="og:description" content="${DEFAULT_DESCRIPTION}"><meta property="og:image" content="${OG_IMAGE_URL}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${OG_IMAGE_URL}"><script type="application/ld+json">${JSON.stringify(LANDING_JSON_LD).replace(/</g, "\\u003c")}</script>`;

export function publicPage(title: string, body: string, description = DEFAULT_DESCRIPTION, language: "en" | "zh-CN" = "en", signInHref = SIGN_IN_HREF, head = ""): string {
  const zh = language === "zh-CN";
  const mainBody = body.includes('id="main-content"') ? body : body.replace(/<main\b([^>]*)>/i, '<main$1 id="main-content" tabindex="-1">');
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="referrer" content="same-origin"><meta name="theme-color" content="#ffffff"><title>${title}</title><meta name="description" content="${description}">${head}<style>${STYLE}</style></head><body>
<a class="skip-link" href="#main-content">${zh ? "跳到主要内容" : "Skip to main content"}</a>
<header><div class="wrap"><a class="brand" href="/"><span class="brand-mark" aria-hidden="true"><img src="/favicon.svg" alt=""></span>Immigrant OS</a><a class="signin" href="${signInHref}">${zh ? "登录" : "Sign in"}</a></div></header>
${mainBody}
<footer><div class="wrap"><span>Immigrant OS · ${zh ? "公开测试中 · 不是律师事务所 · 不提供法律建议" : "Open beta · Not a law firm · No legal advice"}</span><nav aria-label="${zh ? "页脚导航" : "Footer"}"><a href="/privacy">${zh ? "隐私" : "Privacy"}</a><a href="/support${zh ? "?lang=zh" : ""}">${zh ? "帮助" : "Support"}</a><a href="/agents">${zh ? "连接 AI 助手" : "Connect an AI agent"}</a><a href="${WAITLIST_HREF}">${zh ? "加入公开测试" : "Join open beta"}</a></nav></div></footer>
</body></html>`;
}

export type LandingPageOptions = {
  waitlistNotice?: string;
  waitlistError?: string;
  // Values to refill after a rejected submission (escaped when rendered).
  waitlistValues?: { email?: string; name?: string; note?: string };
};

// The anonymous landing page for a GET/HEAD `/` request. The PRG marker
// only switches on the uniform thank-you banner; any other value is ignored.
export function landingPageForRequest(request: Request): string {
  const thanks = new URL(request.url).searchParams.get(WAITLIST_THANKS_PARAM) === "1";
  return landingPage(thanks ? { waitlistNotice: UNIFORM_WAITLIST_MESSAGE } : {});
}

function valueAttr(value: string | undefined): string {
  return value ? ` value="${escapeHtml(value)}"` : "";
}

export function landingPage(options: LandingPageOptions = {}): string {
  const values = options.waitlistValues ?? {};
  // The banner carries no waitlist state; the Sign in link sits right next
  // to the message so a new visitor can continue straight to the code login.
  // After a successful submission (/?wl=1#access), replace the blank form with
  // a clear bilingual confirmation and next-step sign-in link so visitors are
  // not prompted to repeat-submit.
  const waitlistNoticeHtml = options.waitlistNotice
    ? `\n<div class="waitlist-card">\n<div class="notice" role="status">${escapeHtml(options.waitlistNotice)}<br><span lang="zh">已提交。公开测试新注册提交即开通，下一步请前往登录页，用同一邮箱获取 6 位一次性验证码。</span><br><a class="notice-signin" href="${SIGN_IN_HREF}">Sign in</a></div>\n<p>New open-beta sign-ups open right away. Next step: select <strong>Sign in</strong> and enter the same email address to request a one-time 6-digit code.</p>\n</div>`
    : "";
  const waitlistErrorHtml = options.waitlistError ? `\n<div id="waitlist-error" class="alert-error" role="alert">${escapeHtml(options.waitlistError)}</div>` : "";
  const waitlistErrorAttr = options.waitlistError ? ' aria-invalid="true" aria-describedby="waitlist-error"' : "";
  const accessBodyHtml = options.waitlistNotice
    ? `${waitlistNoticeHtml}
<p class="access-links"><a href="${WAITLIST_HREF}">Register a different email</a> · <a href="/privacy">Read the privacy note</a></p>`
    : `<p>Immigrant OS is in open beta while the product is being tested. Enter your email address below and access opens right away for new sign-ups. Then sign in with a one-time code sent to that address. Please don't include case details or personal documents in your note.</p>
<p class="waitlist-zh" lang="zh">公测中：在下面留下邮箱，公开测试的新注册提交即开通，随后可用该邮箱收到的验证码直接登录。无法登录请联系<a href="/support?lang=zh">支持页面</a>。</p>${waitlistErrorHtml}
<form class="waitlist-card" method="post" action="/waitlist#access">
<div class="field"><label for="waitlist-email">Email address</label><input id="waitlist-email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required${waitlistErrorAttr}${valueAttr(values.email)}></div>
<div class="field"><label for="waitlist-name">Name <span class="optional">(optional)</span></label><input id="waitlist-name" name="name" type="text" autocomplete="name" maxlength="120"${valueAttr(values.name)}></div>
<div class="field"><label for="waitlist-note">Note <span class="optional">(optional)</span></label><input id="waitlist-note" name="note" type="text" maxlength="500" placeholder="e.g. ${STAGE_LABELS.F1}, family of four"${valueAttr(values.note)}></div>
<div class="hp" aria-hidden="true"><label>Leave this field empty<input name="website" type="text" tabindex="-1" autocomplete="off"></label></div>
<button class="btn-submit" type="submit">Join open beta</button>
</form>
<p class="access-links">Already have access? <a href="${SIGN_IN_HREF}">Sign in</a> · <a href="/privacy">Read the privacy note</a> · If you cannot sign in, <a href="/support">contact support</a>.</p>`;
  return publicPage(LANDING_TITLE, `<main class="wrap">
<section class="hero">
<p class="eyebrow">Open beta</p>
<h1>Your family's immigration dates, receipts and documents, in one place.</h1>
<p class="lead">Immigrant OS is a personal tracker for people in the US on visas or ${STAGE_LABELS.LPR}s, and their families. Enter the dates from your own documents and get an action plan that links to official government sources where available.</p>
<div class="actions"><a class="primary" href="#access">Join open beta</a><a class="secondary" href="${SIGN_IN_HREF}">Sign in</a></div>
</section>
<section aria-labelledby="what">
<h2 id="what">What it does</h2>
<ul class="grid">
<li class="card"><h3>Key dates in one place</h3><p>Keep the dates you enter, like I-94, visa, passport, work permit and ${STAGE_LABELS.LPR} expirations, together for each person in your family.</p></li>
<li class="card"><h3>An action plan with sources</h3><p>See upcoming review tasks based on the dates you saved. Tasks link to official sources where available, so you can check the guidance yourself.</p></li>
<li class="card"><h3>Documents organized per person</h3><p>Upload copies of PDFs and photos and keep them filed under the right family member. Other users cannot see your account; stored records are hosted on Cloudflare, are not end-to-end encrypted, and may be accessed by the operator or hosting provider as needed to run the service.</p></li>
<li class="card"><h3>Connect your own AI agent<span class="tag">Optional</span></h3><p>If you use an AI assistant that supports MCP connectors, you can give it access to your saved records with a token you control. <a class="standalone-link" href="/agents">How it works</a></p></li>
</ul>
</section>
<section aria-labelledby="who">
<h2 id="who">Who it is for</h2>
<p class="lead" style="margin:0">People living in the US on student, work or visitor visas, or with a ${STAGE_LABELS.LPR}, and the family members whose dates they help keep track of.</p>
</section>
<section aria-labelledby="limits">
<div class="boundaries">
<h2 id="limits">What it is not</h2>
<ul>
<li><strong>Not a law firm.</strong> Immigrant OS is not a law firm and is not affiliated with USCIS or any government agency.</li>
<li><strong>No legal advice.</strong> Nothing in the app is legal advice. For questions about your case, talk to a qualified immigration attorney.</li>
<li><strong>It tracks, it does not judge.</strong> It displays dates you enter and app-generated planning references. It does not determine your legal filing deadline or eligibility. Verify dates and requirements against official sources.</li>
</ul>
</div>
</section>
<section aria-labelledby="access">
<h2 id="access">Join open beta</h2>
${accessBodyHtml}
</section>
</main>`, undefined, undefined, undefined, LANDING_HEAD);
}

export function privacyPage(): string {
  return publicPage("Privacy · Immigrant OS", `<main class="wrap prose">
<h1>Privacy note</h1>
<p>Effective December 27, 2026. Immigrant OS is operated by its independent developer, reachable at <a href="mailto:${ACCESS_REQUEST_EMAIL}">${ACCESS_REQUEST_EMAIL}</a>. Changes will be posted on this page with an updated effective date; material changes will be summarized here.</p>
<p><strong>What changed:</strong> We now try to send one confirmation email after an account is deleted. It goes only to the sign-in address of that account.</p>
<p><strong>December 21, 2026 update:</strong> This note now lists the daily Assistant usage counts we already store when AI answers are enabled, with no change to how we handle your data.</p>
<p><strong>December 17, 2026 update:</strong> We explain the account-change marker saved by the website and app, even when reminders are off or unavailable. Deletion now tries to clear that marker in the browser or app where you delete it. If storage blocks this, clear site or app data. Markers on other devices remain until their site or app data is cleared.</p>
<p>This is a short, factual description of how Immigrant OS handles your information.</p>
<h2>What is stored</h2>
<ul>
<li>The email address you sign in with, account and sign-in session records (which keep you signed in), and temporary verification records for sign-in codes and account deletion used to confirm it is you and prevent abuse.</li>
<li>The profiles you create: a nickname, family relationship, the immigration status and admission class (entry category, such as B-1 or B-2) you select, the dates you enter, and any requested extension end date.</li>
<li>USCIS case receipt numbers you add, with the form type, category, label, filed date, saved status text, where it came from (status source), status history with timestamps, and which tasks you mark as done.</li>
<li>Copies of documents you choose to upload, their filenames, types, sizes, upload dates and any case links.</li>
<li>When AI answers are enabled, the Assistant counts requests as it checks your daily limit. We store the date and count for your account to enforce that limit. This usage record does not include your question or the answer.</li>
<li>If you connect an AI agent: a record of each access token (a private access key) you create. We never store the token itself, only a one-way fingerprint: a code used to recognize the token that cannot be turned back into the token. We also store its name and read/write permissions (whether it allows viewing or changing data), when it was created and last used, when it expires and whether it was turned off (revoked).</li>
</ul>
<h2>Open beta signup</h2>
<p>If you join the open beta from the home page, you get access right away, and we store the email address, name and note you submit so we can open and manage your access. A signup record is not an account and holds none of your immigration data. Deleting your account in Settings also removes the signup record for your sign-in email. If you only signed up and cannot sign in, request deletion at <a href="${DELETION_REQUEST_HREF}">${ACCESS_REQUEST_EMAIL}</a>.</p>
<h2>Where it is stored</h2>
<p>Your records are kept in the app's cloud database and your uploaded files in its cloud file storage, both hosted on Cloudflare’s online servers. Server records are tied to your account so other users cannot see them; app access is limited to your signed-in account or AI agents using your tokens.</p>
<p>The data is not end-to-end encrypted (meaning it is not locked with a key that only you hold). The operator and hosting provider may access it as needed to operate and support the service.</p>
<h2>Browser copies and connected AI</h2>
<p>The statement drafter is now unavailable and no longer creates drafts. Drafts saved before it was disabled may still be stored on your own device in this browser’s local storage (data saved by this website in the browser), including names, addresses and personal narratives. Signing out or deleting your server account does not remove those drafts. Avoid shared devices.</p>
<p>To remove those copies yourself without technical tools, open your browser’s Settings → Privacy or Site Data (privacy/site-data settings), find this website, and choose Clear data or Delete site data (this may also sign you out and reset local preferences). Optional advanced steps: to delete only the old draft entries, you can remove entries whose names (called keys) begin with <code>immigrant-os:i539-statement:</code> in your browser’s developer tools under Local Storage. Repeat for each browser, device and web address you used.</p>
<p>A connected AI can access the family profiles in your account within its token’s read/write permissions (permission to view or change data). Obtain family members’ permission before sharing their records. Returned data is handled by the AI provider under its own terms and privacy policy. Turning off (revoking) a token stops future access using that key; it does not erase copies already received by that provider. Keep tokens private.</p>
<h2>Optional device reminders</h2>
<p>App builds with notification support can schedule local reminders directly on your device from saved passport and visa expiry dates when you turn them on in Settings. Only notification times and generic text are scheduled on that device; no push server is used (nothing is sent through an external notification server). After changing dates, refresh your saved reminder list in Settings so the device updates its scheduled list.</p>
<p>Signing out or deleting your account in that app attempts to clear its reminders on that device.</p>
<p>Web deletion cannot reach reminders on other devices; turn those off separately. Device settings may hide or delay notifications. Existing app versions may not include this feature.</p>
<h2>Account-change marker</h2>
<p>When you load your signed-in workspace, the website or app saves a marker in your browser’s or device’s local storage (data saved by the website or app), if that storage is available. This happens even if reminders are off or unavailable in your browser.</p>
<p>This marker is made from the signed-in email address using a secret key and a one-way calculation. It lets the app detect an account change and clear that device’s reminders without keeping the address in readable form in the marker.</p>
<p>Deleting your account tries to clear this marker in the browser or app where you delete it. If your device blocks local storage changes, the marker may remain until you clear its site or app data. It cannot clear markers in other browsers or on other devices; those remain until their site data or app data is cleared.</p>
<p>Signing out or turning reminders off does not remove this marker. To remove it from a browser, use Clear data or Delete site data as described above. Optional advanced steps: remove the <code>immigrant-os:account-signal:v1</code> entry in your browser’s developer tools under Local Storage. The marker can be saved again when you next load your signed-in workspace.</p>
<h2>Data sales, visit measurement and cookies</h2>
<ul>
<li>Your data is never sold.</li>
<li>We do not add advertising trackers or analytics ourselves. Cloudflare, which hosts the app, adds its Web Analytics code to web pages to help measure visits. Our public pages, including this privacy page and the sign-in page, block that code from running. We have not yet checked whether it runs on pages you use after signing in, so we cannot promise that those visits are not measured.</li>
<li>A sign-in cookie keeps you signed in. A separate cookie remembers your sign-in email for up to ten minutes so you do not need to retype it; code running on the page cannot read that cookie.</li>
</ul>
<p>The app does not change its behavior in response to browser “Do Not Track” settings (Do Not Track signals). We do not intentionally add third-party cross-site advertising tracking. Cloudflare’s measurement on signed-in pages remains unverified, as described above; we cannot promise that third parties collect no visit data.</p>
<h2>A tracking tool, not legal advice</h2>
<p>Immigrant OS helps you keep track of dates and documents you enter. It is not a law firm, does not give legal advice, and does not decide eligibility.</p>
<h2>Deleting your data</h2>
<p>You can edit saved profile and case records and delete uploaded documents and cases in the app. To delete your whole account, open Settings → Delete account, review the scope, request a fresh email deletion code, and enter it with the word DELETE.</p>
<p>This removes every family profile, saved date, case and status event, completed task, uploaded file, AI token, account-specific assistant usage record, sign-in session and verification code, plus the signup record for your sign-in email. Tokens stop working when their records are removed. If deletion fails, it does not report success; some files may already be removed, and you can retry.</p>
<p>${DELETION_CONFIRMATION_NOTE} The email greets you by your profile nickname if you saved one.</p>
<p>${ACCOUNT_DELETION_BOUNDARIES}</p>
<p>For help or correction requests, email <a href="${PRIVACY_HELP_HREF}">${ACCESS_REQUEST_EMAIL}</a> from your sign-in address. See <a href="/delete-account">account deletion steps</a> and <a href="/support">support</a>.</p>
<p><a class="back" href="/">Back to Immigrant OS</a></p>
</main>`, "A personal tracker for your and your family's US immigration dates and documents.");
}

export const GOOGLE_LOGIN_ERROR_CODE = "google";
export const UNIFORM_GOOGLE_LOGIN_ERROR =
  "Unable to sign in with Google. Please try again or sign in with an email code.";
export const UNIFORM_CODE_SENT_MESSAGE =
  "If your email is authorized for Immigrant OS, we sent a 6-digit sign-in code. It expires in 10 minutes.";

// The sign-in page shows the connect prompt as a template with an obvious
// placeholder. The real token is never on this page: after sign-in the app
// fills it in for the account holder.
export const CONNECT_TEMPLATE_TOKEN = "YOUR PERSONAL TOKEN";
const CONNECT_TEMPLATE_EXPIRY_DAYS = 90;
const DEFAULT_SITE_ORIGIN = "https://immigrantos.com";

export function connectPromptTemplate(origin = DEFAULT_SITE_ORIGIN): string {
  const expiresAt = new Date(Date.now() + CONNECT_TEMPLATE_EXPIRY_DAYS * 86400_000).toISOString();
  return buildConnectPrompt(origin, CONNECT_TEMPLATE_TOKEN, "read", expiresAt);
}

// "Connect your own AI" on the sign-in page: the same wording as the Home
// and Settings blocks, the full prompt template to copy by hand, and the
// existing sign-in flow with next=connect so the next screen after sign-in
// lands on the connect block instead of in Settings.
export function connectLoginSection(origin = DEFAULT_SITE_ORIGIN): string {
  const template = connectPromptTemplate(origin);
  return `<section class="connect-login" aria-labelledby="login-connect-title">
<h2 id="login-connect-title">Connect your own AI</h2>
<p>Ask your own AI about the cases, dates and tasks you saved here. If your app can add its own connectors, paste your setup message into your agent. Pasting into a regular chat window will not connect.</p>
<p>The setup message below is a sample. Sign in first: Immigrant OS fills in your personal token for you, so you never have to edit the token yourself. ${CONNECT_TEMPLATE_TOKEN} is a placeholder, not a real token, and the expiry date shown is a sample.</p>
<textarea class="connect-template" readonly aria-label="Sample setup message">${escapeHtml(template)}</textarea>
<p class="connect-login-cta"><a class="primary" href="${loginHref({ next: "connect" })}">Sign in and open Connect</a></p>
<p class="connect-login-note">Signing in takes you straight to the Connect block in your account, where one button copies a setup message that already carries your own token.</p>
</section>`;
}

export type BrandedLoginPageOptions = {
  step?: "email" | "verify";
  email?: string;
  notice?: string;
  error?: string;
  googleLogin?: boolean;
  next?: LoginNext;
  // The site's own origin, used for the connect prompt template's server URL.
  origin?: string;
  // Offer the "Connect your own AI" shortcut. Callers turn it off when the
  // sign-in request already carries a destination (next=...) or a rejected
  // one, so the page never competes with the requested destination and never
  // reflects a rejected next value.
  connectShortcut?: boolean;
};

export function brandedLoginPage(options: BrandedLoginPageOptions = {}): string {
  const step = options.step === "verify" ? "verify" : "email";
  const next = parseLoginNext(options.next);
  const nextInput = next ? `<input type="hidden" name="next" value="${next}">` : "";
  const safeEmail = options.email ? escapeHtml(options.email) : "";
  const noticeHtml = step === "email" && options.notice ? `<div class="notice" role="status">${escapeHtml(options.notice)}</div>` : "";
  const errorHtml = options.error ? `<div id="login-error" class="alert-error" role="alert">${escapeHtml(options.error)}</div>` : "";
  const errorAttr = options.error ? ' aria-invalid="true" aria-describedby="login-error"' : "";
  const googleHref = next ? `/auth/google/start?${new URLSearchParams({ next })}` : "/auth/google/start";
  const googleHtml = options.googleLogin
    ? `\n<div class="auth-divider" role="separator"><span>or</span></div>\n<a class="btn-google" href="${googleHref}">Continue with Google</a>`
    : "";

  const formHtml = step === "verify"
    ? `<form method="post" action="/auth/login/verify">
${nextInput}${safeEmail ? `<input name="email" type="hidden" value="${safeEmail}">` : `<div class="field"><label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required></div>`}
<div class="field"><label for="code">6-digit sign-in code</label><input id="code" name="code" class="code-input" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" placeholder="000000" required${errorAttr}></div>
<button class="btn-submit" type="submit">Sign in</button>
</form>
<div class="login-links">${safeEmail ? `<form method="post" action="/auth/login/code">${nextInput}<input type="hidden" name="email" value="${safeEmail}"><button type="submit">Resend code</button></form>` : `<a href="${loginHref({ next })}">Resend code</a>`}<a href="${loginHref({ next })}">Use a different email</a></div>
<p class="code-hint">Can't find the email? Check your spam or junk folder — sign-in codes are sometimes delivered there. If it has expired, request a new code. <span lang="zh">没收到邮件？请先检查垃圾邮件文件夹，验证码有时会被误投到那里。</span></p>${googleHtml}`
    : `<form method="post" action="/auth/login/code">
${nextInput}<div class="field"><label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="email" value="${safeEmail}" placeholder="you@example.com" required${errorAttr}></div>
<button class="btn-submit" type="submit">Send sign-in code</button>
</form>
<div class="login-links"><a href="${loginHref({ step: "verify", next })}">Already have a code?</a><a href="${WAITLIST_HREF}">Join open beta</a></div>${googleHtml}`;

  return publicPage("Sign in · Immigrant OS", `<main class="wrap"><div class="login-shell${step === "verify" ? " login-verify" : ""}">
<h1>${step === "verify" ? "Enter your code" : "Sign in to Immigrant OS"}</h1>
<p class="lead">${step === "verify"
  ? escapeHtml(options.notice || UNIFORM_CODE_SENT_MESSAGE)
  : "Enter your email address and we will send a one-time 6-digit sign-in code."}</p>
<div class="login-card">
${noticeHtml}${errorHtml}${formHtml}
${step === "email" ? `<p><strong>Open beta.</strong> First time here? <a href="/#access">Start on the home page</a> to join the open beta — access opens right away for new sign-ups — then request a code with the same email address.</p>` : ""}
</div>
${step === "email" ? `<div class="boundaries">
<ul>
<li><strong>Not a law firm.</strong> Immigrant OS is not a law firm and is not affiliated with USCIS or any government agency.</li>
<li><strong>No legal advice.</strong> Nothing in the app is legal advice. For questions about your case, talk to a qualified immigration attorney.</li>
<li><strong>It tracks, it does not judge.</strong> It displays dates you enter and app-generated planning references. It does not determine your legal filing deadline or eligibility. Verify dates and requirements against official sources.</li>
</ul>
</div>` : ""}
${options.connectShortcut === false ? "" : connectLoginSection(options.origin)}
</div></main>`, "Sign in to Immigrant OS with a one-time email sign-in code.", "en", loginHref({ next }));
}


export function deleteAccountPage(): string {
  return publicPage("Delete account · Immigrant OS", `<main class="wrap prose">
<h1>Delete your Immigrant OS account</h1>
<p>You can delete your account yourself in the app or in a web browser. You do not need to reinstall the app. This removes the whole account, including all family members’ records, and cannot be undone.</p>
<h2>Steps</h2>
<ol><li><a href="${SIGN_IN_HREF}">Sign in</a> with the email address for the account you want to delete.</li><li>Open Settings using the gear button, then find Delete account.</li><li>Select Review account deletion and read the scope. Finish any uploads and close other tabs.</li><li>Select Email deletion code. Enter the fresh code we send to your sign-in email, then type DELETE.</li><li>Select Permanently delete my account. After successful deletion you are signed out and returned to this page. If you see an error in Settings, deletion has not finished; some files may already be removed. Retry, requesting a new code if needed.</li></ol>
<p>${DELETION_CONFIRMATION_NOTE}</p>
<p>Ready now? <a href="${loginHref({ next: "settings" })}">Sign in and open Settings</a>.</p>
<h2>What is removed from active storage</h2><ul>${ACCOUNT_DELETION_SCOPE.map((item) => `<li>${item}</li>`).join("")}</ul>
<h2 id="device-reminders">Device reminders</h2><p>If the app could not clear this device’s reminders, turn them off in the device’s notification settings. Clear reminders on any other devices separately. Web account deletion cannot reach a phone’s local notifications. These reminders contain generic text, but can remain scheduled after server data is removed.</p>
<h2>Copies outside this button’s scope</h2><p>${ACCOUNT_DELETION_BOUNDARIES}</p>
<p>For help if you cannot access your account, or to remove a signup record without signing in, email <a href="${DELETION_REQUEST_HREF}">${ACCESS_REQUEST_EMAIL}</a> from the address you used. Do not send identity documents, receipt numbers or verification codes. Read the <a href="/privacy">privacy note</a> or visit <a href="/support">support</a>.</p>
</main>`);
}

export function supportPage(language = "en"): string {
  const zh = /^zh(?:-|$)/i.test(language.trim());
  const toggle = `<nav aria-label="${zh ? "语言" : "Language"}"><a href="/support" lang="en" hreflang="en"${zh ? "" : ' aria-current="page"'}>EN</a> · <a href="/support?lang=zh" lang="zh-CN" hreflang="zh-CN"${zh ? ' aria-current="page"' : ""}>中文</a></nav>`;
  if (zh) return publicPage("帮助 · Immigrant OS", `<main class="wrap prose">
${toggle}<h1>帮助</h1>
<p>本页提供简体中文译文；如与英文有出入，以英文为准。应用及本页链接的其他页面可能仍为英文。</p>
<p>Immigrant OS 是免费公开测试的工具，用来整理您输入的日期、文件和案件备注，帮助学生、求职者和家庭集中管理记录。它不是律师事务所或政府服务，与 USCIS 无隶属关系，不提供法律建议，也不判断资格或申请截止日期。</p>
<p>如需产品使用帮助，请发邮件至 <a href="mailto:${ACCESS_REQUEST_EMAIL}">${ACCESS_REQUEST_EMAIL}</a>，说明您当时想做什么以及看到的错误。请勿通过邮件发送验证码、连接令牌、身份证件或收据号码。</p>
<h2>没有收到登录验证码怎么办？</h2>
<p>请使用注册时的邮箱，并检查垃圾邮件文件夹。验证码为六位数字，约十分钟后失效；请使用最新的验证码。如果已多次申请，请稍等再试。本服务无需密码，因此没有重置密码的操作。<a href="${SIGN_IN_HREF}">返回登录</a>。</p>
<h2>案件状态来自哪里？</h2>
<p>案件状态由您手动输入。Immigrant OS 不会同步 USCIS 的实时更新。请使用 <a href="https://egov.uscis.gov/">USCIS 在线案件状态查询</a>自行查询，再在应用的案件页面记录所见文字。已保存的文字可能已过时。</p>
<h2>如何使用日历导出？</h2>
<p>导出会为当前所选成员的受支持带日期事项生成一份 .ics 日历快照，请将其导入日历应用。之后在 Immigrant OS 中的修改不会更新这份副本，导入也不保证会收到提醒。不再需要的导入事件，请在日历中删除。日期和规划提醒仅供参考，不是关于是否或何时申请的判定。请查阅<a href="https://www.uscis.gov/forms">官方表格说明</a>，并与合格的专业人士讨论您的具体情况。</p>
<p>在案件卡片的“Waiting too long?”面板中，您也可以自行选择再次查看的日期，并下载单个日历事件。这个日期由您自己选择，不是 USCIS 给出的日期，也不是法律截止日期。应用不知道 USCIS 何时会处理，也不知道是否可以提交查询。请查看 <a href="https://egov.uscis.gov/processing-times/">USCIS 官方处理时间工具</a>。</p>
<h2>手机上有提醒吗？</h2>
<p>支持通知的应用版本可在设置中选择开启护照和签证到期日期的本地提醒。这与日历导出是分开的。修改日期后请刷新提醒；提醒不会自动同步，也不保证送达。旧版应用和网页浏览器没有此项设置。</p>
<h2>可以连接自己的 AI 助手吗？</h2>
<p>在设置（Settings）中的“Connect your own AI assistant”区域，您可以选择授予只读或读写权限，访问账户中的所有成员资料。支持 MCP 的助手可按<a href="/agents">连接指南</a>操作。请像保管密码一样保管设置文字和令牌。在设置中撤销令牌可阻止后续访问，但不会删除服务提供方已经收到的副本。内置助手根据已保存的记录提供固定回答。连接自己的 AI 是可选的。</p>
<h2>如何删除账户？</h2>
<p>打开设置（Settings）中的“Delete account”。您需要查看删除范围，接收新的邮件验证码，并输入指定的英文确认文字 <code>DELETE</code>。这会删除整个账户，包括所有家庭成员资料。<a href="/delete-account">删除账户页面</a>为网页和应用用户提供相同的步骤，也说明了无法登录时如何寻求帮助。</p>
<h2>如何处理我的数据？</h2>
<p>记录和上传的文件存储在 Cloudflare，未采用端到端加密。已连接的 AI 服务提供方按其自身条款处理副本。浏览器草稿、下载文件和导入的日历事件需要另行清理。网站注入了 Cloudflare Web Analytics；其在登录后的行为尚未验证。添加敏感信息前，请阅读<a href="/privacy">隐私说明</a>。</p>
</main>`, "Immigrant OS 产品使用帮助：登录、手动案件记录、日历、AI 连接、账户删除与隐私。", "zh-CN");
  return publicPage("Support · Immigrant OS", `<main class="wrap prose">
${toggle}<h1>Support</h1>
<p>A Simplified Chinese translation is available; English controls if the versions differ. The app and other linked pages may still be in English.</p>
<p>Immigrant OS is a free open beta for organizing the dates, documents and case notes you enter. It can help students, job-seekers and families keep their records together. It is not a law firm or a government service, is not affiliated with USCIS, and does not give legal advice or determine eligibility or filing deadlines.</p>
<p>For product help, email <a href="mailto:${ACCESS_REQUEST_EMAIL}">${ACCESS_REQUEST_EMAIL}</a>. Describe what you were trying to do and the error you saw. Do not email verification codes, connection tokens, identity documents or receipt numbers.</p>
<h2>I did not receive a sign-in code</h2>
<p>Use the same email you registered with. Check spam and junk folders. Codes contain six digits and expire after about ten minutes; use the newest code. If you requested several, wait before trying again. There is no password to reset. <a href="${SIGN_IN_HREF}">Return to sign in</a>.</p>
<h2>Where does my case status come from?</h2>
<p>Case status is entered manually. Immigrant OS does not sync live USCIS updates. Use <a href="https://egov.uscis.gov/">USCIS Case Status Online</a> to check your case yourself, then record the text in Cases. Saved text may be out of date.</p>
<h2>How does calendar export work?</h2>
<p>Export creates an .ics snapshot of supported dated actions for your selected profile. Import it into your calendar app. Later edits in Immigrant OS do not update that copy, and imports do not guarantee reminders. Remove imported events in your calendar when you no longer want them. Dates and planning reminders are references, not filing determinations. Check <a href="https://www.uscis.gov/forms">official form instructions</a> and discuss your circumstances with a qualified professional.</p>
<p>In a case card’s Waiting too long? panel, you can also choose your own re-check date and download a single calendar event. This is your choice, not a USCIS date or a legal deadline. The app does not know when USCIS will act or whether an inquiry is available. Check the <a href="https://egov.uscis.gov/processing-times/">official USCIS processing-times tool</a>.</p>
<h2>Are there phone reminders?</h2><p>App builds with notification support offer optional local reminders for passport and visa expiry dates in Settings. This is separate from calendar export. Refresh reminders after editing dates; they do not sync automatically and delivery is not guaranteed. Older app builds and web browsers do not have this control.</p>
<h2>Can I connect my own AI assistant?</h2>
<p>Settings → Connect your own AI assistant offers optional read-only or read/write access to every profile in your account. Follow the <a href="/agents">connection guide</a> for an assistant that supports MCP. Keep the setup message and token private, like a password. Revoke a token in Settings to stop future access; this does not erase copies the provider already received. The built-in assistant gives fixed responses based on saved records. Connecting your own AI is optional.</p>
<h2>How do I delete my account?</h2>
<p>Open Settings → Delete account. You will review what is removed, receive a fresh email code and type DELETE. This deletes the whole account, including all family profiles. The <a href="/delete-account">deletion page</a> gives the same steps for web and app users, including help if you cannot sign in.</p>
<h2>How is my data handled?</h2>
<p>Records and uploaded files are stored on Cloudflare and are not end-to-end encrypted. A connected AI provider handles copies under its own terms. Browser drafts, downloads and calendar imports need separate cleanup. Cloudflare Web Analytics is injected; its behavior after sign-in has not been verified. Read the <a href="/privacy">privacy note</a> before adding sensitive information.</p>
</main>`);
}
