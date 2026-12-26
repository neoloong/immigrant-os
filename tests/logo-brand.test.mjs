import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

const ctx = { waitUntil() {}, passThroughOnException() {} };
const GREEN_RGB = [0x17, 0x4f, 0x3e];
const FAVICON_MD5 = "61de5df8f361483ee2e74548a86b302d";
const FAVICON_SOURCE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#174f3e"/><text x="16" y="24" text-anchor="middle" font-family="serif" font-size="26" fill="white">i</text></svg>';

const read = (relative) => readFile(new URL(`../${relative}`, import.meta.url));
const readText = async (relative) => (await read(relative)).toString("utf8");

// Minimal PNG reader (no extra dependency): enough to sample the generated
// icon pixels and lock the restored brand colours.
function decodePng(buffer) {
  assert.equal(buffer.toString("hex", 0, 8), "89504e470d0a1a0a", "png signature");
  let offset = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  assert.equal(bitDepth, 8, "8-bit png");
  assert.equal(interlace, 0, "non-interlaced png");
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  assert.ok(channels, "known colour type");
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const line = raw.subarray(pos, pos + stride);
    pos += stride;
    const current = out.subarray(y * stride, (y + 1) * stride);
    const previous = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? current[x - channels] : 0;
      const b = previous ? previous[x] : 0;
      const c = previous && x >= channels ? previous[x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      current[x] = value & 0xff;
    }
  }
  return { width, height, channels, data: out };
}

function sample(png, x, y) {
  const i = (y * png.width + x) * png.channels;
  return [png.data[i], png.data[i + 1], png.data[i + 2], png.channels > 3 ? png.data[i + 3] : 255];
}

const isGreen = (p) => Math.abs(p[0] - GREEN_RGB[0]) <= 8 && Math.abs(p[1] - GREEN_RGB[1]) <= 8 && Math.abs(p[2] - GREEN_RGB[2]) <= 8;
const isWhite = (p) => p[0] > 200 && p[1] > 200 && p[2] > 200;

function inkBox(png) {
  let minX = png.width, maxX = -1, minY = png.height, maxY = -1, white = 0, green = 0;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const p = sample(png, x, y);
      if (isGreen(p)) green++;
      else if (isWhite(p)) {
        white++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, maxX, minY, maxY, white, green };
}

test("the restored brand favicon is the verbatim green 'i' artwork", async (t) => {
  const favicon = await readText("public/favicon.svg");

  await t.test("public/favicon.svg is byte-for-byte the agreed source", () => {
    assert.equal(createHash("md5").update(favicon).digest("hex"), FAVICON_MD5);
    assert.equal(favicon.length, 215);
    assert.equal(favicon, FAVICON_SOURCE);
    // The artwork keeps its colours and geometry; nothing from the J3 badge.
    assert.match(favicon, /<rect width="32" height="32" rx="8" fill="#174f3e"\/>/);
    assert.match(favicon, /<text x="16" y="24" text-anchor="middle" font-family="serif" font-size="26" fill="white">i<\/text>/);
    assert.doesNotMatch(favicon, /#18275C|#D9B45C|#121E49/);
  });

  await t.test("the Worker fallback constant matches the file byte for byte", async () => {
    const boundary = await readText("lib/http-boundary.ts");
    const match = boundary.match(/const FAVICON_SVG = `([\s\S]*?)`;/);
    assert.ok(match, "FAVICON_SVG constant");
    assert.equal(match[1], favicon);
  });

  await t.test("GET /favicon.ico and /favicon.svg serve those exact bytes", async () => {
    const DB = sqliteD1();
    for (const file of (await readdir(new URL("../drizzle/", import.meta.url))).filter((s) => s.endsWith(".sql")).sort()) {
      DB.exec(await readFile(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
    }
    t.after(() => DB.close());
    const env = { DB, BUCKET: {}, ASSETS: { fetch: () => new Response("", { status: 404 }) } };
    for (const path of ["/favicon.ico", "/favicon.svg"]) {
      const response = await worker.fetch(new Request(`https://immigrantos.com${path}`), env, ctx);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get("content-type"), "image/svg+xml", path);
      const body = Buffer.from(await response.arrayBuffer());
      assert.equal(body.length, favicon.length, path);
      assert.equal(body.toString("utf8"), favicon, `${path} must match public/favicon.svg byte for byte`);
    }
  });
});

test("the brand mark no longer wraps the logo in a navy box", async (t) => {
  const globals = await readText("app/globals.css");
  const pages = await readText("lib/public-pages.ts");

  for (const [name, source] of [["app/globals.css", globals], ["lib/public-pages.ts", pages]]) {
    await t.test(`${name} keeps the mark size and drops the navy background`, () => {
      const rule = source.match(/\.brand-mark\{[^}]*\}/);
      assert.ok(rule, ".brand-mark rule");
      assert.doesNotMatch(rule[0], /background/i, `${name} must not paint a brand-mark background`);
      assert.doesNotMatch(rule[0], /#18275C|#121E49|#D9B45C/);
      assert.match(rule[0], /width:\d+px/);
      assert.match(rule[0], /height:\d+px/);
      assert.match(rule[0], /border-radius:\d+px/);
      const image = source.match(/\.brand-mark img\{[^}]*\}/);
      assert.ok(image, `${name} .brand-mark img rule`);
      assert.match(image[0], /width:100%/);
      assert.match(image[0], /height:100%/);
    });
  }

  await t.test("both headers still show the favicon image", async () => {
    const page = await readText("app/page.tsx");
    assert.match(page, /<span className="brand-mark" aria-hidden="true"><img src="\/favicon\.svg" alt="" \/><\/span>/);
    assert.match(pages, /<span class="brand-mark" aria-hidden="true"><img src="\/favicon\.svg" alt=""><\/span>/);
  });
});

test("the large-asset outline logo and the native assets are the green 'i'", async (t) => {
  await t.test("assets/logo-outline.svg carries the glyph as a path", async () => {
    const outline = await readText("assets/logo-outline.svg");
    assert.match(outline, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 32 32">/);
    assert.match(outline, /<rect width="32" height="32" rx="8" fill="#174f3e"\/>/);
    assert.match(outline, /<path d="M[\d.]+/);
    assert.doesNotMatch(outline, /<text/);
    assert.doesNotMatch(outline, /#18275C|#D9B45C/);
  });

  await t.test("the asset generator reads the outline logo and the green background", async () => {
    const script = await readText("scripts/mobile-assets.mjs");
    assert.match(script, /assets\/logo-outline\.svg/);
    assert.match(script, /--iconBackgroundColor', '#174f3e'/);
    assert.match(script, /--iconBackgroundColorDark', '#174f3e'/);
    assert.match(script, /--splashBackgroundColor', '#174f3e'/);
    assert.match(script, /--splashBackgroundColorDark', '#174f3e'/);
    assert.doesNotMatch(script, /#18275C/);
    const background = await readText("android/app/src/main/res/values/ic_launcher_background.xml");
    assert.match(background, /<color name="ic_launcher_background">#174f3e<\/color>/);
    assert.doesNotMatch(background, /#18275C/);
  });

  await t.test("the 1024px iOS AppIcon is a green square with a centred white glyph", async () => {
    const png = decodePng(await read("ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png"));
    assert.equal(png.width, 1024);
    assert.equal(png.height, 1024);
    // The generator flattens the artwork onto the icon background, so the
    // corner is the same green as the plate.
    assert.ok(isGreen(sample(png, 0, 0)), "corner is the brand green");
    assert.ok(isGreen(sample(png, 512, 0)), "top edge is the brand green");
    assert.ok(isGreen(sample(png, 0, 512)), "left edge is the brand green");
    const box = inkBox(png);
    assert.ok(box.white > 1000, `the glyph is present (${box.white} white pixels)`);
    assert.ok(box.green > png.width * png.height * 0.8, "the plate is the brand green");
    const centre = (box.minX + box.maxX) / 2;
    assert.ok(Math.abs(centre - 512) < 24, `the glyph is horizontally centred (${centre})`);
  });

  await t.test("the web raster icons carry the same green 'i'", async () => {
    for (const file of ["public/icon-192.png", "public/icon-512.png", "public/apple-touch-icon.png", "public/favicon-32x32.png", "public/favicon-16x16.png"]) {
      const png = decodePng(await read(file));
      const box = inkBox(png);
      assert.ok(box.green > 0, `${file} has the brand green`);
      assert.ok(box.white > 0, `${file} has the white glyph`);
    }
  });

  await t.test("the iOS build number is 5 and the marketing version is unchanged", async () => {
    const pbxproj = await readText("ios/App/App.xcodeproj/project.pbxproj");
    assert.equal((pbxproj.match(/CURRENT_PROJECT_VERSION = 5;/g) ?? []).length, 2);
    assert.equal((pbxproj.match(/CURRENT_PROJECT_VERSION = 4;/g) ?? []).length, 0);
    assert.equal((pbxproj.match(/MARKETING_VERSION = 1.1;/g) ?? []).length, 2);
  });
});
