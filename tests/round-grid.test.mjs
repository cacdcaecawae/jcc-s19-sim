import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { Vision } from '../web/vision.mjs';
import { RoundGrid as R } from '../web/round-grid.mjs';
import { openingColors } from '../web/opening-labels.mjs';

const tiles = Array.from({ length: 56 }, (_, cell) => {
  const row = Math.floor(cell / 7);
  const side = row > 3 ? 'board' : 'opponent';
  const at = 'DCBAABCD'[row] + (row > 3 ? 1 + (cell % 7) : 7 - (cell % 7));
  return { side, at, cell };
});
const settings = { profile: 'jcc-19.4', round: '2-1', seed: 0 };
const bar = (side, at, x, y, hero, star = 1) => ({
  width: 64,
  fill: 0.96,
  slots: 0,
  side,
  at,
  x,
  y,
  hero,
  star,
  items: [],
});
const one = bar('opponent', 'D7', 464, 117, 2567);
const two = bar('opponent', 'D5', 622, 117, 2567);
const ally = bar('board', 'A4', 704, 311, 1554, 2);
const group = [one, two, ally];
const snap = (ms, bars = group) => ({
  time: 48000 + ms,
  width: 1440,
  height: 1080,
  clock: { y: 56, scale: 1.026 },
  stage: '2-1',
  bars,
});
const observed = (frames) => R.measurements(frames, 48000, 51000, 500);
const tracked = (frames) => R.track(observed(frames), group, tiles, Vision);

test('the first frame is the only source, with no late substitutes or scores in the request', () => {
  assert.equal(R.firstFrame(48000, [snap(-500), snap(500)]), null);
  assert.equal(R.firstFrame(48000, [snap(0, [one]), snap(500)]), null);
  assert.equal(R.firstFrame(48000, [snap(0, [one, { ...ally, y: 80 }])]), null);
  const dirty = snap(
    0,
    group.map((p) => ({
      ...p,
      estimated_damage: 1000,
      timed_items: [{ item: 1006, at_ms: 12500 }],
      keys: { unit: [45] },
    }))
  );
  dirty.outcome = 'opponent';
  dirty.damage = [1500, 900];
  const a = observed([dirty, snap(500, [{ ...ally, fill: 0.1, slots: 1 }])]);
  const b = observed([snap(0), snap(500, [{ ...two, fill: 0.4 }])]);
  const before = R.requestOf(a.first.bars, { ...settings, actual: {}, augments: [1], timed_items: [2] });
  assert.deepEqual(before, R.requestOf(b.first.bars, settings));
  assert.deepEqual(Object.keys(before).sort(), ['board', 'opponent', 'profile', 'round', 'seed', 'star']);
  assert.deepEqual(before.board[0], { hero: ally.hero, at: 'A4', star: 2, items: [] });
  assert.equal(before.opponent.length, 2);
  assert.notDeepEqual(a.samples, b.samples);
  assert.equal(a.first.outcome, undefined);
  assert.equal(a.samples[0].bars[0].hero, undefined);
});

test('incomplete equipment, identity, duplicate cells and unclear stages all require review', () => {
  assert.throws(() => R.requestOf([one, ally, ally], settings), /重复/);
  assert.throws(() => R.requestOf([one], settings), /双方/);
  assert.throws(() => R.requestOf(group, { ...settings, round: '' }), /回合/);
  assert.throws(() => R.requestOf([one, { ...ally, hero: null }], settings), /名字/);
  assert.throws(() => R.requestOf([one, { ...ally, slots: 1 }], settings), /装备/);
  assert.deepEqual(R.requestOf([one, { ...ally, slots: 1, gearChecked: true }], settings).board[0].items, []);
  assert.equal(
    R.missing([
      { ...one, hero: null },
      { ...ally, slots: 1 },
    ]),
    2
  );
  assert.equal(R.missing(group), 0);
  assert.equal(R.requestOf([one, { ...ally, at: one.at }], settings).board[0].at, one.at);
});

test('same-name pieces stay distinct after engine ordering and crossing the center', () => {
  const opening = {
    opponent: [
      { id: 2567, actor: 1, at: 'D5' },
      { id: 2567, actor: 2, at: 'D7' },
    ],
    board: [{ id: 1554, actor: 0, at: 'A4' }],
  };
  assert.deepEqual(R.actorIds(group, opening), [2, 1, 0]);
  const moves = tracked([
    snap(0),
    snap(500, [two, one, { ...ally, x: 740, y: 246 }]),
    snap(1000, [{ ...ally, x: 661, y: 156 }, two, one]),
  ]);
  assert.deepEqual(
    moves[0].units.map((u) => u.cell),
    [0, 2, 31]
  );
  assert.deepEqual(
    moves[1].units.map((u) => [u.id, u.cell]),
    [
      [1, 2],
      [0, 0],
      [2, 24],
    ]
  );
  assert.equal(moves[2].units.find((u) => u.id === 2).cell, 9);
  assert.equal(R.readAt(moves, 999, 500).ms, 500);
  assert.equal(R.readAt(moves, 2500, 500), null);
});

test('occlusion, competing same-star identities, stale tracks and camera cuts do not invent targets', () => {
  const frames = tracked([
    snap(0),
    snap(500, [{ ...one, x: 543 }, ally]),
    snap(1000, []),
    { ...snap(1500), stage: '2-2' },
    snap(3000),
  ]);
  assert.equal(frames[1].units.find((u) => u.side === 'opponent').id, null);
  assert.deepEqual(frames[2].units, []);
  assert.deepEqual(frames[3].units, []);
  assert(frames[4].units.every((u) => u.id === null));
  const overlapping = tracked([snap(0), snap(500, [one, { ...one, x: one.x + 1 }])]);
  assert.deepEqual(overlapping[1].units, []);
  const missing = { ...ally, x: undefined, y: undefined };
  const added = R.track(observed([snap(0), snap(500)]), [one, two, missing], tiles, Vision);
  assert.equal(added[1].units.find((u) => u.side === 'board').id, null);
});

test('a single noisy measurement cannot establish the first disagreement', () => {
  const state = (ms, uncertain = false) => ({ ms, units: [{ id: 0, cell: 3, uncertain }] });
  const prediction = {
    opening: { tick_ms: 250 },
    duration_ms: 2000,
    replay: { frames: Array.from({ length: 9 }, () => ({ actors: [{ hp: 100, cell: 2 }] })) },
  };
  const split = (frames) => R.firstSeparation(frames, [0], prediction, 500);
  assert.equal(split([state(0), state(500, true), state(1000)]), null);
  assert.equal(split([state(0), state(1500), state(2500)]), null);
  assert.deepEqual(split([state(500), state(1000)]), { ms: 500, id: 0 });
  prediction.replay.frames[4].actors[0].hp = 0;
  assert.equal(split([state(500), state(1000)]), null);
});

test('reference vectors are quantized, stripped of pixels and generated exclusively from debug matches', () => {
  const split = JSON.parse(readFileSync(new URL('../data/splits.json', import.meta.url)));
  const { sources, unit, gear } = openingColors;
  const extra = JSON.parse(readFileSync(new URL('../tools/opening_exemplars.json', import.meta.url)));
  assert.equal(unit.length, 20 + extra.unit.length);
  assert.equal(gear.length, 3 + extra.gear.length);
  assert.equal(sources.length, 4 + extra.sources.length);
  assert.equal(unit.filter((p) => p.ref < 4).length, 20);
  assert.equal(gear.filter((p) => p.ref < 4).length, 3);
  assert(new Set(unit.map((p) => p.id)).size >= 36);
  assert(new Set(gear.map((p) => p.id)).size >= 23);
  assert.deepEqual(
    sources.slice(0, 4).map((s) => s.clip),
    ['A', 'X', 'Y', 'Y']
  );
  for (const { match, clip, stage } of sources) {
    const m = split.matches.find((r) => r.match_id === match);
    assert.equal(m.prediction_split, 'debug');
    assert.equal(m.rounds.find((r) => r.clip === clip && r.stage === stage).purpose, 'debug');
  }
  assert.doesNotMatch(JSON.stringify(openingColors), /cola06|"H"|"I"|data:image|timed_items|damage|outcome/);
  for (const [kind, entries] of Object.entries({ unit, gear })) {
    for (const e of entries) {
      assert.deepEqual(
        Object.keys(e).sort(),
        kind === 'unit' ? ['id', 'key', 'ref', 'star'] : ['id', 'key', 'ref']
      );
      assert(sources[e.ref]);
      assert.equal(e.key.length, kind === 'unit' ? 304 : 256);
      assert(e.key.every((n) => Number.isInteger(n) && Math.abs(n) <= 120));
    }
  }
});

test('switching from a playable round to scouting replaces the old grid instead of reading a missing duration', () => {
  const host = {},
    button = { getAttribute: () => '同步播放' };
  const context = {
    actions: {},
    inputs: {},
    changes: {},
    scan: { report: {} },
    document: new EventTarget(),
    cancelAnimationFrame: () => {},
    $: (s) => (s === '#round-play' ? button : s === '#round-studio' ? host : null),
    esc: String,
    btn: () => '',
    icon: () => '',
    atTime: String,
    act: () => '',
    tool: () => '',
    evidence: { name: 'clip' },
  };
  const script = readFileSync(new URL('../web/round-view.js', import.meta.url), 'utf8');
  vm.runInNewContext(
    script +
      `
    duel = { report: scan.report, index: 0, rounds: [
      { r: { stage: '2-1', start: 1000 }, motion: { duration: 20000 }, elapsed: 12000 },
      { r: { stage: '2-2', start: 50000 }, reason: '开战时正在看其他棋盘' },
    ] };
  `,
    context
  );
  context.actions.chooseRound('1');
  assert.match(host.innerHTML, /开战时正在看其他棋盘/);
  assert.doesNotMatch(host.innerHTML, /forecast-grid/);
});

test('refine the clock before sampling the opening, preserve ambiguous or hidden endings', async () => {
  const frames = [snap(-500), snap(0), snap(500), snap(1000, [one])];
  frames[0].clock.fill = 0.05;
  frames[1].clock.fill = 0.99;
  const round = {
    start: 48000,
    end: 49000,
    duration_ms: 1000,
    outcome: 'opponent',
    end_range_ms: [48500, 49000],
    flags: [],
  };
  const read = (time) => ({
    ...snap(time - 48000, time < 48720 ? group : [one]),
    clock: { fill: time < 47740 ? 0.01 : 0.99 },
  });
  const result = await R.refineBounds(frames, round, read);
  assert(result.round.start >= 47740 && result.round.start <= 47764);
  assert(result.round.end >= 48720 && result.round.end <= 48744);
  assert.equal(result.round.duration_ms, result.round.end - result.round.start);
  assert.equal(R.firstFrame(result.round.start, result.extra).time, result.round.start);
  assert.equal(round.start, 48000);
  const uncertain = await R.refineBounds(frames, round, (t) =>
    t > 48500 ? { ...read(t), bars: [] } : read(t)
  );
  assert.equal(uncertain.round.end, 49000);
  assert.equal(
    await R.refineBounds(frames, { ...round, flags: ['hidden_start'] }, () => assert.fail()),
    null
  );
  const partial = await R.refineBounds(frames, { ...round, end: null, duration_ms: null }, read);
  assert.equal(partial.round.duration_ms, null);
});

test('appearance labels need evidence, respect user corrections, and point to the missing field', () => {
  const u = openingColors.unit[0],
    g = openingColors.gear[0];
  const colors = { ...openingColors, unit: [u], gear: [g] };
  const panel = colors.stats.find((s) => s.id === u.id);
  const choose = (bar, p) => R.suggestOpening(bar, p, Vision, colors, new Set([u.id]), new Set([g.id]));
  const raw = { ...one, star: u.star, slots: 1, hp_estimate: panel.hp[u.star-1], mana_fill: panel.start / (panel.cap || 1), keys: { unit: u.key, gear: [g.key] } };
  const empty = { ...raw, hero: null };
  const known = choose(raw, empty);
  assert.equal(known.hero, u.id);
  assert.equal(known.items[0], g.id);
  assert.equal(known.reference, true);
  assert.equal(R.reviewField(known, [known]), null);
  const other = choose(raw, { ...raw, hero: 900, items: [101] });
  assert.equal(other.hero, 900);
  assert.deepEqual(other.items, [101]);
  const unknown = choose({ ...raw, keys: {} }, empty);
  assert.equal(unknown.hero, null);
  assert.equal(R.reviewField(unknown, [unknown]), 'hero');
  unknown.hero = u.id;
  assert.equal(R.reviewField(unknown, [unknown]), 'item0');
  assert.equal(R.reviewField(unknown, [unknown, { ...unknown }]), 'at');
  assert.equal(choose({ ...raw, star: 3 }, empty).hero, null);
});

test('after clock refinement sample on the battle clock, use the true last frame, and skip blocked openings', async () => {
  const start = 47718,
    end = 75187;
  const frames = Array.from({ length: 58 }, (_, i) => snap(i * 500));
  const first = snap(start - 48000);
  const last = snap(end - 48000, [one]);
  const points = { round: { start, end }, extra: [first, last] };
  const decoded = [];
  const read = (t) => {
    decoded.push(t);
    return snap(t - 48000, [one, { ...ally, fill: 0.219 }]);
  };
  const motion = await R.alignedMotion(frames, points, null, 2, read);
  assert.equal(motion.first.time, start);
  assert.equal(motion.samples.length, 55);
  assert.equal(motion.samples.at(-1).ms, end - start);
  assert.equal(motion.samples.at(-1).bars.length, 1);
  assert(!decoded.includes(start) && !decoded.includes(end));
  assert.equal(decoded[0], start + 500);
  assert.equal(decoded[23], start + 12000);
  assert.equal(motion.samples[23].ms, 12000);
  assert.equal(motion.samples[23].bars[1].fill, 0.219);
  assert(!motion.samples.some((s) => s.ms === 11782));
  assert.equal(await R.alignedMotion(frames, null, null, 2, () => assert.fail()), null);
  assert.equal(
    await R.alignedMotion(frames, { ...points, extra: [{ ...first, bars: [one] }] }, null, 2, () =>
      assert.fail()
    ),
    null
  );
});

test('avoid seeking known samples and do not accumulate rounding drift, guess missing frames or cross into another round', async () => {
  const frames = Array.from({ length: 8 }, (_, i) => snap(i * 500));
  const same = { round: { start: 48000, end: 51000 }, extra: [] };
  const cached = await R.alignedMotion(frames, same, null, 2, () => assert.fail());
  assert.deepEqual(
    cached.samples.map((f) => f.ms),
    [500, 1000, 1500, 2000, 2500, 3000]
  );
  const cuts = await R.alignedMotion(frames, same, 50001, 3, (t) => (t < 49000 ? null : snap(t - 48000 + 1)));
  assert.deepEqual(
    cuts.samples.map((f) => f.ms),
    [333, 667, 1000, 1333, 1667, 2000]
  );
  assert.deepEqual(
    cuts.samples.map((f) => f.bars.length),
    [0, 0, 3, 0, 0, 3]
  );
  await assert.rejects(
    R.alignedMotion(frames, same, null, 4, () => {
      throw new Error('停止扫描');
    }),
    /停止扫描/
  );
});

test('both grids share one observation tick, raw video follows real time and the longer side can finish', () => {
  const state = { actions: {}, inputs: {}, changes: {}, document: new EventTarget(), RoundGrid: R };
  const script = readFileSync(new URL('../web/round-view.js', import.meta.url), 'utf8');
  vm.runInNewContext(
    script +
      `
    duel={raw:false};
    Object.assign(globalThis,{roundSnapshot,duel});
  `,
    state
  );
  const game = {
    motion: { duration: 1000, step: 500 },
    projected: [0, 500, 1000].map((ms) => ({ ms, units: [] })),
    elapsed: 760,
    points: [],
    prediction: {
      duration_ms: 1500,
      opening: { tick_ms: 250 },
      summons: [],
      replay: { frames: Array.from({ length: 7 }, () => ({ actors: [] })) },
    },
  };
  assert.equal(state.roundSnapshot(game).source.ms, 500);
  assert.equal(state.roundSnapshot(game).tick, 2);
  state.duel.raw = true;
  assert.equal(state.roundSnapshot(game).tick, 3);
  state.duel.raw = false;
  game.elapsed = 1250;
  assert.equal(state.roundSnapshot(game).source.ms, 1000);
  assert.equal(state.roundSnapshot(game).tick, 5);
  game.motion.duration = 1800;
  game.elapsed = 1700;
  game.projected.push({ ms: 1500, units: [] });
  assert.equal(state.roundSnapshot(game).tick, 6);
});
