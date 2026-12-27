"""Production QA. Never serialize raw response bodies, cookies or exception messages."""

import argparse
import hashlib
import io
import json
import os
import re
import secrets
import sys
import time
from urllib.parse import quote, unquote, urlparse

from gen_inventory import BASE, DAY, FILE, HERE, ROOT, Cap, publish, rpc, save

OUT = HERE / "runs" / DAY
TOKEN = ROOT / "tests/test-token-c"
LEGS = ("web", "api", "mcp", "shell", "deletion")


# Pin the synthetic aliases without publishing addresses in the repository.
def alias(role, fingerprint):
    email = os.environ.get("SURFACE_" + role, "")
    return email if hashlib.sha256(email.encode()).hexdigest() == fingerprint else None


B = alias("B", "609877be18b924f772abd139956ba1ec86ad7c161bdaf14bf4107389eb20d2f0")
A = alias("A", "1b8e427c4130b3347700602ada122a84faa1b01ba8d16e98ed6f5c3b0a912bfa")
MARKER = "immigrant-os:account-signal:v1"
SHELL = ["login", "permission", "persistence", "clipboard", "external", "logout"]
DELETE = [
    "login",
    "seed",
    "token",
    "code mail",
    "delete",
    "marker",
    "old token",
    "confirmation mail",
    "empty login",
    "dispose",
]
results = {}
inv = {}


class Pending(Exception):
    pass


def check(ok, reason="unexpected response"):
    if not ok:
        raise AssertionError(reason)


def flush():
    save(OUT / "results.json", results)
    lines = [
        "# Surface results " + DAY,
        "",
        "| Leg | Tested / total | PASS | FAIL | 未验 |",
        "|---|---|---|---|---|",
    ]
    for leg in LEGS:
        rows = [v["status"] for v in results.values() if v["leg"] == leg]
        p, f = rows.count("PASS"), rows.count("FAIL")
        lines.append(
            f"| {leg} | {p + f}/{len(rows)} | {p} | {f} | {len(rows) - p - f} |"
        )
    for key, r in sorted(results.items()):
        lines.append(
            f"\n- **{r['status']}** {r.get('severity', '')} `{key}` — {r['evidence']} "
            + r.get("repro", "")
        )
    (OUT / "RESULTS.md").write_text("\n".join(lines) + "\n")


def register(leg, name):
    key = leg + " " + name
    results.setdefault(key, dict(leg=leg, status="未验", evidence="queued"))
    return key


def pending(key):
    return results[key]["status"] == "未验"


def record(key, status, evidence):
    row = results[key]
    row.update(status=status, evidence=evidence)
    if status == "FAIL":
        row.update(
            severity="P1" if row["leg"] in ("deletion", "mcp", "api") else "P2",
            repro=f"Start a clean run with python run_surface.py --leg {row['leg']}"
            + (" --platform " + key.split()[1] if row["leg"] == "shell" else "")
            + f" and repeat {key}. For elements replay inventory steps, then use the recorded selector.",
        )
    flush()


def attempt(key, func, page=None):
    if not pending(key):
        return
    try:
        record(key, "PASS", func())
    except Pending as e:
        record(key, "未验", str(e))
    except Cap:
        record(key, "未验", "HTTP 429 — stop and queue until reset")
        raise
    except Exception as e:
        evidence = (
            str(e)
            if type(e) is AssertionError
            and e.__traceback__.tb_next is not None
            and e.args
            and e.args[0] in SAFE
            else type(e).__name__
        )
        if page and not page.is_closed() and page.url.startswith(BASE + "/"):
            try:
                if page.locator("input[autocomplete=one-time-code]").count():
                    raise Pending()
                shot = hashlib.sha256(key.encode()).hexdigest()[:16] + ".png"
                page.screenshot(
                    path=OUT / shot,
                    mask=[page.locator("input,textarea,pre,code,[contenteditable]")],
                    timeout=3000,
                )
                evidence += " " + shot
            except Exception:
                pass
        record(key, "FAIL", evidence)


SAFE = {
    "CSP violation",
    "unexpected response",
    "no observable effect",
    "render or console error",
    "destination mismatch",
    "baseline mismatch",
    "upload verdict",
    "missing download",
    "wrong denial",
    "unexpected shape",
}


def secret(file):
    if not file.is_file() or file.is_symlink() or file.stat().st_mode & 0o077:
        raise Pending("missing private fixture (chmod 600)")
    return file.read_text().strip()


def call(token, name, **args):
    if isinstance(sys.exc_info()[1], Cap):
        raise Cap()
    status, data = rpc("tools/call", dict(name=name, arguments=args), token)
    check(status == 200 and data.get("result", {}).get("isError") is False)
    return data["result"]["structuredContent"]


def ctoken():
    token = secret(TOKEN)
    check(re.fullmatch(r"ios_[a-f0-9]{64}", token))
    return token


def verify_c():
    token = ctoken()
    expected = secret(HERE / "runs/c-primary-id")
    check(expected and call(token, "get_profile")["profile"]["id"] == expected)
    return token


def truth(name, data):
    path = ROOT / "tests/USER-JOURNEYS.md"
    expected = HERE / "runs/c-truth.json"
    if not path.exists() or not expected.exists():
        raise Pending("shape checked, USER-JOURNEYS or C truth fixture unavailable")
    checks = json.loads(secret(expected)).get(name, {})
    if not checks:
        raise Pending("no journey assertions for tool")
    for pointer, value in checks.items():
        item = data
        for part in pointer.strip("/").split("/"):
            item = item[int(part)] if isinstance(item, list) else item[part]
        check(item == value)
    return f"structuredContent, {len(checks)} journey values matched"


def read_tool(name):
    data = call(ctoken(), name)
    fields = {
        "list_profiles": ("profiles", list),
        "get_profile": ("profile", dict),
        "list_documents": ("documents", list),
        "list_cases": ("cases", list),
        "get_action_plan": ("actions", list),
        "get_extension_helper": ("available", bool),
    }
    if name == "get_calendar_export":
        check(
            data.get("ics", "").startswith("BEGIN:VCALENDAR")
            or data.get("reason") == "no-dated-events"
        )
    elif name in fields:
        key, typ = fields[name]
        check(isinstance(data[key], typ), "unexpected shape")
    else:
        raise Pending("new tool needs contract")
    return truth(name, data)


def denial(mode):
    token = {"none": None, "invalid": "invalid"}.get(mode)
    name = "list_profiles"
    if mode == "read":
        token = secret(HERE / "runs/test-token-c-read")
        check(
            token and call(token, name)["profiles"] == call(ctoken(), name)["profiles"]
        )
        name = "set_action_completed"
    status, data = rpc("tools/call", dict(name=name, arguments={}), token)
    if mode == "read":
        check(status == 200 and data["error"]["code"] == -32003, "wrong denial")
    else:
        check(status == 401, "wrong denial")
    return f"HTTP {status} " + ("RPC -32003" if mode == "read" else "rejected")


def mcp_write(name):
    token = verify_c()
    profile = call(token, "get_profile")["profile"]

    def invoke(tool, **args):
        return call(token, tool, profile=profile["id"], **args)

    if name in ("add_case", "delete_case", "update_case_status"):
        before = invoke("list_cases")
        receipt = "IOE" + str(secrets.randbelow(10**10)).zfill(10)
        check(all(x["receiptNumber"] != receipt for x in before["cases"]))
        label = "QA-" + secrets.token_hex(8)
        created = invoke("add_case", receiptNumber=receipt, nickname=label)["case"]
        check(created["nickname"] == label and created["receiptNumber"] == receipt)
        try:

            def saved():
                return next(
                    x
                    for x in invoke("list_cases")["cases"]
                    if x["receiptNumber"] == receipt
                )

            check(saved()["nickname"] == label)
            if name == "update_case_status":
                invoke(name, receiptNumber=receipt, statusText="Synthetic QA fixture")
                check(saved()["statusText"] == "Synthetic QA fixture")
        finally:
            if saved()["nickname"] == label:
                check(invoke("delete_case", receiptNumber=receipt)["removed"])
            check(invoke("list_cases") == before, "baseline mismatch")
    elif name in ("update_profile_dates", "set_action_completed"):
        plan = invoke("get_action_plan")
        if name == "update_profile_dates":
            old = profile["passportExpirationDate"]
            new = "2033-02-01" if old != "2033-02-01" else "2033-02-02"

            def change(v):
                invoke(name, passportExpirationDate=v)

            def read():
                return invoke("get_profile")["profile"]["passportExpirationDate"]
        else:
            action = next((x for x in plan["actions"] if x["severity"] != "info"), None)
            if not action:
                raise Pending("no reversible action")
            old = action["status"] == "completed"
            new = not old

            def change(v):
                invoke(name, actionId=action["id"], completed=v)

            def read():
                return (
                    next(
                        x
                        for x in invoke("get_action_plan")["actions"]
                        if x["id"] == action["id"]
                    )["status"]
                    == "completed"
                )

        try:
            change(new)
            check(read() == new)
        finally:
            if read() == new:
                change(old)
            check(
                invoke("get_profile")["profile"] == profile
                and invoke("get_action_plan") == plan,
                "baseline mismatch",
            )
    else:
        raise Pending("new write needs rollback recipe")
    return "structuredContent matched write, readback and restored baseline"


def mcp():
    if not any(pending(k) for k in results if k.startswith("mcp ")):
        return
    status, hello = rpc(
        "initialize",
        {
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "surface-qa", "version": "1"},
        },
    )
    check(status == 200 and "tools" in hello["result"]["capabilities"])
    check(rpc("notifications/initialized", {})[0] == 202)
    for mode in ("none", "invalid", "read"):
        attempt("mcp deny " + mode, lambda: denial(mode))
    for item in inv["tools"]:
        key = "mcp " + item["id"]
        attempt(
            key, lambda: (read_tool if item["readOnly"] else mcp_write)(item["name"])
        )
        if not item["readOnly"] and results[key]["status"] == "FAIL":
            break


def request(ctx, method, path, data=None, multi=None):
    check(path.startswith("/") and not path.startswith("//"))
    if isinstance(sys.exc_info()[1], Cap):
        raise Cap()
    res = ctx.request.fetch(
        BASE + path,
        method=method,
        data=data,
        multipart=multi,
        max_redirects=0,
        headers={"Origin": BASE, "Accept": "application/json"},
    )
    if res.status == 429:
        raise Cap()
    return res


def api_json(ctx, method, path, data=None, multi=None, status=200):
    r = request(ctx, method, path, data, multi)
    check(r.status == status)
    return r.json()


def session(browser):
    value = secret(HERE / "runs/session-c")
    check(re.fullmatch(r"[a-zA-Z0-9._~-]+", value))
    ctx = browser.new_context(service_workers="block")
    ctx.add_cookies(
        [
            dict(
                name="immigrant_session",
                value=value,
                url=BASE,
                httpOnly=True,
                secure=True,
            )
        ]
    )
    ids = {p["id"] for p in api_json(ctx, "GET", "/api/profile")["profiles"]}
    check(
        ids and ids == {p["id"] for p in call(verify_c(), "list_profiles")["profiles"]}
    )
    return ctx


def sample(kind):
    from PIL import Image

    buf = io.BytesIO()
    fmt = {"jpg": "JPEG", "png": "PNG", "pdf": "PDF", "fake": "JPEG", "limit": "JPEG"}[
        kind
    ]
    Image.new("RGB", (16, 16), "green").save(buf, format=fmt)
    data = buf.getvalue()
    if kind == "fake":
        data = b"Synthetic text only"
    if kind == "limit":
        data = data.ljust(10 * 1024 * 1024, b"\0")
    return dict(
        name="qa-"
        + secrets.token_hex(5)
        + "."
        + {"JPEG": "jpg", "PDF": "pdf", "PNG": "png"}[fmt],
        mimeType="application/pdf" if fmt == "PDF" else "image/" + fmt.lower(),
        buffer=data,
    )


def member():
    return dict(
        displayName="QA-" + secrets.token_hex(6),
        lifecycleStage="VISITOR",
        statusSubtype="B-2",
        i94ExpirationDate="2030-01-02",
        passportExpirationDate="2031-02-01",
    )


def gate(browser, item, ctx=None):
    path, method = item["path"], item["method"]
    client = ctx or browser.new_context()
    try:
        r = request(client, method, path, None if method == "GET" else {})
        expected = {
            "/auth/login/code": [400],
            "/auth/login/verify": [401],
            "/auth/logout": [303],
            "/auth/access": [401, 503],
            "/auth/google/start": [303, 404, 401],
            "/auth/google/callback": [303, 404, 401],
            "/waitlist": [400],
        }.get(path, [401])
        check(r.status in expected, "wrong denial")
        if r.status == 303:
            check(r.headers.get("location"))
        elif r.status in (400, 401):
            check(isinstance(r.json()["error"], str))
        return f"HTTP {r.status} expected gate"
    finally:
        if not ctx:
            client.close()


def api_c(browser, ctx, item):
    path, method = item["path"], item["method"]
    if not path.startswith("/api/") or path.endswith("approvals"):
        if path == "/auth/logout":
            raise Pending("would revoke C session")
        return gate(browser, item, ctx)

    def send(m, p, d=None, **kw):
        return api_json(ctx, m, p, d, **kw)

    if method == "GET":
        key = path.split("/")[-1].replace("agent-tokens", "tokens")
        value = send(method, path)[key]
        check(
            isinstance(
                value, list if key in ("tokens", "cases", "documents") else dict
            ),
            "unexpected shape",
        )
        return "HTTP 200 " + key
    if path.startswith("/api/account-deletion"):
        raise Pending("disposable account only, never request deletion on C")
    if path in ("/api/assistant", "/api/agent-tokens"):
        # Exercise validation only. Never request a deletion code or consume assistant quota.
        res = request(ctx, method, path, {"unexpected": True})
        check(res.status == 400 and isinstance(res.json()["error"], str))
        return "HTTP 400, invalid body rejected, no persistent change"

    if path not in (
        "/api/profile",
        "/api/cases",
        "/api/documents",
        "/api/actions",
        "/api/extension",
    ):
        raise Pending("new endpoint needs reversible recipe")
    before = send("GET", "/api/profile")["profiles"]
    check(any(x["isPrimary"] for x in before))
    body = member()
    p = send("POST", "/api/profile", body, status=201)["profile"]
    check(
        p["displayName"] == body["displayName"]
        and not p["isPrimary"]
        and p["id"] not in {x["id"] for x in before}
    )
    query = "?profileId=" + quote(p["id"], safe="")
    url = path + query
    try:
        if path == "/api/profile" and method in ("PUT", "PATCH"):
            body["displayName"] += "-edited"
            check(
                send(method, url, body)["profile"]["displayName"] == body["displayName"]
            )
        elif path == "/api/cases":
            case = send(
                "POST",
                url,
                dict(receiptNumber="IOE" + str(secrets.randbelow(10**10)).zfill(10)),
                status=201,
            )["case"]
            check(case["profileId"] == p["id"])
            if method == "PATCH":
                check(
                    send(method, url, dict(id=case["id"], statusText="Synthetic"))[
                        "case"
                    ]["statusText"]
                    == "Synthetic"
                )
            check(send("DELETE", url + "&id=" + quote(case["id"]))["ok"])
        elif path == "/api/documents":
            doc = send("POST", url, multi={"file": sample("png")}, status=201)[
                "document"
            ]
            check(doc["profileId"] == p["id"])
            check(send("DELETE", url + "&id=" + quote(doc["id"]))["ok"])
        elif path == "/api/extension":
            check(
                send(method, url, {"requestedUntil": "2030-03-02"})["extension"][
                    "available"
                ]
            )
        elif path == "/api/actions":
            action = next(
                x
                for x in send("GET", "/api/plan" + query)["plan"]["items"]
                if x["severity"] != "info"
            )
            check(send(method, url, dict(actionKey=action["id"], completed=True))["ok"])
        elif path != "/api/profile" or method not in ("POST", "DELETE"):
            raise Pending("unmapped method")
    finally:
        check(send("DELETE", "/api/profile" + query)["ok"])
        check(send("GET", "/api/profile")["profiles"] == before, "baseline mismatch")
    return "HTTP 2xx, checked response and restored member list"


def api(browser):
    ctx = None
    for item in inv["api"]:
        attempt("api anonymous " + item["id"], lambda: gate(browser, item))
        key = "api C " + item["id"]
        if pending(key):
            try:
                ctx = ctx or session(browser)
            except Pending as e:
                record(key, "未验", str(e))
                continue
            attempt(key, lambda: api_c(browser, ctx, item))
            if results[key]["status"] == "FAIL" and item["method"] != "GET":
                break


CRAWL = r"""() => [...document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,form,summary,[role=menuitem],[role=button],[role=link],[role=tab],[contenteditable=true]')]
.filter(e=>e.getClientRects().length || e.type==='file').map(e=>{
 let path=[], n=e;
 while(n && n!==document.body){
   if(n.id && /^[a-zA-Z][\w-]*$/.test(n.id) && !/\d{5}/.test(n.id)){path.unshift('#'+CSS.escape(n.id));break}
   let k=1,s=n;
   while(s=s.previousElementSibling) if(s.localName===n.localName) k++;
   path.unshift(n.localName+':nth-of-type('+k+')');n=n.parentElement;
 }
 return {selector:path.join(' > '),kind:e.getAttribute('role')||e.localName,
 type:e.getAttribute('type')||'',label:(e.getAttribute('aria-label')||e.labels?.[0]?.innerText||e.innerText||e.placeholder||e.title||e.name||e.type||e.localName).trim().replace(/\s+/g,' ').slice(0,120)}
})"""


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def upload(page, selector, kind):
    f = sample(kind)
    page.locator(selector).set_input_files(f)
    panel = page.locator("form.pending")
    panel.locator("select").first.select_option(index=1)
    with page.expect_response(
        lambda r: (
            r.url.split("?")[0] == BASE + "/api/documents"
            and r.request.method == "POST"
        ),
        timeout=60000,
    ) as saved:
        panel.locator("button[type=submit]").click()
    r = saved.value
    if r.status == 429:
        raise Cap()
    data = r.json()
    if r.status == 201:
        doc = data["document"]
        check(doc["filename"] == f["name"])
        path = "/api/documents?profileId=" + quote(doc["profileId"]) + "&"
        try:
            check(kind != "fake", "upload verdict")
            downloaded = request(
                page.context, "GET", path + "download=" + quote(doc["id"])
            )
            check(
                downloaded.status == 200 and downloaded.body() == f["buffer"],
                "missing download",
            )
        finally:
            check(
                api_json(page.context, "DELETE", path + "id=" + quote(doc["id"]))["ok"]
            )
    else:
        check(
            kind == "fake"
            and r.status == 400
            and "contents" in data.get("error", "").lower(),
            "upload verdict",
        )
    return f"{kind} HTTP {r.status}, {len(f['buffer'])} bytes"


def fill(field):
    kind = field.get_attribute("type")
    if kind in ("submit", "button", "hidden", "reset"):
        return
    if (
        kind in ("file", "password")
        or field.get_attribute("autocomplete") == "one-time-code"
    ):
        raise Pending("dedicated workflow")
    if field.evaluate("e=>e.localName") == "select":
        index = field.evaluate(
            "e=>[...e.options].findIndex(o=>!o.disabled && !!o.value)"
        )
        if index < 0:
            raise Pending("no available option")
        field.select_option(index=index)
    elif kind in ("checkbox", "radio"):
        field.check()
    else:
        field.fill(
            {
                "date": "2030-01-02",
                "email": B or "surface@example.invalid",
                "number": "1",
                "tel": "2025550123",
                "url": BASE,
            }.get(kind, "Synthetic QA")
        )


def submit_case(page, allowed):
    ctx = page.context
    path = "/api/cases"
    prior = api_json(ctx, "GET", path + "?scope=all")["cases"]
    receipt = "IOE" + str(secrets.randbelow(10**10)).zfill(10)
    check(all(x["receiptNumber"] != receipt for x in prior))
    label = "QA-" + secrets.token_hex(8)
    page.locator("#case-receipt").fill(receipt)
    if not page.locator("#case-form-type").is_visible():
        page.locator(".case-form summary").click()
    page.locator("#case-form-type").fill("I-485")
    page.locator("#case-nickname").fill(label)
    page.locator("#case-category").select_option("GREEN_CARD")
    page.locator("#case-filed").fill("2025-03-04")
    allowed[0] = (receipt, label)
    try:
        with page.expect_response(
            lambda r: r.url == BASE + path and r.request.method == "POST"
        ) as post:
            page.locator(".case-form button.primary").click()
    finally:
        allowed[0] = False
    if post.value.status == 429:
        raise Cap()
    check(post.value.status == 201)
    saved = post.value.json()["case"]
    check(
        saved["nickname"] == label
        and saved["receiptNumber"] == receipt
        and saved["id"] not in {x["id"] for x in prior}
    )
    try:
        page.get_by_text("Case saved", exact=True).first.wait_for()
        check(
            any(
                x["id"] == saved["id"]
                for x in api_json(ctx, "GET", path + "?scope=all")["cases"]
            )
        )
    finally:
        check(
            api_json(
                ctx,
                "DELETE",
                path
                + "?id="
                + quote(saved["id"])
                + "&profileId="
                + quote(saved["profileId"]),
            )["ok"]
        )
    return "HTTP 201, save notice, readback and owned case deleted"


def operate(page, row, auth, discover):
    loc = page.locator(row["selector"])
    if loc.count() != 1 or not loc.is_visible() or not loc.is_enabled():
        raise Pending("unavailable control")
    kind = row["kind"]
    if (
        loc.evaluate("e=>!!e.closest('[aria-hidden=true]')")
        or "leave this field empty" in row["label"].lower()
        and kind == "input"
    ):
        raise Pending("hidden or honeypot")
    before = page.content()
    if kind in ("input", "select", "textarea"):
        fill(loc)
        check(loc.evaluate("e=>e.checkValidity() && (e.checked || !!e.value)"))
        return "synthetic field valid"
    if kind == "form":
        if auth and not loc.locator("input[type=search]").count():
            raise Pending("form needs scoped mutation recipe")
        if (
            loc.get_attribute("method") == "post"
            or loc.locator("input[type=file]").count()
        ):
            raise Pending("use isolated registration, login or upload flow")
        for field in loc.locator("input:visible,textarea:visible,select:visible").all():
            fill(field)
        loc.evaluate("e=>e.requestSubmit()")
        page.wait_for_timeout(700)
        check(
            page.content() != before and page.locator("[role=status],.success").count(),
            "no observable effect",
        )
        return "submission status visible"
    if loc.evaluate("e=>!!e.form && e.type==='submit'"):
        raise Pending("covered by dedicated form recipe")
    if loc.get_attribute("download") is not None or re.search(
        "download|export calendar", row["label"], re.I
    ):
        with page.expect_download() as dl:
            loc.click()
        size = dl.value.path().stat().st_size
        check(size > 0, "missing download")
        return f"download {size} bytes"
    if kind in ("a", "link"):
        href = loc.evaluate("e=>e.href")
        if not href or urlparse(href).scheme != "https" or "/auth/google/" in href:
            raise Pending("external protocol requires device")
        if loc.get_attribute("target") == "_blank":
            with page.expect_popup() as pop:
                loc.click()
            target = pop.value
        else:
            loc.click()
            target = page
        target.wait_for_load_state("domcontentloaded", timeout=30000)
        status = target.evaluate(
            "performance.getEntriesByType('navigation')[0]?.responseStatus"
        )
        if status == 429:
            raise Cap()
        check(not status or status < 400, "destination mismatch")
        dest = urlparse(target.url)
        expected = urlparse(href)
        check(
            dest.hostname == expected.hostname
            and (
                dest.path.rstrip("/") == expected.path.rstrip("/")
                or dest.hostname != "immigrantos.com"
            )
            and target.locator("body").inner_text().strip(),
            "destination mismatch",
        )
        if expected.fragment:
            check(dest.fragment == expected.fragment, "destination mismatch")
        return "landed on " + dest.hostname
    if re.search(
        "delete|remove|revoke|sign out|token|connect|upload|choose file|pick file|save|send|submit|删除|移除",
        row["label"],
        re.I,
    ):
        raise Pending("requires owned fixture or dedicated workflow")
    dialogs = []

    def handle(dialog):
        dialogs.append(dialog.type)
        dialog.dismiss()

    page.on("dialog", handle)
    try:
        loc.click()
        page.wait_for_timeout(450)
    finally:
        page.remove_listener("dialog", handle)
    check(dialogs or page.content() != before, "no observable effect")
    if dialogs:
        return "dialog opened and dismissed"
    if (
        page.locator(".case-form:visible").count()
        or (loc.count() and loc.get_attribute("aria-expanded") == "true")
        or page.locator("[role=menu]:visible,[role=dialog]:visible").count()
    ):
        discover()
    return "DOM changed"


def web(browser):
    elements = {}
    prior_views = {}
    for old in inv["elements"]:
        if old.get("steps"):
            prior_views.setdefault(old["path"], set()).add(tuple(old["steps"]))
    for k in list(results):
        if k.startswith("web element "):
            results[k]["stale"] = True
    contexts = [(False, browser.new_context(service_workers="block"))]
    try:
        contexts.append((True, session(browser)))
    except Pending:
        pass
    for auth, ctx in contexts:
        allowed = [False]

        def intercept(route):
            r = route.request
            if (
                isinstance(allowed[0], tuple)
                and r.method == "POST"
                and r.url == BASE + "/api/cases"
            ):
                body = r.post_data_json
                if (body.get("receiptNumber"), body.get("nickname")) == allowed[0]:
                    allowed[0] = False
                    return route.continue_()
            if r.method in ("GET", "HEAD", "OPTIONS") or (
                allowed[0] is True
                and r.method == "POST"
                and r.url.split("?")[0] == BASE + "/api/documents"
            ):
                route.continue_()
            else:
                route.abort()

        ctx.route("**/*", intercept)
        for item in inv["pages"]:
            if auth and item["path"] != "/":
                continue
            path = item["path"]
            views = [[]] + (
                [list(x) for x in sorted(prior_views.get(path, ()))] if auth else []
            )
            seen = set()
            while views:
                steps = views.pop(0)
                state = (
                    path
                    + (" C" if auth else "")
                    + (" " + digest(str(steps)) if steps else "")
                )
                if state in seen:
                    continue
                seen.add(state)
                page = ctx.new_page()
                page.set_default_timeout(8000)
                errors = []
                caps = []
                page.on("pageerror", lambda e: errors.append(True))
                page.on(
                    "console",
                    lambda m: (
                        errors.append(
                            "CSP" if "Content Security Policy" in m.text else "console"
                        )
                        if m.type == "error"
                        else None
                    ),
                )
                page.on(
                    "response",
                    lambda r: (
                        caps.append(True)
                        if r.status == 429
                        else errors.append(True)
                        if r.status >= 500
                        else None
                    ),
                )

                def open_view():
                    errors.clear()
                    res = page.goto(
                        BASE + path, wait_until="domcontentloaded", timeout=30000
                    )
                    if auth:
                        page.locator("nav:visible").first.wait_for()
                    for step in steps:
                        page.locator(step).click()
                        page.wait_for_timeout(450)
                    page.wait_for_timeout(350)
                    if caps:
                        raise Cap()
                    check(
                        res
                        and res.ok
                        and urlparse(page.url).path == path
                        and page.locator("body").inner_text().strip(),
                        "render or console error",
                    )
                    return f"HTTP {res.status}, rendered without errors"

                key = register("web", "page " + state)
                try:
                    evidence = open_view()
                except Exception as exc:
                    if isinstance(exc, Cap):
                        raise
                    if pending(key):
                        attempt(
                            key, lambda: check(False, "render or console error"), page
                        )
                    page.close()
                    continue
                if pending(key):

                    def verdict():
                        check(
                            not errors,
                            "CSP violation"
                            if "CSP" in errors
                            else "render or console error",
                        )
                        return evidence

                    attempt(key, verdict, page)
                if auth and not steps:
                    views.extend(
                        [
                            [r["selector"]]
                            for r in page.evaluate(CRAWL)
                            if page.locator(r["selector"]).evaluate(
                                "e=>!!e.closest('nav')||e.matches('.settings-entry')"
                            )
                        ]
                    )
                for row in page.evaluate(CRAWL):
                    row["label"] = re.sub(r"\d{6,}|\S+@\S+", "[redacted]", row["label"])
                    uid = (
                        "element "
                        + state
                        + " "
                        + digest(row["selector"] + row["kind"] + row["type"])
                    )
                    row.update(id=uid, path=path, source="Chrome DOM", steps=steps)
                    elements[uid] = row
                    variants = (
                        ["jpg", "png", "pdf", "fake", "limit"]
                        if row["type"] == "file"
                        else [""]
                    )
                    for variant in variants:
                        key = register("web", uid + (" " + variant if variant else ""))
                        results[key].pop("stale", None)

                        def exercise():
                            open_view()
                            errors.clear()
                            if auth and page.locator(row["selector"]).evaluate(
                                "e=>e.matches('form.case-form,.case-form button.primary')"
                            ):
                                evidence = submit_case(page, allowed)
                            elif variant:
                                if not auth:
                                    raise Pending("requires C")
                                allowed[0] = True
                                try:
                                    evidence = upload(page, row["selector"], variant)
                                finally:
                                    allowed[0] = False
                            else:

                                def expand():
                                    if (
                                        len(steps) < 2
                                        and row["selector"] not in steps
                                        and row["kind"]
                                        in ("button", "summary", "menuitem")
                                    ):
                                        views.append(steps + [row["selector"]])

                                evidence = operate(page, row, auth, expand)
                            if caps:
                                raise Cap()
                            check(
                                not errors,
                                "CSP violation"
                                if "CSP" in errors
                                else "render or console error",
                            )
                            return evidence

                        if not args.crawl_only:
                            attempt(key, exercise, page)
                        if caps:
                            raise Cap()
                        for popup in ctx.pages:
                            if popup != page:
                                popup.close()
                page.close()
                inv["elements"] = [elements[k] for k in sorted(elements)]
                publish(inv)
    # Keep the historical checkpoint, including items whose view could not be reopened.
    for row in results.values():
        if row.pop("stale", False) and row["status"] == "未验":
            row["evidence"] = "previously seen, view unavailable during refresh"
    flush()


def mailbox(pw):
    if not os.environ.get("SURFACE_GMAIL_CDP") == "http://127.0.0.1:9222":
        raise Pending("M6 Chrome Gmail unavailable")
    client = pw.chromium.connect_over_cdp(os.environ["SURFACE_GMAIL_CDP"])
    ctx = client.contexts[0]
    if not any(p.url.startswith("https://mail.google.com/mail/") for p in ctx.pages):
        raise Pending("open the dedicated test mailbox first")
    return ctx


def mail(ctx, address, after, kind):
    check(address and address in (A, B, dated_alias()))
    subject = {
        "login": "Your Immigrant OS sign-in code",
        "delete": "Confirm deletion of your Immigrant OS account",
        "confirmation": "account deleted",
    }[kind]
    query = f'from:login@immigrantos.com to:{address} after:{after} subject:"{subject}"'
    tab = ctx.new_page()
    try:
        tab.goto(
            "https://mail.google.com/mail/u/0/#search/" + quote(query, safe=""),
            wait_until="domcontentloaded",
        )
        for _ in range(12):
            tab.wait_for_timeout(5000)
            check(
                tab.url.startswith("https://mail.google.com/mail/")
                and query == unquote(tab.url.split("#search/")[-1])
            )
            row = tab.locator("tr.zA").first
            if row.count() and row.locator('[email="login@immigrantos.com"]').count():
                snippet = row.inner_text()
                if subject.lower() in snippet.lower():
                    if kind == "confirmation":
                        return True
                    match = re.search(r"code is:\s*(\d{6})\b", snippet)
                    if match:
                        return match.group(1)
            tab.reload(wait_until="domcontentloaded")
        raise TimeoutError()
    finally:
        tab.close()


def dated_alias():
    return B.replace("@", DAY.replace("-", "") + "@") if B else None


def login(page, gmail, email, signup=False):
    check(email and email in (B, dated_alias()))
    if signup:
        page.goto(BASE + "/")
        form = page.locator('form[action^="/waitlist"]')
        form.locator("[name=email]").fill(email)
        form.locator("[name=name]").fill("Surface QA")
        form.locator("[name=note]").fill("Synthetic account")
        form.locator("button[type=submit]").click()
        page.locator(".notice-signin").wait_for()
    page.goto(BASE + "/auth/login")
    check(page.url.startswith(BASE + "/auth/login"))
    page.locator("#email").fill(email)
    after = int(time.time())
    page.locator('form[action="/auth/login/code"] button').click()
    page.locator("#code").wait_for()
    page.locator("#code").fill(mail(gmail, email, after, "login"))
    page.locator('form[action="/auth/login/verify"] button').click()
    page.wait_for_url(BASE + "/")
    check(api_json(page.context, "GET", "/api/profile").get("profiles") == [])


def deletion(pw, browser):
    def key(name):
        return "deletion " + name

    if not any(pending(key(n)) for n in DELETE):
        return
    if any(not pending(key(n)) for n in DELETE):
        raise Pending("interrupted destructive workflow, reconcile before new run")
    if not B:
        raise Pending("missing pinned B alias")
    gmail = mailbox(pw)
    email = dated_alias() if args.fresh_alias else B
    ctx = browser.new_context(service_workers="block")
    page = ctx.new_page()
    quota = []
    page.on("response", lambda r: quota.append(True) if r.status == 429 else None)
    token = None

    def passed(step, evidence):
        if quota:
            raise Cap()
        record(key(step), "PASS", evidence)

    def empty():
        for name in ("cases", "documents"):
            check(api_json(ctx, "GET", "/api/" + name + "?scope=all")[name] == [])
        check(api_json(ctx, "GET", "/api/agent-tokens")["tokens"] == [])

    step = "login"
    try:
        login(page, gmail, email, args.fresh_alias)
        empty()
        passed(step, "isolated session, empty account verified")
        step = "seed"
        profile = api_json(ctx, "PUT", "/api/profile", member())["profile"]
        q = "?profileId=" + quote(profile["id"])
        case = api_json(
            ctx,
            "POST",
            "/api/cases" + q,
            dict(
                receiptNumber="IOE" + str(secrets.randbelow(10**10)).zfill(10),
                formType="I-485",
            ),
            status=201,
        )["case"]
        doc = api_json(
            ctx, "POST", "/api/documents" + q, multi={"file": sample("pdf")}, status=201
        )["document"]
        check(case["id"] and doc["id"])
        page.reload()
        page.wait_for_function("key=>!!localStorage.getItem(key)", arg=MARKER)
        passed(step, "profile, case and synthetic PDF created, marker present")
        step = "token"
        token = api_json(
            ctx,
            "POST",
            "/api/agent-tokens",
            dict(label="QA disposable", scopes="read"),
            status=201,
        )["token"]
        check(call(token, "get_profile")["profile"]["id"] == profile["id"])
        passed(step, "201 and MCP matched profile")
        step = "code mail"

        def click(name):
            page.get_by_role("button", name=name, exact=True).first.click()

        click("Settings")
        click("Review account deletion")
        after = int(time.time())
        click("Email deletion code")
        otp = page.get_by_label("Deletion code", exact=True)
        otp.wait_for()
        otp.fill(mail(gmail, email, after, "delete"))
        passed(step, "fresh matching recipient and sender")
        step = "delete"
        page.get_by_label("Type DELETE to confirm").fill("DELETE")
        after = int(time.time())
        with page.expect_response(BASE + "/api/account-deletion") as result:
            click("Permanently delete my account")
        check(result.value.status == 200 and result.value.json()["ok"])
        page.wait_for_url("**/delete-account*")
        passed(step, "HTTP 200 ok, redirected")

        def marker():
            check(page.evaluate("key=>localStorage.getItem(key)", MARKER) is None)
            return "marker absent before re-login"

        def denied():
            check(
                rpc("tools/call", dict(name="list_profiles", arguments={}), token)[0]
                == 401
            )
            return "HTTP 401"

        attempt(key("marker"), marker)
        attempt(key("old token"), denied)
        attempt(
            key("confirmation mail"),
            lambda: (
                "post-deletion mail arrived"
                if mail(gmail, email, after, "confirmation")
                else None
            ),
        )
        step = "empty login"
        login(page, gmail, email, True)
        empty()
        passed(step, "rejoined same alias, no members, cases, files or tokens")
    except Exception as e:
        if quota or isinstance(e, Cap):
            raise Cap() from None
        record(key(step), "FAIL", type(e).__name__)
        raise
    finally:
        token = None
        ctx.close()
        record(
            key("dispose"),
            "PASS",
            "ephemeral context closed, token never written to disk",
        )


def shell(pw):
    """Use the dedicated simulator's inspectable WebView and native automation."""
    platform = args.platform
    prefix = "shell " + platform + " "
    if not any(pending(prefix + n) for n in SHELL):
        return
    if any(results[prefix + n]["status"] == "FAIL" for n in SHELL):
        raise Pending("review failed device step first")
    if not A or os.environ.get("SURFACE_APPIUM_SILENT") != "1":
        raise Pending("confirm A alias and log-free device automation")
    from appium import webdriver
    from appium.options.common import AppiumOptions
    from selenium.webdriver.common.by import By
    from selenium.webdriver.support import expected_conditions as EC
    from selenium.webdriver.support.ui import WebDriverWait

    gmail = mailbox(pw)
    ios = platform == "ios"
    app = "com.neoloong.immigrantos"
    options = AppiumOptions().load_capabilities(
        {
            "platformName": "iOS" if ios else "Android",
            "appium:automationName": "XCUITest" if ios else "UiAutomator2",
            "appium:udid": os.environ["SURFACE_UDID"],
            "appium:noReset": True,
            "appium:bundleId" if ios else "appium:appPackage": app,
            "appium:newCommandTimeout": 180,
            "appium:skipLogCapture": True,
        }
    )
    driver = webdriver.Remote("http://127.0.0.1:4723", options=options)
    wait = WebDriverWait(driver, 30)

    def webview():
        driver.switch_to.context(
            wait.until(
                lambda d: next((c for c in d.contexts if c.startswith("WEBVIEW")), None)
            )
        )
        wait.until(lambda d: d.current_url.startswith(BASE + "/"))

    def css(selector):
        return wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, selector)))

    def button(label):
        return wait.until(
            lambda d: next(
                (
                    e
                    for e in d.find_elements(By.CSS_SELECTOR, "button")
                    if e.is_displayed()
                    and (
                        e.text.strip() == label
                        or e.get_attribute("aria-label") == label
                    )
                ),
                None,
            )
        )

    def settings():
        button("Settings").click()

    def count():
        match = re.search(
            r"(\d+) date reminders pending",
            driver.find_element(By.TAG_NAME, "body").text,
        )
        return int(match[1]) if match else 0

    step = "login"
    try:
        webview()
        if pending(prefix + step):
            if urlparse(driver.current_url).path != "/auth/login":
                css('a[href="/auth/login"]').click()
            css("#email").send_keys(A)
            after = int(time.time())
            css('form[action="/auth/login/code"] button').click()
            css("#code").send_keys(mail(gmail, A, after, "login"))
            css('form[action="/auth/login/verify"] button').click()
            css(".switcher-trigger")

        def fixture():
            return driver.execute_async_script("""const done=arguments[0];
            Promise.all(['/api/profile','/api/cases?scope=all'].map(p=>fetch(p).then(r=>r.json()))).then(([p,c])=>{
              const a=c.cases.find(x=>x.receiptNumber==='IOE2626000001' && x.formType==='I-485');
              done(p.profiles.some(x=>a && a.profileId===x.id && x.relationship==='spouse'))
            }).catch(()=>done(false))""")

        check(fixture())
        if pending(prefix + step):
            record(prefix + step, "PASS", "A spouse and I-485 fixture verified")
        step = "permission"
        if pending(prefix + step):
            settings()
            button("Schedule or refresh reminders").click()
            driver.switch_to.context("NATIVE_APP")
            if ios:
                wait.until(EC.alert_is_present())
                driver.switch_to.alert.accept()
            else:
                css_native = wait.until(
                    EC.element_to_be_clickable(
                        (
                            By.ID,
                            "com.android.permissioncontroller:id/permission_allow_button",
                        )
                    )
                )
                css_native.click()
            webview()
            total = wait.until(lambda d: count())
            record(prefix + step, "PASS", f"permission accepted, {total} pending")
        step = "persistence"
        if pending(prefix + step):
            total = int(
                re.search(r"\d+", results[prefix + "permission"]["evidence"])[0]
            )
            driver.switch_to.context("NATIVE_APP")
            driver.terminate_app(app)
            driver.activate_app(app)
            webview()
            settings()
            wait.until(lambda d: count() == total)
            record(prefix + step, "PASS", f"{total} pending after relaunch")
        step = "clipboard"
        if pending(prefix + step) or pending(prefix + "external"):
            css(".switcher-trigger").click()
            wait.until(
                lambda d: next(
                    (
                        x
                        for x in d.find_elements(By.CSS_SELECTOR, ".switcher-item-text")
                        if "spouse" in x.text.lower()
                    ),
                    None,
                )
            ).click()
            button("Cases").click()
            card = wait.until(
                lambda d: next(
                    (
                        x
                        for x in d.find_elements(By.CSS_SELECTOR, ".case-card")
                        if "IOE2626000001" in x.text
                    ),
                    None,
                )
            )
            if pending(prefix + step):
                next(
                    x
                    for x in card.find_elements(By.TAG_NAME, "button")
                    if "Copy case number"
                    in (x.text + " " + (x.get_attribute("aria-label") or ""))
                ).click()
                driver.switch_to.context("NATIVE_APP")
                wait.until(lambda d: d.get_clipboard_text() == "IOE2626000001")
                webview()
                record(prefix + step, "PASS", "native clipboard matched spouse I-485")
            step = "external"
            if pending(prefix + step):
                link = card.find_element(By.PARTIAL_LINK_TEXT, "Check on USCIS")
                check(
                    urlparse(link.get_attribute("href")).hostname.endswith(".uscis.gov")
                )
                link.click()
                driver.switch_to.context("NATIVE_APP")
                wait.until(
                    lambda d: (
                        d.execute_script("mobile: activeAppInfo")["bundleId"]
                        == "com.apple.mobilesafari"
                        if ios
                        else d.current_package == "com.android.chrome"
                    )
                )
                driver.activate_app(app)
                webview()
                check(fixture())
                record(
                    prefix + step,
                    "PASS",
                    "USCIS opened in system browser, session retained",
                )
        step = "logout"
        if pending(prefix + step):
            settings()
            button("Sign out").click()
            wait.until(
                lambda d: d.find_elements(
                    By.CSS_SELECTOR, 'a[href="/auth/login"],#email'
                )
            )
            check(
                driver.execute_async_script(
                    "const done=arguments[0];fetch('/api/profile').then(r=>done(r.status))"
                )
                == 401
            )
            record(prefix + step, "PASS", "session rejected with HTTP 401")
    except Exception as e:
        if isinstance(e, Cap):
            raise
        if pending(prefix + step):
            record(prefix + step, "FAIL", type(e).__name__)
        raise
    finally:
        driver.quit()


def main():
    global inv, args, results
    parser = argparse.ArgumentParser()
    parser.add_argument("--leg", choices=LEGS, required=True)
    parser.add_argument("--crawl-only", action="store_true")
    parser.add_argument("--platform", choices=["ios", "android"], default="ios")
    parser.add_argument("--fresh-alias", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    inv = json.loads(FILE.read_text())
    out = OUT / "results.json"
    if out.exists():
        results = json.loads(out.read_text())
    for item in inv["pages"]:
        register("web", item["id"])
    for item in inv["api"]:
        for role in ("anonymous", "C"):
            register("api", role + " " + item["id"])
    for item in inv["tools"]:
        register("mcp", item["id"])
    for mode in ("none", "invalid", "read"):
        register("mcp", "deny " + mode)
    for platform in ("ios", "android"):
        for step in SHELL:
            register("shell", platform + " " + step)
    for step in DELETE:
        register("deletion", step)
    flush()
    try:
        if os.environ.get("DEBUG") or os.environ.get("PWDEBUG"):
            raise Pending("disable debugging")
        if args.leg == "mcp":
            mcp()
        else:
            from playwright.sync_api import sync_playwright

            with sync_playwright() as pw:
                if args.leg == "shell":
                    shell(pw)
                else:
                    browser = pw.chromium.launch(channel="chrome", headless=True)
                    if args.leg == "web":
                        web(browser)
                    elif args.leg == "api":
                        api(browser)
                    else:
                        deletion(pw, browser)
                    browser.close()
    except (Exception, KeyboardInterrupt) as e:
        reason = (
            "cap reached, wait for reset"
            if isinstance(e, Cap)
            else str(e)
            if isinstance(e, Pending)
            else type(e).__name__
        )
        if isinstance(e, Cap):
            with (HERE / "IMPL-REPORT.md").open("a") as report:
                report.write(
                    f"\n{DAY} {args.leg} stopped at a quota limit. Wait for reset.\n"
                )
        for k, v in results.items():
            if v["leg"] == args.leg and pending(k) and v["evidence"] == "queued":
                v["evidence"] = reason
        flush()
        print(reason, file=sys.stderr)
        return 2
    flush()
    statuses = {
        v["status"]
        for k, v in results.items()
        if v["leg"] == args.leg
        and (args.leg != "shell" or k.startswith("shell " + args.platform + " "))
    }
    return 1 if "FAIL" in statuses else 2 if "未验" in statuses else 0


if __name__ == "__main__":
    sys.exit(main())
