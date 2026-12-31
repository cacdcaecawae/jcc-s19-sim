#!/usr/bin/env node
// Build a small reference palette from reviewed opening pictures only.
// Usage: node tools/opening_labels.mjs out/audit/media > web/opening-labels.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Vision } from '../web/vision.mjs';
import { RoundGrid } from '../web/round-grid.mjs';

import { pixelsAt, openingAt, groupsOf, auditReferences, referencesAt } from './opening_frames.mjs';
import { rebuildReferences, referenceFrame } from './opening_references.mjs';
import { openingPanels } from './opening_panels.mjs';
import { validateItems } from './item_templates.mjs';

const dir = process.argv[2];
assert(dir, 'please supply the directory containing the reviewed local recordings');
const read = (name) => JSON.parse(readFileSync(new URL('../' + name, import.meta.url)));
const { heroes, items } = read('data/catalog.json');
const { clips, rounds } = read('data/observations.json');
function picture(file, time) {
  const pixels = pixelsAt(file, time);
  return pixels && Vision.analyze(pixels, time, { labels: true });
}

function scanFile(file, seconds) {
  const cli = fileURLToPath(new URL('./analyze_recording.mjs', import.meta.url));
  return JSON.parse(
    execFileSync(process.execPath, [cli, file, '--seconds', String(seconds), '--fps', '2', '--frames'], {
      maxBuffer: 24 << 20,
    })
  );
}

// One small, reproducible example for the grid tutorial. It retains only
// detections and reviewed opening ids, never source pixels or a prediction.
if (process.argv[3] === '--example') {
  const file = join(dir, clips.H.file);
  const report = scanFile(file, 88);
  const coarse = report.rounds.find((r) => r.stage === '2-1');
  const bounds = await RoundGrid.refineBounds(report.frames, coarse, (t) => picture(file, t));
  const { start, end, stage, duration_ms, outcome, damage } = bounds.round;
  assert.ok(end && start && duration_ms > 0);
  bounds.extra.push(picture(file, start));
  const motion = await RoundGrid.alignedMotion(report.frames, bounds, null, report.fps, (t) =>
    picture(file, t)
  );
  assert.equal(motion.first.bars.length, 5);
  // Keep the historical tutorial's observation schema (no post-start mana).
  for (const sample of motion.samples) for (const bar of sample.bars) delete bar.mana_fill;
  const reviewed = read('examples/observed-timed.json');
  // The previously reviewed portrait mappings are only for the score table.
  // Require both the photographed scores and the corresponding starter slots.
  assert.deepEqual(
    damage,
    reviewed.actual.units.map((u) => u.damage)
  );
  assert.equal(outcome, reviewed.actual.outcome);
  const scores = reviewed.actual.units.map(({ actor }) => {
    const { hero, at } = reviewed.request.board[actor];
    return { side: 'board', at, hero: heroes.find((h) => h.name === hero).id };
  });
  motion.first.reviewed = motion.first.bars.map((b) => {
    delete b.keys;
    const [unit] = reviewed.request[b.side].filter((u) => u.at === b.at);
    assert.equal(unit.star ?? reviewed.request.star, b.star);
    assert(!unit.items?.length);
    return { side: b.side, at: b.at, hero: heroes.find((h) => h.name === unit.hero).id };
  });
  console.log('// Reviewed H 2-1, sampled at 2 Hz. Rebuild with tools/opening_labels.mjs --example.');
  console.log(
    '// Historical tutorial only. Reviewed opening ids, no appearance keys. Never used for recognition.'
  );
  console.log('export const roundExample = {');
  console.log('  first: ' + JSON.stringify(motion.first) + ',');
  console.log('  step: ' + motion.step + ',');
  console.log('  samples: [');
  for (const sample of motion.samples) console.log('    ' + JSON.stringify(sample) + ',');
  console.log('  ],');
  console.log(
    '  result: ' + JSON.stringify({ stage, start, end, duration_ms, outcome, damage, scores }) + ','
  );
  console.log('};');
} else if (process.argv[3] === '--measure') {
  // Counts are coverage, not recognition accuracy. No manual lineup, score or
  // winner is supplied in this branch. Process the raw media from scratch.
  const { openingColors } = await import('../web/opening-labels.mjs');
  const heroIds = new Set(heroes.map((h) => h.id)),
    gearIds = new Set(items.map((e) => e.id));
  const results = [];
  const groups = groupsOf(clips, read('data/splits.json'));
  const { values } = parseArgs({
    args: process.argv.slice(4),
    options: { group: { type: 'string' }, scope: { type: 'string', default: 'library' } },
  });
  const selected = ['debug', 'recognition_holdout'].filter(
    (name) => values.group == null || name === values.group
  );
  assert(
    selected.length && ['library', 'past', 'other'].includes(values.scope),
    'expected --group debug|recognition_holdout and --scope library|past|other'
  );
  const files = Object.entries(clips).filter(([clip]) => selected.includes(groups.get(clip).group));
  auditReferences(openingColors, groups, rounds);
  for (const [clip, source] of files) {
    const file = join(dir, source.file);
    const report = scanFile(file, source.seconds);
    const memory = [];
    for (const r of report.rounds.filter((r) => r.start < (source.exclude_tail_ms ?? Infinity))) {
      const result = { clip, stage: r.stage, ready: false };
      results.push(result);
      const bounds = await RoundGrid.refineBounds(report.frames, { start: r.start, flags: r.flags }, (t) =>
        openingAt(file, t)
      );
      if (!bounds) {
        result.skip = r.flags.includes('scouting') ? 'scouting' : 'hidden_start';
        continue;
      }
      const time = bounds.round.start;
      result.start_ms = time;
      const sample = openingAt(file, time);
      const first =
        sample &&
        (await RoundGrid.poolOpening(
          RoundGrid.firstFrame(time, [sample]),
          (t) => openingAt(file, t),
          Vision
        ));
      if (!first) {
        result.skip = 'incomplete_first_frame';
        continue;
      }
      const palette = referencesAt(openingColors, groups, clip, time, values.scope, first.stage);
      const points = RoundGrid.labelFirst(first, Vision, palette, heroIds, gearIds, { memory });
      RoundGrid.rememberOpening(memory, time, points);
      result.candidates = points.filter((p) => p.candidates.length).length;
      result.slots = points.reduce((n, p) => n + p.slots, 0);
      result.gear = points.reduce((n, p) => n + p.items.filter(Boolean).length, 0);
      result.bars = points.length;
      result.positions = points.filter((p) => p.at).length;
      result.suggested = points.filter((p) => p.hero).length;
      if (first.gaps?.length) result.possible_missing = first.gaps.length;
      if (!first.gaps?.length && !RoundGrid.missing(points) && RoundGrid.activeStage(first.stage)) {
        const req = RoundGrid.requestOf(points, { round: first.stage, seed: 0, profile: 'jcc-19.4' });
        const binary = fileURLToPath(new URL('../target/release/jcc-s19-sim', import.meta.url));
        const prediction = JSON.parse(
          execFileSync(binary, ['replay', '-'], {
            input: JSON.stringify(req),
            maxBuffer: 16 << 20,
          })
        );
        result.ready = true;
        result.prediction = { outcome: prediction.outcome, duration_ms: prediction.duration_ms };
      }
    }
  }
  const sum = (key, rows = results) => rows.reduce((n, row) => n + (row[key] ?? 0), 0);
  const by_split = {};
  for (const group of selected) {
    const rows = results.filter((r) => groups.get(r.clip).group === group);
    by_split[group] = {
      rounds: rows.length,
      bars: sum('bars', rows),
      suggested: sum('suggested', rows),
      ready: sum('ready', rows),
      slots: sum('slots', rows),
      gear: sum('gear', rows),
    };
  }
  console.log(
    JSON.stringify(
      {
        clips: files.length,
        scope: values.scope,
        rounds: results.length,
        visible: results.filter((r) => r.bars).length,
        ready: sum('ready'),
        bars: sum('bars'),
        positions: sum('positions'),
        suggested: sum('suggested'),
        candidates: sum('candidates'),
        slots: sum('slots'),
        gear: sum('gear'),
        by_split,
        results,
      },
      null,
      2
    )
  );
} else {
  const fromIcons = process.argv[3] === '--icons';
  assert(
    process.argv.length === (fromIcons ? 5 : 3),
    'expected --example, --measure, --icons TABLE or no switch'
  );
  const groups = groupsOf(clips, read('data/splits.json'));
  const cases = read('examples/observed-set.json').cases;
  const unit = [],
    gear = [],
    sources = [];
  const earlier = { 'X/2-1': 115333, 'Y/2-3': 67000, 'Y/2-2': 1599, 'A/2-1': 85550 };
  const reviewed = [];
  for (const row of rounds) {
    const source = groups.get(row.clip);
    if (source.group !== 'debug' || source.purpose !== 'debug' || row.case == null) continue;
    const audit = source.rounds.filter((r) => r.clip === row.clip && r.stage === row.stage);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].purpose, 'debug');
    assert.equal(audit[0].has_post_match_info, false);
    assert.equal(audit[0].case_ref, 'examples/observed-set.json#cases/' + row.case);
    const formation = cases[row.case].payload.request;
    assert.equal(formation.round, row.stage);
    const time = earlier[row.clip + '/' + row.stage] ?? row.start_ms;
    reviewed.push({ row, formation, time });
    sources.push({ match: source.match, clip: row.clip, stage: row.stage, time });
  }
  // Check both sets together before opening a file, including duplicates
  // across the original cases and the additional reviewed descriptors.
  const manifest = read('tools/opening_exemplars.json');
  auditReferences({ sources: sources.concat(manifest.sources), unit, gear }, groups, rounds);
  const extension = await rebuildReferences(manifest, { dir, clips, rounds, groups, heroes, items });
  for (const [ref, { row, formation, time }] of reviewed.entries()) {
    const file = join(dir, clips[row.clip].file);
    const frame = await referenceFrame(file, time, row.start_ms);
    for (const side of ['board', 'opponent']) {
      for (const u of formation[side]) {
        const found = frame.bars.filter(
          (b) => b.side === side && b.at === u.at && b.star === (u.star ?? formation.star)
        );
        assert.equal(found.length, 1, [row.clip, row.stage, side, u.at].join(' '));
        const b = found[0];
        const hero = heroes.filter((h) => h.name === u.hero);
        assert.equal(hero.length, 1);
        assert.equal(b.keys.unit?.length, 304);
        unit.push({ id: hero[0].id, star: b.star, ref, key: b.keys.unit });
        for (const [i, name] of (u.items || []).entries()) {
          const item = items.filter((it) => it.name === name);
          assert.equal(item.length, 1);
          assert.equal(b.keys.gear[i]?.length, 256);
          gear.push({ id: item[0].id, ref, key: b.keys.gear[i] });
        }
      }
    }
  }
  for (const [kind, rows] of Object.entries({ unit, gear }))
    for (const entry of extension[kind]) rows.push({ ...entry, ref: entry.ref + sources.length });
  sources.push(...extension.sources);
  auditReferences({ sources, unit, gear }, groups, rounds);
  if (fromIcons) gear.push(...validateItems(JSON.parse(readFileSync(process.argv[4]))));
  const { stats, bonuses, tftBonuses } = openingPanels({ heroes, items });
  console.log('// Generated with tools/opening_labels.mjs. Reviewed debug openings only. No raw images.');
  console.log('export const openingColors = {');
  for (const [kind, entries] of Object.entries({ sources, unit, gear, stats })) {
    console.log('  ' + kind + ': [');
    if (kind === 'gear' || kind === 'unit') entries.sort((a, b) => a.id - b.id);
    for (const e of entries) console.log('    ' + JSON.stringify(e) + ',');
    console.log('  ],');
  }
  console.log('  bonuses: ' + JSON.stringify(bonuses) + ',');
  console.log('  tftBonuses: ' + JSON.stringify(tftBonuses) + ',');
  console.log('};');
}
