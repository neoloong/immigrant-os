import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const root = fileURLToPath(new URL('../', import.meta.url));
const assetPath = path.join(root, '.sites-runtime/mobile-assets');
await mkdir(assetPath, { recursive: true });
// Large assets use the outlined logo (assets/logo-outline.svg): the same
// artwork as public/favicon.svg with the serif "i" converted to a path, so the
// glyph cannot drift with the serif font of the rendering host. The web keeps
// the verbatim text artwork in public/favicon.svg.
// The canvas is enlarged without changing the viewBox or the artwork so the
// official asset generator rasterizes at full resolution instead of upscaling.
const sourceLogo = path.join(root, 'assets/logo-outline.svg');
const outline = await readFile(sourceLogo, 'utf8');
const atSize = (size) => outline.replace(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">',
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${size}" height="${size}">`,
);
await writeFile(path.join(assetPath, 'logo.svg'), atSize(1024));

// Web PNG fallbacks for the same brand mark, so the raster icons match the
// restored favicon instead of an older logo.
const webIcons = [
  { file: 'favicon-16x16.png', size: 16 },
  { file: 'favicon-32x32.png', size: 32 },
  { file: 'apple-touch-icon.png', size: 180 },
  { file: 'icon-192.png', size: 192 },
  { file: 'icon-512.png', size: 512 },
];
for (const icon of webIcons) {
  await sharp(Buffer.from(atSize(icon.size))).png().toFile(path.join(root, 'public', icon.file));
}

// Explicit platform flags prevent PWA manifest or web asset mutations.
// The asset path must stay relative to the project root: the generator joins
// it onto the working directory, so an absolute path would resolve to a
// directory that does not exist.
const result = spawnSync('capacitor-assets', [
  'generate', '--assetPath', path.relative(root, assetPath), '--ios', '--android',
  '--iconBackgroundColor', '#174f3e',
  '--iconBackgroundColorDark', '#174f3e',
  '--splashBackgroundColor', '#174f3e',
  '--splashBackgroundColorDark', '#174f3e',
], { cwd: root, stdio: 'inherit' });
if (result.error) {
  console.error('Mobile asset generation could not start. Run npm run app:install-tooling first.');
  console.error(result.error.message);
}
process.exit(result.status ?? 1);
