// Build a self-contained file that opens directly from disk, without a server.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function bundledPortraitsJson(catalog, noArt = false) {
  if (noArt) return '[]';
  const pairs = catalog.heroes.map(({ id, key }) => {
    const bytes = readFileSync(new URL(`../web/portraits/${key}.png`, import.meta.url));
    return [id, 'data:image/png;base64,' + bytes.toString('base64')];
  });
  return JSON.stringify(pairs);
}

export function buildGridConverter(demo, { noArt = false } = {}) {
  const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const catalog = JSON.parse(read('data/catalog.json'));
  const labels = {
    heroes: catalog.heroes.map(({ id, name }) => [id, name]),
    items: catalog.items.map(({ id }) => id),
  };
  // Only an explicit build-time demo may be bundled with a distributable file.
  if (demo) labels.demo = demo.toString('base64');
  const modules = [
    'icon-catalog.mjs',
    'icons.mjs',
    'icon-picker.mjs',
    'vision.mjs',
    'opening-labels.mjs',
    'opening-choices.mjs',
    'round-example.mjs',
    'round-grid.mjs',
    'round-data.mjs',
    'grid-video.mjs',
    'grid-portraits.mjs',
    'grid-animation.mjs',
    'grid-gif.mjs',
    'grid-converter.js',
  ];
  return read('web/grid-converter.html')
    .replace('/*__THEME__*/', () => read('web/grid-converter.css') + '\n' + read('web/icon-picker.css') + '\n' + read('web/opening-choices.css'))
    .replace('/*__CATALOG__*/', () => JSON.stringify(labels).replaceAll('<', '\\u003c'))
    .replace('/*__PORTRAITS__*/', () => bundledPortraitsJson(catalog, noArt))
    .replace('/*__MODULES__*/', () => modules.map((name) => read('web/' + name)).join('\n'));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  let out = null,
    sample = null,
    noArt = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--no-art') noArt = true;
    else if (arg === '--demo') {
      sample = args[++i];
      if (!sample?.endsWith('.mp4'))
        throw Error('用法为 node tools/build_grid_converter.mjs [生成页面.html] [--demo 示例.mp4] [--no-art]');
    } else if (arg.startsWith('-') || out !== null) {
      throw Error('用法为 node tools/build_grid_converter.mjs [生成页面.html] [--demo 示例.mp4] [--no-art]');
    } else {
      out = arg;
    }
  }
  const path = resolve(out || 'out/grid/index.html');
  if (!/\.html?$/i.test(path)) throw Error('输出文件应为 HTML 页面。');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildGridConverter(sample ? readFileSync(sample) : null, { noArt }));
  console.log(path);
}
