#!/usr/bin/env node
// Local item art -> quantized descriptors only. No network and no pixel output.
import { execFileSync } from 'node:child_process';
import { readdirSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalIcons } from '../web/icons.mjs';
import { IconCatalog } from '../web/icon-catalog.mjs';
import { Vision } from '../web/vision.mjs';
import { readJson } from './opening_frames.mjs';

const allowed = new Set(readJson('data/catalog.json').items.map((v) => v.id));
const schema = 'opening-items/1';
export function validateItems(table) {
  const ids = new Set(),
    keys = new Set();
  if (
    table?.schema !== schema ||
    !Array.isArray(table.gear) ||
    !table.gear.length ||
    table.gear.length > allowed.size
  )
    throw Error('无效的装备特征库');
  return table.gear.map(({ id, key }) => {
    if (
      !allowed.has(id) ||
      ids.has(id) ||
      !Array.isArray(key) ||
      key.length !== 256 ||
      !key.every((n) => Number.isInteger(n) && Math.abs(n) <= 120) ||
      !key.some(Boolean) ||
      keys.has(key.join(','))
    )
      throw Error('未知、空白或重复的装备模板 ' + id);
    ids.add(id);
    keys.add(key.join(','));
    return { id, key };
  });
}
export function itemTemplates(directory) {
  const root = realpathSync(directory);
  const { lookup } = LocalIcons.matcher(IconCatalog);
  const files = [];
  function visit(dir, prefix) {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (f.isSymbolicLink() || f.name.startsWith('.')) continue;
      const file = join(dir, f.name),
        path = prefix + f.name;
      if (f.isDirectory()) {
        visit(file, path + '/');
        continue;
      }
      if (!f.isFile() || !/\.(png|jpg|jpeg|webp)$/i.test(f.name)) continue;
      for (const { key, rank } of lookup(path)) {
        const [kind, id] = key.split('/');
        if (kind === 'item' && allowed.has(+id)) files.push({ file, id: +id, rank });
      }
    }
  }
  visit(root, 'items/');
  const chosen = new Map();
  for (const { file, id } of files.sort((a, b) => b.rank - a.rank || a.file.localeCompare(b.file, 'en'))) {
    if (chosen.has(id) || statSync(file).size > 4 << 20) continue;
    const data = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-nostdin',
      '-protocol_whitelist',
      'file,pipe',
      '-pattern_type',
      'none',
      '-f',
      'image2',
      '-i',
      file,
      '-frames:v',
      '1',
      '-vf',
      'crop=min(iw\\,ih):min(iw\\,ih),scale=96:96:flags=area',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ]);
    if (data.length !== 96 * 96 * 4) continue;
    const key = Vision.iconKey({ data, width: 96, height: 96 });
    if (key) chosen.set(id, { id, key });
  }
  const table = { schema, gear: [...chosen.values()].sort((a, b) => a.id - b.id) };
  validateItems(table);
  return table;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3)
    throw Error('用法 node tools/item_templates.mjs 本机装备目录 > out/items.json');
  console.log(JSON.stringify(itemTemplates(process.argv[2])));
}
