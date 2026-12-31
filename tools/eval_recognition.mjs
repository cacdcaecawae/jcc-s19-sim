#!/usr/bin/env node
// Fixed, annotated cutoffs isolate recognition from clock detection. For a
// separate end-to-end measurement use opening_labels.mjs --measure.
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { Vision } from '../web/vision.mjs';
import { RoundGrid } from '../web/round-grid.mjs';
import { openingColors } from '../web/opening-labels.mjs';
import { readJson, groupsOf, pixelsAt, auditReferences, referencesAt } from './opening_frames.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { group: { type: 'string' } },
});
const groups = ['debug', 'recognition_holdout'].filter((s) => values.group == null || s === values.group);
if (!groups.length || positionals.length > 1)
  throw Error('用法 node tools/eval_recognition.mjs [out/audit/media] [--group debug|recognition_holdout]');
const dir = positionals[0] ?? 'out/audit/media';
const catalog = readJson('data/catalog.json');
const { clips, rounds } = readJson('data/observations.json');
const splits = groupsOf(clips, readJson('data/splits.json'));
const heroes = new Set(catalog.heroes.map((h) => h.id));
const items = new Set(catalog.items.map((h) => h.id));
const legacy = !RoundGrid.poolOpening;
if (!legacy) auditReferences(openingColors, splits, rounds);
const key = (p) => p.side + '/' + p.at;
const ratio = (n, d) => (d ? Number((n / d).toFixed(6)) : null);

// Hold bar locations fixed to isolate the descriptor from HUD detection.
// Apply brightness, mild contrast and colour offsets with a one-pixel shift.
function drift({ width, height, data }) {
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) {
    let src = Math.min(y + 1, height - 1) * width * 4;
    for (let i = y * width * 4, x = 0; x < width; x++, i += 4) {
      if (x > 1) src += 4;
      out[i] = 0.94 * data[src] + 18;
      out[i + 1] = 0.94 * data[src + 1] + 11;
      out[i + 2] = 0.94 * data[src + 2] + 6;
      out[i + 3] = 255;
    }
  }
  return { width, height, data: out };
}
function samples(file, t) {
  const image = pixelsAt(file, t);
  if (!image) return [null, null];
  const f = Vision.analyze(image, t, { labels: true, openingOnly: true });
  const noisy = drift(image);
  return [f, { ...f, bars: f.bars.map((b) => ({ ...b, keys: Vision.signatures(noisy, b) })) }];
}
function count() {
  return {
    detected: 0,
    filled: 0,
    labeled: 0,
    paired: 0,
    decided: 0,
    correct: 0,
    top1: 0,
    top3: 0,
    offered: 0,
  };
}
function add(c, id, ranked, truth, paired) {
  if (truth != null) {
    c.labeled++;
    c.paired += +paired;
    c.top1 += +(ranked[0] === truth);
    c.top3 += +ranked.includes(truth);
  }
  if (id != null) {
    c.decided++;
    c.correct += +(truth === id);
  }
}
function rates(c) {
  return {
    ...c,
    wrong: c.decided - c.correct,
    coverage: ratio(c.filled, c.detected),
    abstention: ratio(c.detected - c.filled, c.detected),
    candidate_coverage: ratio(c.offered, c.detected),
    precision: ratio(c.correct, c.decided),
    recall: ratio(c.correct, c.labeled),
    error_rate: ratio(c.decided - c.correct, c.decided),
    top1_rate: ratio(c.top1, c.labeled),
    top3_rate: ratio(c.top3, c.labeled),
  };
}
function idOf(list, name) {
  const matches = list.filter((v) => v.name === name);
  if (matches.length !== 1) throw Error('名称未唯一映射 ' + name);
  return matches[0].id;
}
function evaluate(predictions) {
  // Read labels only AFTER all predictions are frozen, including history.
  // Timed items, end times, winners and scores are never observed.
  const h = count(),
    g = count(),
    seen = new Set();
  let annotated = 0;
  for (const { clip, stage, points } of predictions) {
    const row = rounds.find((r) => r.clip === clip && r.stage === stage);
    const source = splits.get(clip);
    const tag = source.match + '/' + stage;
    if (seen.has(tag)) throw Error('重复计分 ' + tag);
    seen.add(tag);
    for (const p of points) {
      h.detected++;
      h.filled += +!!p.hero;
      h.offered += +!!p.candidates.length;
      g.detected += p.slots;
      g.filled += p.items.filter(Boolean).length;
      g.offered += p.itemCandidates.filter((list) => list?.length).length;
    }
    const request =
      row.case != null
        ? readJson('examples/observed-set.json').cases[row.case].payload.request
        : row.timed_case
          ? readJson('examples/observed-timed.json').request
          : null;
    if (!request) continue;
    annotated++;
    const matched = new Set();
    for (const side of ['board', 'opponent']) {
      for (const unit of request[side]) {
        const list = points.filter((p) => key(p) === side + '/' + unit.at);
        const p = list.length === 1 ? list[0] : null;
        if (p) matched.add(p);
        add(h, p?.hero, p?.candidates ?? [], idOf(catalog.heroes, unit.hero), !!p);
        const worn = unit.items || [];
        for (let i = 0; i < Math.max(worn.length, p?.slots ?? 0); i++) {
          add(
            g,
            p?.items[i],
            p?.itemCandidates[i] ?? [],
            worn[i] ? idOf(catalog.items, worn[i]) : null,
            i < p?.slots
          );
        }
      }
    }
    // A collision or a prefill on the wrong square is not a true positive.
    for (const p of points)
      if (!matched.has(p)) {
        add(h, p.hero, [], null, false);
        for (const id of p.items) add(g, id, [], null, false);
      }
  }
  return {
    matches: new Set(predictions.map((r) => splits.get(r.clip).match)).size,
    rounds: predictions.length,
    visible: predictions.filter((r) => r.points.length).length,
    annotated,
    heroes: rates(h),
    equipment: rates(g),
  };
}

async function run(group) {
  // Keep an independent, forward-only history for each counterfactual.
  // "past" removes the reviewed round itself, "other" the entire match.
  const checkTransfer = !legacy && group === 'debug';
  const variants = [
    ['clean', 'library', 0],
    ['drift', 'library', 1],
  ];
  if (checkTransfer)
    variants.push(
      ['preceding_only', 'past', 0],
      ['excluding_same_match', 'other', 0],
      ['excluding_same_match_drift', 'other', 1]
    );
  const predictions = variants.map(() => []);
  for (const [clip, source] of Object.entries(clips)) {
    if (splits.get(clip).group !== group) continue;
    const file = join(dir, source.file);
    const memories = predictions.map(() => []);
    const rows = rounds.filter((r) => r.clip === clip && r.start_ms < (source.exclude_tail_ms ?? Infinity));
    for (const { stage, start_ms: time } of rows.sort((a, b) => a.start_ms - b.start_ms)) {
      const pair = samples(file, time),
        cache = new Map();
      const sampled = [];
      for (const [i, frame] of pair.entries()) {
        const first = frame && RoundGrid.firstFrame(time, [frame]);
        const pooled =
          first && !legacy
            ? await RoundGrid.poolOpening(
                first,
                (t) => {
                  if (!cache.has(t)) cache.set(t, samples(file, t));
                  return cache.get(t)[i];
                },
                Vision
              )
            : first;
        sampled.push(pooled);
      }
      for (const [i, [, scope, sample]] of variants.entries()) {
        const first = sampled[sample];
        const palette = checkTransfer
          ? referencesAt(openingColors, splits, clip, time, scope, stage)
          : openingColors;
        const points = !first
          ? []
          : legacy
            ? first.bars.map((b) =>
                RoundGrid.suggestOpening(b, { ...b, items: [] }, Vision, openingColors, heroes, items)
              )
            : RoundGrid.labelFirst(first, Vision, palette, heroes, items, {
                memory: memories[i],
              });
        if (first && !legacy) RoundGrid.rememberOpening(memories[i], time, points);
        predictions[i].push({
          clip,
          stage,
          start_ms: time,
          points: points.map((p) => ({
            side: p.side,
            at: p.at,
            hero: p.hero || null,
            slots: p.slots,
            items: p.items,
            candidates: p.candidates?.map((v) => v.heroId) ?? (p.hero ? [p.hero] : []),
            itemCandidates:
              p.itemCandidates?.map((list) => list.map((v) => v.itemId)) ??
              p.items.map((id) => (id ? [id] : [])),
          })),
        });
      }
    }
  }
  return {
    ...Object.fromEntries(variants.map(([name], i) => [name, evaluate(predictions[i])])),
    starts: predictions[0].map(({ points, ...r }) => ({
      ...r,
      bars: points.length,
      suggested: points.filter((p) => p.hero).length,
      slots: points.reduce((n, p) => n + p.slots, 0),
    })),
  };
}
const report = {
  schema: 'opening-evaluation/1',
  cutoff: 'observations.start_ms',
  mode: 'unaided',
  reference: legacy ? 'legacy including H/2-1 (contaminated)' : 'debug only',
  scopes:
    'debug clean/drift may include the same reviewed opening up to its cutoff. preceding_only excludes that opening. excluding_same_match removes all clips of the source game.',
  scoring:
    'coverage/abstention over all detected slots. Precision/error over decisions in annotated openings. Top-k and recall include undetected labels. No denominator => null. Legacy offers only accepted Top-1.',
  perturbation: 'fixed HUD geometry, RGB * 0.94 + (18,11,6), offset (+1,-1) px',
};
for (const group of groups) report[group] = await run(group);
console.log(JSON.stringify(report, null, 2));
