// Optional local exchange. Neither model input nor output is allowed to carry
// other rounds' labels, score rows, event times or a path to a recording.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vision } from '../web/vision.mjs';
import { readJson } from './opening_frames.mjs';

const schema = 'opening-candidates/1';
const catalog = readJson('data/catalog.json');
const heroes = new Set(catalog.heroes.map((h) => h.id)),
  items = new Set(catalog.items.map((e) => e.id));
const requireValid = (ok) => {
  if (!ok) throw Error(schema + ' 候选格式或首帧不匹配');
};
function fields(obj, allowed) {
  requireValid(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).every((key) => allowed.includes(key))
  );
}
function choices(list, name, allowed) {
  const seen = new Set();
  requireValid(Array.isArray(list) && list.length <= 3);
  return list.map((entry) => {
    fields(entry, [name, 'score']);
    const id = entry[name],
      score = entry.score;
    requireValid(allowed.has(id) && !seen.has(id) && Number.isFinite(score) && score >= 0 && score <= 1);
    seen.add(id);
    return { [name]: id, score };
  });
}
export function readCandidates(file) {
  const info = statSync(file);
  requireValid(info.isFile() && info.size <= 4 << 20);
  const input = JSON.parse(readFileSync(file, 'utf8'));
  fields(input, ['schema', 'rounds']);
  requireValid(input.schema === schema && Array.isArray(input.rounds) && input.rounds.length <= 300);
  const rows = new Map();
  for (const r of input.rounds) {
    fields(r, ['start_ms', 'source_ms', 'opening_id', 'bars']);
    requireValid(
      Number.isSafeInteger(r.start_ms) &&
        r.start_ms >= 0 &&
        r.source_ms === r.start_ms &&
        !rows.has(r.start_ms) &&
        /^[0-9a-f]{64}$/.test(r.opening_id) &&
        Array.isArray(r.bars) &&
        r.bars.length > 0 &&
        r.bars.length <= 56
    );
    for (const b of r.bars) {
      fields(b, [
        'instance',
        'side',
        'at',
        'star',
        'slots',
        'unit_crop',
        'item_crops',
        'candidates',
        'itemCandidates',
      ]);
      requireValid(Array.isArray(b.itemCandidates) && b.itemCandidates.length === b.slots && b.slots <= 3);
      b.candidates = choices(b.candidates, 'heroId', heroes);
      b.itemCandidates = b.itemCandidates.map((list) => choices(list, 'itemId', items));
    }
    rows.set(r.start_ms, r);
  }
  return rows;
}
export function outputDirectory(path) {
  const root = fileURLToPath(new URL('../out', import.meta.url));
  const rel = relative(root, resolve(path));
  if (!rel || rel === '..' || rel.startsWith('..' + sep)) throw Error('裁图仅允许写入仓库 out/ 的子目录');
  let dir = root;
  for (const part of ['', ...rel.split(sep)]) {
    dir = join(dir, part);
    if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 });
    if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir) throw Error('裁图目录不能经过符号链接');
  }
  return dir;
}

function crop(image, region, margin) {
  const { width, height, data } = image;
  const x = Math.max(0, Math.floor(region.x - region.width / 2 - margin));
  const y = Math.max(0, Math.floor(region.y - region.height / 2 - margin));
  const w = Math.min(width - x, Math.ceil(region.width + 2 * margin));
  const h = Math.min(height - y, Math.ceil(region.height + 2 * margin));
  requireValid(w > 0 && h > 0);
  const bytes = Buffer.alloc(w * h * 4);
  for (let j = 0; j < h; j++) {
    const start = 4 * ((y + j) * width + x);
    bytes.set(data.subarray(start, start + 4 * w), j * 4 * w);
  }
  return { bytes, size: w + 'x' + h };
}
function writePng(dir, name, { bytes, size }) {
  const png = execFileSync(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-protocol_whitelist',
      'pipe',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      size,
      '-i',
      'pipe:0',
      '-an',
      '-frames:v',
      '1',
      '-f',
      'image2pipe',
      '-c:v',
      'png',
      'pipe:1',
    ],
    { input: bytes }
  );
  writeFileSync(join(dir, name), png, { flag: 'wx', mode: 0o600 });
  return name;
}

// Bind the reply to this exact ordered set of opening crops, without hashing
// the rest of the file. A different tail must not change an opening id.
export function openingExchange({ dump, candidates, pixels }) {
  const input = candidates ? readCandidates(candidates) : new Map();
  const dir = dump && outputDirectory(dump);
  const manifest = { schema, rounds: [] };
  function onOpening(first) {
    const t = first.time,
      from = input.get(t);
    if (!dir && !from) return;
    const img = pixels(t);
    requireValid(img && img.width === first.width && img.height === first.height);
    const digest = createHash('sha256').update(JSON.stringify([t, first.width, first.height]));
    const bars = first.bars.map((b, i) => {
      const instance = i + 1;
      const id = { instance, side: b.side, at: b.at ?? null, star: b.star, slots: b.slots };
      digest.update(JSON.stringify(id));
      const regions = Vision.regions(b);
      function emit(suffix, region, padding) {
        const part = crop(img, region, padding);
        digest.update(part.size).update(part.bytes);
        return dir && writePng(dir, t + '-' + instance + '-' + suffix + '.png', part);
      }
      return {
        ...id,
        unit_crop: emit('unit', regions.unit, Math.round(b.width * 0.12)),
        item_crops: regions.gear.map((r, j) => emit('item-' + (j + 1), r, 1)),
        candidates: [],
        itemCandidates: regions.gear.map(() => []),
      };
    });
    const opening_id = digest.digest('hex');
    if (dir) manifest.rounds.push({ start_ms: t, source_ms: t, opening_id, bars });
    if (!from) return;
    requireValid(from.opening_id === opening_id && from.bars.length === bars.length);
    input.delete(t);
    return from.bars.map((b, i) => {
      requireValid(['instance', 'side', 'at', 'star', 'slots'].every((k) => b[k] === bars[i][k]));
      return { candidates: b.candidates, itemCandidates: b.itemCandidates };
    });
  }
  function finish() {
    requireValid(!input.size);
    if (dir)
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o600,
      });
  }
  return { onOpening, finish };
}
