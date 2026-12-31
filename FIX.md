# I27 fix B1 · f418726 基线

## 页面全文变更

### /privacy

旧 → 新

```diff
-<p>The app does not change its behavior in response to browser “Do Not Track” settings (Do Not Track signals). We do not intentionally add third-party cross-site advertising tracking. Cloudflare’s measurement on signed-in pages remains unverified, as described above; we cannot promise that third parties collect no visit data.</p>
+<p>The app does not change its behavior in response to browser “Do Not Track” settings (Do Not Track signals). We do not intentionally add third-party cross-site advertising tracking.</p>
```

### /support?lang=zh

旧 → 新

```diff
-<p>记录和上传的文件存储在 Cloudflare，未采用端到端加密。已连接的 AI 服务提供方按其自身条款处理副本。浏览器草稿、下载文件和导入的日历事件需要另行清理。网站注入了 Cloudflare Web Analytics；其在登录后的行为尚未验证。添加敏感信息前，请阅读<a href="/privacy">隐私说明</a>。</p>
+<p>记录和上传的文件存储在 Cloudflare，未采用端到端加密。已连接的 AI 服务提供方按其自身条款处理副本。浏览器草稿、下载文件和导入的日历事件需要另行清理。Cloudflare Web Analytics 会统计页面浏览量，包括您登录后的浏览量。添加敏感信息前，请阅读<a href="/privacy">隐私说明</a>。</p>
```

### /support

旧 → 新

```diff
-<p>Records and uploaded files are stored on Cloudflare and are not end-to-end encrypted. A connected AI provider handles copies under its own terms. Browser drafts, downloads and calendar imports need separate cleanup. Cloudflare Web Analytics is injected; its behavior after sign-in has not been verified. Read the <a href="/privacy">privacy note</a> before adding sensitive information.</p>
+<p>Records and uploaded files are stored on Cloudflare and are not end-to-end encrypted. A connected AI provider handles copies under its own terms. Browser drafts, downloads and calendar imports need separate cleanup. Cloudflare Web Analytics counts page views, including after you sign in. Read the <a href="/privacy">privacy note</a> before adding sensitive information.</p>
```

## 回归检查

privacy-plain-language 钉住完整 DNT 段落。support-bilingual 核对中英文整句及语言回退。两个测试对完整响应使用同一组否定断言。旧措辞取自 d44c55e 和 f418726。

```text
remains unverified|not yet checked|block that code|those visits are not measured|we cannot promise that third parties collect no visit data|has not been verified|尚未验证
```

全仓 git grep 未发现其他页面残留。文档 docs/beacon-csp-audit.md 第 124、127 行及 docs/store/privacy-data-safety.md 第 40 行仍有相关旧表述，按范围未改。

## 本地验证

npm ci 安装 713 个包。npm test 构建成功，798/798 通过，失败、取消、跳过、待办均为 0。npx tsc --noEmit 退出码 0。

通过 dist/server/index.js 的 worker.fetch 在 session 模式读取完整 HTML。以下为 grep -oE 提取的新句和 grep -Eic 使用上述表达式统计的旧文案命中行数。

```text
/privacy HTTP 200
We use Cloudflare Web Analytics to count views of each page, including pages you visit after signing in.
The app does not change its behavior in response to browser “Do Not Track” settings (Do Not Track signals). We do not intentionally add third-party cross-site advertising tracking.
0
/support HTTP 200
Cloudflare Web Analytics counts page views, including after you sign in.
0
/support?lang=zh HTTP 200
Cloudflare Web Analytics 会统计页面浏览量，包括您登录后的浏览量。
0
```
