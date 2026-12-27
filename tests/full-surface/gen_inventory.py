"""Generate a deterministic inventory from the checkout and public MCP metadata."""

import datetime
import json
import re
import subprocess
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DAY = datetime.date.today().isoformat()
BASE = "https://immigrantos.com"
FILE = HERE / "inventory" / f"inventory-{DAY}.json"


class Cap(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def rpc(method, params, token=None):
    headers = {
        "User-Agent": "ImmigrantOS-SurfaceQA/1.0",
        "Accept": "application/json, text/event-stream",
        "Content-Type": "application/json",
    }
    if token:
        headers["Authorization"] = "Bearer " + token
    message = {"jsonrpc": "2.0", "method": method, "params": params}
    if not method.startswith("notifications/"):
        message["id"] = 1
    data = json.dumps(message).encode()
    request = urllib.request.Request(BASE + "/mcp", data, headers)
    try:
        response = urllib.request.build_opener(NoRedirect).open(request, timeout=30)
    except urllib.error.HTTPError as error:
        if error.code == 429:
            raise Cap("MCP HTTP 429") from None
        return error.code, {}
    with response:
        return response.status, {} if response.status == 202 else json.load(response)


def save(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(
        json.dumps(obj, ensure_ascii=False, sort_keys=True, indent=2) + "\n"
    )
    temp.replace(path)


def publish(inv):
    save(FILE, inv)
    lines = ["# Surface inventory " + DAY]
    for group in ("pages", "api", "tools", "elements"):
        rows = inv[group]
        lines += ["", f"## {group} ({len(rows)})", ""]
        for item in rows:
            lines.append(
                f"- `{item['id']}` — {item['source']} "
                + item.get("kind", "")
                + " "
                + item.get("label", "")
                + " "
                + item.get("selector", "")
            )
            if "schema" in item:
                lines.append(
                    "  - `"
                    + json.dumps(item["schema"], sort_keys=True, ensure_ascii=False)
                    + "`"
                )
    FILE.with_suffix(".md").write_text(
        "\n".join(line.rstrip() for line in lines) + "\n"
    )


def generate():
    pages, api = {}, {}

    def page(path, source):
        pages[path] = dict(id="page " + path, path=path, source=source)

    def endpoint(path, method, source):
        key = method + " " + path
        api[key] = dict(id=key, path=path, method=method, source=source)

    for file in sorted((ROOT / "app").rglob("*.*")):
        if file.suffix not in (".ts", ".tsx", ".js", ".jsx"):
            continue
        path = "/" + "/".join(
            x
            for x in file.parent.relative_to(ROOT / "app").parts
            if not x.startswith(("(", "@"))
        )
        source = str(file.relative_to(ROOT))
        if file.stem == "page":
            page(path, source)
        if file.stem == "route":
            for method in re.findall(
                r"export\s+(?:(?:async\s+)?function|const)\s+(GET|POST|PUT|DELETE|PATCH|OPTIONS|HEAD)\b",
                file.read_text(),
            ):
                endpoint(path, method, source)
    worker = (ROOT / "worker/index.ts").read_text()
    handlers = dict(
        re.findall(r'import \{ (handle\w+)[^}]*\} from "../(lib/[\w-]+)"', worker)
    )
    # Each top-level dispatch arm owns the statements up to the next arm.
    for block in re.split(r"(?m)^    (?=if \(url\.pathname)", worker)[1:]:
        line = block.splitlines()[0]
        routes = re.findall(r'url.pathname === "([^"]+)"', line)
        if not routes:
            continue
        if "publicPageResponse(" in block or "agentGuide(" in block:
            lib = (
                "public-pages" if "publicPageResponse(" in block else "agent-onboarding"
            )
            for route in routes:
                if not route.endswith(".txt"):
                    page(route, f"worker/index.ts + lib/{lib}.ts")
            continue
        for route in routes:
            if route == "/mcp":
                continue  # independently inventoried as JSON-RPC
            if not (route.startswith("/api/") or route == "/waitlist"):
                continue
            name = re.search(r"\b(handle\w+)\(request", block)
            if not name:
                raise ValueError("unresolved dispatch " + route)
            source = handlers[name[1]] + ".ts"
            body = (ROOT / source).read_text()
            methods = re.findall(r'(?:request\.)?method\s*[!=]==\s*"([A-Z]+)"', body)
            for allow in re.findall(r'allow: "([A-Z, ]+)"', body):
                methods.extend(allow.split(", "))
            if not methods:
                raise ValueError(source)
            for method in methods:
                endpoint(route, method, source)
    auth = (ROOT / "lib/access-auth.ts").read_text()
    for route in re.findall(r'url.pathname === "(/auth/[^"]+)"', auth):
        if route.endswith("/login"):
            page(route, "lib/access-auth.ts + lib/public-pages.ts")
        else:
            endpoint(
                route,
                "POST" if route.endswith("/logout") else "GET",
                "lib/access-auth.ts",
            )
    for file in (ROOT / "lib").glob("*.ts"):
        for route in re.findall(r'const \w+_PATH = "(/auth/[^"]+)"', file.read_text()):
            endpoint(
                route,
                "GET" if "/google/" in route else "POST",
                str(file.relative_to(ROOT)),
            )
    local = json.loads(
        subprocess.check_output(
            [
                ROOT / "node_modules/.bin/tsx",
                "-e",
                'import {AGENT_TOOLS} from "./lib/mcp"; console.log(JSON.stringify(AGENT_TOOLS))',
            ],
            cwd=ROOT,
        )
    )
    status, payload = rpc("tools/list", {})
    if status != 200 or "result" not in payload:
        raise RuntimeError(f"anonymous tools/list failed, HTTP {status}")
    remote = payload["result"]["tools"]

    def index(rows):
        return {
            x["name"]: (x["inputSchema"], x["annotations"]["readOnlyHint"])
            for x in rows
        }

    if (
        status != 200
        or index(local) != index(remote)
        or len(remote) != len(index(remote))
    ):
        raise ValueError("MCP source/live tool or schema drift")
    tools = [
        dict(
            id="tool " + name,
            name=name,
            path="/mcp",
            schema=schema,
            readOnly=read,
            source="lib/mcp.ts + anonymous /mcp tools/list",
        )
        for name, (schema, read) in sorted(index(remote).items())
    ]
    return dict(
        pages=[pages[k] for k in sorted(pages)],
        api=[api[k] for k in sorted(api)],
        tools=tools,
        elements=[],
    )


if __name__ == "__main__":
    try:
        inv = generate()
    except Cap:
        with (HERE / "IMPL-REPORT.md").open("a") as report:
            report.write(f"\n{DAY} inventory stopped at HTTP 429. Queue until reset.\n")
        raise SystemExit(2)
    publish(inv)
    print(FILE, {k: len(v) for k, v in inv.items()})
