import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import worker from "../dist/server/index.js";
import { accessFixture } from "./helpers/access.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

const ctx = { waitUntil() {}, passThroughOnException() {} };
const envFor = (t) => ({ ...accessFixture(t).env, DB: sqliteD1(), AUTH_MODE: "session", SESSION_SECRET: "landing-metadata-".repeat(4), AGENT_MCP_ENABLED: "true", BUCKET: {},
  ASSETS: { fetch: () => new Response("Not found", { status: 404 }) } });
const get = async (env, path) => (await worker.fetch(new Request(`https://immigrantos.com${path}`), env, ctx)).text();
const meta = (html, name) => html.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)">`))?.[1];

test("landing HTML carries factual JSON-LD and social image metadata without executable scripts", async (t) => {
  const html = await get(envFor(t), "/");
  const head = html.slice(0, html.indexOf("</head>"));
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  assert.ok(head.includes('<script type="application/ld+json">'));
  const data = JSON.parse(scripts[0][1]);
  // Exact match, so an invented rating, count or price tier fails here.
  assert.deepEqual(data, {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: "Immigrant OS",
    url: "https://immigrantos.com",
    description: meta(html, "description"),
    applicationCategory: "UtilitiesApplication",
    operatingSystem: "Web",
    image: "https://immigrantos.com/og-image.png",
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  });
  assert.equal(meta(head, "og:title"), html.match(/<title>([^<]*)<\/title>/)[1]);
  assert.equal(meta(head, "og:description"), meta(head, "description"));
  assert.equal(meta(head, "og:image"), "https://immigrantos.com/og-image.png");
  assert.equal(meta(head, "og:image:width"), "1200");
  assert.equal(meta(head, "og:image:height"), "630");
  assert.equal(meta(head, "twitter:card"), "summary_large_image");
  assert.equal(meta(head, "twitter:image"), "https://immigrantos.com/og-image.png");
});

test("the metadata stays on the landing page only", async (t) => {
  const env = envFor(t);
  for (const path of ["/privacy", "/support", "/delete-account", "/agents", "/llms.txt"]) {
    assert.doesNotMatch(await get(env, path), /og:image|twitter:card|application\/ld\+json/, path);
  }
});

test("og-image.png is a 1200x630 PNG", async () => {
  const png = await readFile(new URL("../public/og-image.png", import.meta.url));
  assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
});
