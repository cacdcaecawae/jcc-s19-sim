import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { roundExample } from '../web/round-example.mjs';
import { RoundGrid } from '../web/round-grid.mjs';
import { Vision } from '../web/vision.mjs';
import { RoundData } from '../web/round-data.mjs';

const tiles = Array.from({ length: 56 }, (_, cell) => {
  const row = Math.floor(cell / 7);
  return {
    cell,
    side: row > 3 ? 'board' : 'opponent',
    at: 'DCBAABCD'[row] + (row > 3 ? (cell % 7) + 1 : 7 - (cell % 7)),
  };
});
function example(change = () => {}) {
  const motion = structuredClone(roundExample);
  motion.duration = motion.samples.at(-1).ms;
  const points = motion.first.bars.map((p, i) => ({ ...p, hero: i < 2 ? 2567 : 1500 + i, items: [] }));
  change(motion, points);
  const projected = RoundGrid.track(motion, points, tiles, Vision);
  return { motion, points, projected, example: true, label: '2-1', r: motion.result };
}
const collect = (game) => RoundData.collect(game, tiles);
const state = (data, ms, number) => data.frames.find((f) => f.at_ms === ms).units[number - 1];

test('round record preserves all requested times and both same-name instances with independent evidence', () => {
  const game = example();
  const data = collect(game);
  const index = JSON.parse(readFileSync(new URL('../data/observations.json', import.meta.url), 'utf8'));
  assert.notEqual(data.schema, index.schema);
  assert.equal(data.schema, 'jcc-round-trace/1');
  assert.equal(data.frames.length, 56);
  assert.equal(data.frames[0].source_ms, 47750);
  assert.equal(data.frames.at(-1).source_ms, 75218);
  assert.equal(data.frames.at(-1).at_ms, 27468);
  assert.equal(data.result.outcome, 'opponent');
  assert.deepEqual(data.result.damage, [1085, 767]);
  assert.equal(data.roster[0].hero, data.roster[1].hero);
  assert.notEqual(data.roster[0].instance, data.roster[1].instance);
  assert.equal(state(data, 8000, 1).hp_pct, 96.9);
  const hidden = state(data, 8000, 2);
  assert.equal(hidden.instance, 2);
  assert.equal(hidden.hp_pct, null);
  assert.equal(hidden.hp_source, null);
  assert.deepEqual(hidden.between_ms, [7500, 8500]);
  assert.equal(hidden.state, 'occlusion');
  assert.equal(hidden.cell, 2);
  assert.equal(hidden.at, 'D5');
  assert.equal(hidden.half, 'opponent');
  assert.equal(state(data, 7500, 2).hp_pct, 39.1);
  assert.equal(state(data, 8500, 2).hp_pct, 29.7);
  assert.equal(state(data, 10500, 2).state, 'after_last');
  assert.equal(state(data, 10500, 2).hp_pct, null);
  assert.equal(state(data, 9000, 4).state, 'identity');
  assert.equal(state(data, 9000, 4).hp_pct, 57.8);
  assert.equal(state(data, 9000, 4).half, 'opponent');
  assert.equal(data.roster[3].side, 'board');
  const f = data.frames.find((f) => f.at_ms === 9000);
  assert.equal(f.bars[f.units[3].bar_index].star, 1);
  assert.equal(data.roster[3].star, 2);
  assert.deepEqual(data, JSON.parse(JSON.stringify(data)));
});

test('measured HP, unambiguous positions, inferred locations, holes and unknown tails have different counts', () => {
  const data = collect(example());
  const c = data.coverage;
  assert.equal(c.regular_frames, 56);
  assert.equal(c.supplemental_frames, 0);
  assert.equal(c.window, 203);
  assert.equal(c.observed, 199);
  assert.equal(c.clear_cells, 184);
  assert.equal(c.hp_read, 201);
  assert.equal(c.hp_missing, 2);
  assert.equal(c.inferred, 4);
  assert.equal(c.unknown_tail, 77);
  assert.equal(c.hp_read_pct, 99);
  assert.equal(c.clear_cell_pct, 90.6);
  assert.equal(data.roster[1].last_seen_ms, 10000);
  assert.equal(data.roster[1].coverage.hp_read, 20);
  assert.equal(data.roster[1].coverage.window, 21);
  assert.deepEqual(
    RoundData.holes(data).map((p) => [p.at_ms, p.instance]),
    [
      [8000, 2],
      [13000, 3],
    ]
  );
  assert.equal(data.frames.flatMap((f) => f.units).filter((u) => u.state === 'after_last').length, 77);
});

test('missing samples, anonymous bars and unobserved roster entries cannot be converted to death or success', () => {
  const game = example((m, points) => {
    m.samples.find((f) => f.ms === 4000).bars = [];
    m.samples.find((f) => f.ms === 9000).bars.find((b) => b.star === 1 && b.side === 'board').x = 410;
    points.push({ side: 'board', at: 'B7', items: [], hero: null, star: 1 });
  });
  const data = collect(game);
  assert.equal(data.coverage.window, 203);
  assert.equal(data.coverage.untracked, 1);
  assert(data.coverage.hp_missing >= 7);
  assert.equal(data.coverage.blank_frames, 1);
  assert.equal(state(data, 4000, 1).state, 'missing');
  assert.equal(state(data, 0, 6).state, 'manual');
  assert.equal(state(data, 500, 6).state, 'untracked');
  assert.equal(data.roster[5].coverage.hp_read_pct, null);
  const f = data.frames.find((f) => f.at_ms === 9000);
  assert(f.unassigned.length > 0);
  assert(f.unassigned.every((i) => f.bars[i].hp_pct > 0));
  assert.equal(
    data.frames.some((f) => f.units.some((u) => u.state === 'dead')),
    false
  );
});

test('supplemental measurements keep their true time without increasing the regular denominator', () => {
  const game = example((m) => {
    const bars = structuredClone(m.samples.find((f) => f.ms === 8500).bars);
    m.extras = [{ ms: 8125, targetMs: 8000, bars }];
    m.lanes = [{ ms: 8000, cell: 2, side: 'opponent', star: 1, between: [7500, 8500], fill: 0.359 }];
  });
  const data = collect(game);
  assert.equal(data.coverage.window, 203);
  assert.equal(data.coverage.supplemental_frames, 1);
  assert.equal(data.coverage.hp_read, 202);
  assert.equal(data.coverage.lane_reads, 1);
  assert.equal(state(data, 8000, 2).hp_source, 'lane');
  assert.equal(state(data, 8000, 2).hp_pct, 35.9);
  assert.equal(state(data, 8125, 2).hp_source, 'bar');
  assert.equal(state(data, 8125, 2).hp_pct, 29.7);
  assert.equal(data.frames.find((f) => f.at_ms === 8125).target_ms, 8000);
  assert.equal(data.coverage.clear_cells, 184);
  assert.deepEqual(
    RoundData.holes(data).map((p) => p.at_ms),
    [13000]
  );
});

test('changing simulator output, source metadata and color signatures cannot affect exported data', () => {
  const game = example(),
    before = structuredClone(game);
  const result = collect(game);
  assert.deepEqual(game, before);
  const marker = 'SHOULD NOT LEAK';
  game.prediction = { outcome: 'board', replay: { marker } };
  game.request = { marker };
  game.actorIds = [5, 1, 3];
  game.damageActors = [42];
  game.r.file = marker;
  game.r.extra = { marker };
  game.points[0].keys = marker;
  game.points[1].private = marker;
  game.motion.first.bars[0].image = marker;
  game.motion.samples[0].bars[0].keys = { marker };
  game.projected[1].units[2].private = marker;
  const changed = collect(game);
  assert.deepEqual(changed, result);
  assert(!JSON.stringify(changed).includes(marker));
  const recording = RoundData.recording(
    [game, { r: { stage: '2-2', start: 120000, flags: ['scouting'] } }],
    tiles
  );
  assert.equal(recording.schema, 'jcc-recording/1');
  assert.equal(recording.rounds[0].coverage.window, 203);
  assert.equal(recording.rounds[1].unavailable, 'scouting');
});

test('data controls work with no forecast, follow the selected actor, and jump to exact samples and back', () => {
  const nodes = {},
    downloads = [];
  const game = Object.assign(example(), { focus: 3, elapsed: 0 });
  const $ = (q) =>
    q === '#round-video'
      ? null
      : (nodes[q] ??= {
          dataset: {},
          setAttribute(key, v) {
            this[key] = v;
          },
          getAttribute(key) {
            return this[key];
          },
          scrollIntoView() {},
        });
  const env = {
    game,
    document: new EventTarget(),
    actions: {},
    changes: {},
    inputs: {},
    $,
    tiles,
    RoundGrid,
    RoundData,
    esc: String,
    point: (i) => [i, i],
    hex: 'M0,0',
    act: (k, v) => 'data-act="' + k + '" data-value="' + v + '"',
    btn: (id, label) => label,
    icon: String,
    heroes: new Map([[2567, { name: '萨勒芬妮' }]]),
    team: { board: '我方', opponent: '对方' },
    secs: (ms) => (ms / 1000).toFixed(2) + ' s',
    pct: (v) => (v * 100).toFixed(1) + '%',
    atTime: String,
    limit: (x, a, b) => Math.max(a, Math.min(x, b)),
    download: (name, data) => downloads.push({ name, data }),
  };
  vm.runInNewContext(
    readFileSync(new URL('../web/round-view.js', import.meta.url), 'utf8') +
      `
    duel={rounds:[game,{r:{stage:'2-2',start:80000,flags:['scouting']}}],index:0,raw:false,playing:false};
    globalThis.panel=roundCollection(game);
    drawRound();
  `,
    env
  );
  assert.match(env.panel, /血条可读.*99.0%.*201 \/ 203/);
  assert.match(env.panel, /站位清晰.*90.6%.*184 \/ 203/);
  assert.match(env.panel, /导出实战数据/);
  assert.match(env.panel, /导出全部回合/);
  assert.match(env.panel, /定位血量缺口 · 2/);
  env.actions.roundNextGap();
  assert.equal(game.focus, 1);
  assert.equal(game.elapsed, 8000);
  assert.equal($('#round-seek').value, 8000);
  assert.match($('#seen-actor').textContent, /萨勒芬妮 · 对方 D5 · 遮挡/);
  assert.match($('#observation-history').innerHTML, /20 \/ 21/);
  assert.match($('#observation-history').innerHTML, /8.00 s · 血量未知/);
  assert.match($('#observation-history').innerHTML, /data-value="8500"/);
  assert.doesNotMatch($('#observation-history').innerHTML, /NaN|undefined/);
  env.actions.roundNextGap();
  assert.equal(game.focus, 2);
  assert.equal(game.elapsed, 13000);
  env.actions.roundNextGap();
  assert.equal(game.focus, 1);
  env.actions.seekObservation('8500');
  assert.equal(game.elapsed, 8500);
  assert.match($('#seen-actor').textContent, /29.7%/);
  env.inputs.roundSeek({ value: '8490' });
  assert.equal($('#observation-cursor').x1, (1000 * 8000) / 27468);
  env.actions.seekObservation('10500');
  assert.match($('#seen-actor').textContent, /最后可见 10.00 s，后续未知/);
  env.actions.exportObservations();
  env.actions.exportRecording();
  assert.deepEqual(downloads[0].data, collect(game));
  assert.equal(downloads[1].data.rounds.length, 2);
  assert.equal(downloads[1].data.rounds[1].unavailable, 'scouting');
});
