// Regenerate public/og-image.png (1200x630) from the existing outlined logo and
// the site name. No new artwork: run `node scripts/generate-og-image.mjs`.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const outline = await readFile(new URL('../assets/logo-outline.svg', import.meta.url), 'utf8');
const mark = outline.replace(/<svg[^>]*>/, '').replace('</svg>', '');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<rect width="1200" height="630" fill="#ffffff"/>
<g transform="translate(480 115) scale(7.5)">${mark}</g>
<text x="600" y="485" text-anchor="middle" font-family="Helvetica Neue, Arial, sans-serif" font-size="96" font-weight="700" letter-spacing="-2" fill="#17231f">Immigrant OS</text>
</svg>`;
const out = fileURLToPath(new URL('../public/og-image.png', import.meta.url));
const info = await sharp(Buffer.from(svg)).flatten({ background: '#ffffff' }).png().toFile(out);
console.log(JSON.stringify({ file: 'public/og-image.png', width: info.width, height: info.height, bytes: info.size }));
