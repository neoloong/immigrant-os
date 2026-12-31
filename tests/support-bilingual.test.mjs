import assert from "node:assert/strict";
import test from "node:test";
import worker from "../dist/server/index.js";
import { importTs } from "./helpers/ts-module.mjs";
const { supportPage } = await importTs("lib/public-pages.ts");

test("support defaults to English and offers a reversible language toggle", () => {
  assert.equal(supportPage(), supportPage("en"));
  assert.equal(supportPage("<script>"), supportPage());
  for (const [lang, htmlLang] of [["en", "en"], ["zh", "zh-CN"]]) {
    const html = supportPage(lang);
    assert.match(html, new RegExp(`<html lang="${htmlLang}">`));
    assert.match(html, /href="\/support" lang="en" hreflang="en"/);
    assert.match(html, /href="\/support\?lang=zh" lang="zh-CN" hreflang="zh-CN"/);
    assert.equal((html.match(/aria-current="page"/g) ?? []).length, 1);
    assert.equal((html.match(/<h2>/g) ?? []).length, 7);
  }
  assert.match(supportPage(), /English controls if the versions differ/);
  assert.match(supportPage(), /not a USCIS date or a legal deadline\./);
  assert.doesNotMatch(supportPage("zh"), /法律规定的申请截止日期|等待情况面板|连接 AI 助手区域|删除账户功能/);
  assert.match(supportPage("zh"), /以英文为准/);
});
test("Chinese support preserves every operational and legal boundary", () => {
  const html = supportPage("zh");
  for (const phrase of ["免费公开测试", "不是律师事务所或政府服务", "与 USCIS 无隶属关系", "不提供法律建议", "不判断资格或申请截止日期", "由您手动输入", "不会同步 USCIS", "已保存的文字可能已过时", "不是关于是否或何时申请的判定", "也不是法律截止日期", "“Waiting too long?”面板", "“Connect your own AI assistant”区域", "设置（Settings）中的“Delete account”", "合格的专业人士", "约十分钟", "请勿通过邮件发送验证码、连接令牌、身份证件或收据号码", "不会自动同步", "不保证送达", "旧版应用和网页浏览器", "所有成员资料", "不会删除服务提供方已经收到的副本", "固定回答", "删除整个账户，包括所有家庭成员资料", "未采用端到端加密", "另行清理", "Cloudflare Web Analytics 会统计页面浏览量，包括您登录后的浏览量。", "这个日期由您自己选择", "不知道是否可以提交查询"]) assert.ok(html.includes(phrase), phrase);
  // Same destinations and section structure; the only language-specific URL is the toggle/footer.
  const links = value => [...value.matchAll(/href="([^"]+)"/g)].map(match => match[1].replace("?lang=zh", "")).sort();
  assert.deepEqual(links(html), links(supportPage()));
});
test("Chinese support includes translated chrome, metadata and accessibility labels without leftover English prose", () => {
  const html = supportPage("zh");
  assert.match(html, /<title>帮助 · Immigrant OS<\/title>/);
  assert.match(html, /name="description" content="Immigrant OS 产品使用帮助/);
  assert.match(html, /aria-label="语言"/); assert.match(html, /aria-label="页脚导航"/);
  let visible = html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<span class="brand-mark" aria-hidden="true"><img src="\/favicon\.svg" alt=""><\/span>/, "").replace(/<[^>]*>/g, "");
  // Product/proper names, acronyms, file extension, language toggle, support
  // address and the exact required DELETE confirmation are intentional literals.
  for (const literal of ["Waiting too long?", "Connect your own AI assistant", "Delete account", "Settings", "Cloudflare Web Analytics", "Immigrant OS", "Cloudflare", "USCIS", "MCP", "AI", "DELETE", "EN", ".ics", "neoloong@gmail.com"]) visible = visible.replaceAll(literal, "");
  assert.doesNotMatch(visible, /[A-Za-z]/);
});
test("built support route serves both languages without authentication, storage or scripts", async () => {
  const forbidden = new Proxy({}, { get() { throw new Error("support must not access storage"); } });
  const env = { AUTH_MODE: "session", DB: forbidden, BUCKET: forbidden };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const call = (path, method = "GET") => worker.fetch(new Request(`https://app.example.test${path}`, { method }), env, ctx);
  for (const [path, lang] of [["/support", "en"], ["/support?lang=zh", "zh-CN"], ["/support?lang=fr", "en"], ["/support?lang=%3Cscript%3E", "en"]]) {
    const response = await call(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.match(response.headers.get("content-security-policy"), /(?:^|;\s*)default-src 'none'(?:;|$)/);
    assert.match(response.headers.get("content-security-policy"), /(?:^|;\s*)img-src 'self'(?:;|$)/);
    const html = await response.text();
    assert.match(html, new RegExp(`<html lang="${lang}">`));
    assert.ok(html.includes(lang === "zh-CN"
      ? "Cloudflare Web Analytics 会统计页面浏览量，包括您登录后的浏览量。"
      : "Cloudflare Web Analytics counts page views, including after you sign in."));
    assert.doesNotMatch(html, /remains unverified|not yet checked|block that code|those visits are not measured|we cannot promise that third parties collect no visit data|has not been verified|尚未验证/i);
    assert.doesNotMatch(html, /<script|_vinext/);
    assert.equal(await (await call(path, "HEAD")).text(), "");
    assert.equal((await call(path, "POST")).status, 405);
  }
});
