// Reproduce store artwork from the existing approved vector identity; no UI mockups.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
const dest = new URL('../docs/store/assets/', import.meta.url);
await mkdir(dest, { recursive: true });
const source = await readFile(new URL('../public/favicon.svg', import.meta.url), 'utf8');
const paths = source.replace(/<svg[^>]*>/, '').replace('</svg>', '');
const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 24 24"><rect width="24" height="24" fill="#f8f9f6"/>${paths}</svg>`;
await sharp(Buffer.from(icon)).ensureAlpha().png().toFile(fileURLToPath(new URL('play-icon-512.png', dest)));
const graphic = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="500" viewBox="0 0 1024 500">
<rect width="1024" height="500" fill="#f8f9f6"/>
<g transform="translate(100 148) scale(8.5)">${paths}</g>
<text x="350" y="235" font-family="Arial, sans-serif" font-size="60" font-weight="700" fill="#173247">Immigrant OS</text>
<text x="353" y="292" font-family="Arial, sans-serif" font-size="26" fill="#365466">Dates. Documents. Your records.</text>
</svg>`;
await writeFile(new URL('play-feature.svg', dest), graphic);
await sharp(Buffer.from(graphic)).flatten({ background: '#f8f9f6' }).removeAlpha().png().toFile(fileURLToPath(new URL('play-feature-1024x500.png', dest)));
for (const name of ['play-icon-512.png', 'play-feature-1024x500.png']) {
 const m = await sharp(fileURLToPath(new URL(name, dest))).metadata();
 console.log(JSON.stringify({ name, width: m.width, height: m.height, channels: m.channels, format: m.format }));
}
