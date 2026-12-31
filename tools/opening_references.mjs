// Rebuild reviewed individual descriptors without publishing private lineup
// files, board locations, or crops. These receipts are build-time checks.
// The browser and the predictor have no access to the selection hashes.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Vision } from '../web/vision.mjs';
import { RoundGrid } from '../web/round-grid.mjs';
import { auditReferences, openingAt, pixelsAt } from './opening_frames.mjs';

export function receipt(source, kind, { key, star }) {
  const { match, clip, stage, time } = source;
  const data = JSON.stringify([match, clip, stage, time, kind, star ?? 0, key]);
  return createHash('sha256').update(data).digest('hex');
}

// Callers must validate all sources as a batch before any decode. A source
// is one pre-combat frame and its continuous, backwards-only observations.
export async function referenceFrame(file, time, start, read = openingAt) {
  const bounded = (t) => (t < start - 1000 || t > time || t < 0 ? null : read(file, t));
  if (!Number.isSafeInteger(time) || !Number.isSafeInteger(start) || time > start || time < start - 1000)
    throw Error('非战前参考时刻');
  const first = await bounded(time);
  if (first?.time !== time) throw Error('参考画面不可用');
  return RoundGrid.poolOpening(first, bounded, Vision);
}

export function* features({ bars }) {
  for (const b of bars) {
    if (!b.at || !(b.fill > 0.65 && b.fill <= 1) || ![1, 2, 3].includes(b.star)) continue;
    if (bars.filter((p) => p.side === b.side && p.at === b.at).length !== 1) continue;
    if (b.keys?.unit?.length === 304) yield ['unit', { star: b.star, key: b.keys.unit }];
    for (const key of b.keys?.gear ?? []) if (key?.length === 256) yield ['gear', { key }];
  }
}

// Some components are clearly visible in the preparation inventory or
// anvil even when the board is hidden. Only the specified icon interiors
// are measured. The menu geometry does not go into the runtime palette.
function* inventory(image, boxes) {
  for (const [x, y, width] of boxes) {
    const key = Vision.spatial(image, x, y, width);
    if (!key) throw Error('装备取样为空或越界');
    yield ['gear', { key }];
  }
}

export async function rebuildReferences(
  manifest,
  { dir, clips, rounds, groups, heroes, items, read, pixels = pixelsAt }
) {
  if (manifest.schema !== 'debug-exemplars/1') throw Error('未知的调试参考版本');
  const sources = manifest.sources.map(({ match, clip, stage, time }) => ({ match, clip, stage, time }));
  const palette = { sources, unit: [], gear: [] };
  auditReferences(palette, groups, rounds);
  for (const { icons } of manifest.sources) {
    if (icons === undefined) continue;
    if (
      !Array.isArray(icons) ||
      !icons.length ||
      icons.some(
        (box) =>
          !Array.isArray(box) ||
          box.length !== 3 ||
          !box.every(Number.isFinite) ||
          box[0] < 0 ||
          box[1] < 0 ||
          box[2] < 12 ||
          box[2] > 96
      )
    )
      throw Error('无效的装备取样范围');
  }
  const pending = new Map();
  for (const [kind, catalog] of Object.entries({ unit: heroes, gear: items })) {
    const allowed = new Set(catalog.map((v) => v.id));
    for (const [digest, id] of manifest[kind]) {
      if (!/^[a-f0-9]{64}$/.test(digest) || !allowed.has(id) || pending.has(digest))
        throw Error('无效或重复的参考摘要 ' + kind);
      pending.set(digest, { kind, id });
    }
  }
  const used = new Set();
  for (const [ref, source] of sources.entries()) {
    const { clip, stage, time } = source;
    const row = rounds.find((r) => r.clip === clip && r.stage === stage);
    const file = join(dir, clips[clip].file);
    const boxes = manifest.sources[ref].icons;
    const candidates = boxes
      ? inventory(await pixels(file, time), boxes)
      : features(await referenceFrame(file, time, row.start_ms, read));
    let found = 0;
    for (const [kind, feature] of candidates) {
      const digest = receipt(source, kind, feature);
      if (used.has(digest)) throw Error('同一参考特征对应多项 ' + clip + '/' + stage);
      const entry = pending.get(digest);
      if (!entry) continue;
      if (entry.kind !== kind) throw Error('参考类型与摘要不符');
      palette[kind].push({ id: entry.id, ref, ...feature });
      pending.delete(digest);
      used.add(digest);
      found++;
    }
    if (!found || (boxes && found !== boxes.length))
      throw Error('未匹配已审核的参考特征 ' + clip + '/' + stage);
  }
  if (pending.size) throw Error('参考摘要与本机解码不符，请重新核对 ' + pending.size + ' 项');
  return palette;
}
