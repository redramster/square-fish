// Packs the game into one HTML file that runs by double-click, with no server.
// Usage: npm run pack   ->   package/SquareFish.html
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
execFileSync('npx', ['vite', 'build', '--base', './'], { cwd: root, stdio: 'inherit' });

const dist = join(root, 'dist');
const assets = readdirSync(join(dist, 'assets'));
const read = (ext) => readFileSync(join(dist, 'assets', assets.find((f) => f.endsWith(ext))), 'utf8');

// Every model, sprite, sound and level file becomes a data URL keyed by its path.
const TYPES = { glb: 'model/gltf-binary', png: 'image/png', mp3: 'audio/mpeg', json: 'application/json' };
const embedded = {};
for (const dir of ['models', 'world1', 'world2', 'world3', 'world4']) {
  for (const file of readdirSync(join(dist, dir), { recursive: true })) {
    const type = TYPES[file.split('.').pop()];
    if (!type) continue;
    const data = readFileSync(join(dist, dir, file)).toString('base64');
    embedded[`${dir}/${file}`] = `data:${type};base64,${data}`;
  }
}

// A literal "</script" inside inline code would end the script element early.
const js = read('.js').replace(/<\/script/gi, '<\\/script');
// Function replacements stop "$&" and similar patterns in the code from being expanded.
const html = readFileSync(join(dist, 'index.html'), 'utf8')
  .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${read('.css')}</style>`)
  .replace(/<script type="module"[^>]*><\/script>/, '')
  .replace('</body>', () => `<script>globalThis.__SQUAREFISH_ASSETS = ${JSON.stringify(embedded)};</script>\n<script type="module">${js}</script>\n</body>`);

if (/<script[^>]+src=|<link[^>]+href=/.test(html)) throw new Error('The page still loads an external file.');

mkdirSync(join(root, 'package'), { recursive: true });
const out = join(root, 'package', 'SquareFish.html');
writeFileSync(out, html);
console.log(`${out}  ${(html.length / 1024 / 1024).toFixed(1)} MB`);
