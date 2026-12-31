import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { Vision as V } from '../web/vision.mjs';
import { RoundGrid as G } from '../web/round-grid.mjs';
import { openingColors } from '../web/opening-labels.mjs';
import { openingPanels } from '../tools/opening_panels.mjs';
import { auditReferences, groupsOf, readJson } from '../tools/opening_frames.mjs';
import { LocalIcons } from '../web/icons.mjs';

// Deterministic, synthetic art. Mirrors have the same global colour counts.
function tile({ x = 0, y = 0, mirror = false, tint = false, flat = false } = {}) {
  const width = 40,
    height = 40,
    data = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const u = (mirror ? 39 - col : col) - x,
        v = row - y;
      const rgb = flat
        ? [102, 102, 102]
        : [
            122 + 75 * Math.sin((u + 0.24 * v) / 2.7),
            105 + 69 * Math.cos((u - v) / 4),
            110 + 81 * Math.cos(v / 3.7 + u / 6),
          ];
      data.set([...rgb.map((a, i) => (tint ? a * 0.87 + [21, 9, 15][i] : a)), 255], 4 * (row * width + col));
    }
  return { width, height, data };
}
const art = V.spatial(tile(), 20, 20, 16);
const other = V.spatial(tile({ mirror: true }), 20, 20, 16);
const unit = V.spatial(tile(), 20, 20, 30, 32, true);
const heroes = new Set([1, 2, 3, 4]),
  items = new Set([101, 102, 103]);
const stats = [
  [1000, 20],
  [1200, 40],
  [1000, 60],
  [900, 0],
].map(([hp, start], key) => ({ id: key + 1, key, hp: [hp, hp * 1.8, hp * 3.24], cost: 1, cap: 100, start }));
const palette = {
  stats,
  bonuses: { 101: { hp: 200, start: 20 } },
  gear: [
    { id: 101, key: art },
    { id: 102, key: other },
  ],
  unit: [1, 2].map((id) => ({ id, star: 1, key: unit })),
};
const bar = {
  side: 'board',
  at: 'B3',
  star: 1,
  slots: 1,
  width: 62,
  x: 80,
  y: 100,
  fill: 1,
  hp_estimate: 1200,
  mana_fill: 0.4,
  keys: { unit, gear: [art] },
};
const pick = (b = bar, bank = palette, options = {}, point = {}) =>
  G.suggestOpening(b, { ...b, items: [], ...point }, V, bank, heroes, items, options);

test('spatial slot comparisons survive contrast, channel offsets and diagonal subpixel jitter', () => {
  for (const x of [-1, -0.4, 0, 0.7, 1])
    for (const y of [-1, 0, 1]) {
      const shifts = V.alignments(tile({ x, y, tint: true }), 20, 20, 16);
      const p = pick({ ...bar, keys: { unit, gear: [shifts[0]], shifts: [shifts] } });
      assert.deepEqual(p.items, [101]);
      assert(p.itemCandidates[0][0].score >= 0.94);
      assert.equal(p.hero, 1);
    }
  assert.equal(V.iconKey(tile({ flat: true })), null);
  assert.equal(V.spatial(tile(), 1, 1, 16), null);
  const ambiguous = { ...palette, gear: [...palette.gear, { id: 103, key: art }] };
  const p = pick(bar, ambiguous);
  assert.equal(p.items[0], null);
  assert.equal(p.itemCandidates[0][0].score, p.itemCandidates[0][1].score);
  assert.equal(pick({ ...bar, keys: {} }).items[0], null);
});

test('a second pixel of jitter is searched only for large slots, without losing half-pixel probes', () => {
  assert.equal(V.alignments(tile(), 20, 20, 16).length, 9);
  assert.equal(V.alignments(tile(), 20, 20, 12, true).length, 9);
  for (const x of [-2, -0.5, 0, 0.5, 2]) {
    for (const y of [-2, -1, 1, 2]) {
      const shifts = V.alignments(tile({ x, y, tint: true }), 20, 20, 16, true);
      assert.equal(shifts.length, 25);
      const p = pick({ ...bar, keys: { unit, gear: [shifts[0]], shifts: [shifts] } });
      assert.equal(p.items[0], 101);
      assert(p.itemCandidates[0][0].score >= 0.94);
    }
  }
});

test('the original prefill score, appearance and runner-up gates apply after expanding the palette', () => {
  function match(raw, second, score, item, rival) {
    const error = -Math.log((score - 0.44 * raw) / 0.56) / 0.32;
    const model = {
      unitSimilarity: (_, key) => key,
      iconMatches: () => [
        { id: 101, score: item },
        { id: 102, score: rival },
      ],
      suggest: () => [1, 2].map((id) => ({ id, error, plausible: true, hpError: 0, manaError: 0 })),
    };
    const bank = { unit: [raw, second].map((key, i) => ({ id: i + 1, star: 1, key })) };
    return G.suggestOpening(bar, bar, model, bank, heroes, items);
  }
  assert.equal(match(0.8, 0, 0.764).hero, null);
  assert.equal(match(0.8, 0, 0.765).hero, 1);
  assert.equal(match(0.609, 0, 0.82).hero, null);
  assert.equal(match(0.61, 0, 0.82).hero, 1);
  assert.equal(match(0.9, 0.7, 0.91).hero, null);
  assert.equal(match(0.9, 0.69, 0.91).hero, 1);
  assert.equal(match(0.8, 0, 0.79, 0.839, 0.5).items[0], null);
  assert.equal(match(0.8, 0, 0.79, 0.84, 0.5).items[0], 101);
  assert.equal(match(0.8, 0, 0.79, 0.92, 0.831).items[0], null);
  assert.equal(match(0.8, 0, 0.79, 0.92, 0.829).items[0], 101);
});

test('an idle pose can corroborate the average only with support from two frames for the same template', () => {
  const decide = (pooled, poses, competitor = 0) => {
    const model = {
      unitSimilarity: (key, ref) => (ref === 1 ? key : competitor),
      suggest: () => [1, 2].map((id) => ({ id, error: 0.76, plausible: true, hpError: 0, manaError: 0 })),
    };
    const bank = { unit: [1, 2].map((id) => ({ id, star: 1, key: id })) };
    const target = { ...bar, slots: 0, keys: { unit: pooled, poses } };
    return G.suggestOpening(target, target, model, bank, heroes, items);
  };
  assert.equal(decide(0.63, [0.98, 0.5, 0.64]).hero, null);
  assert.equal(decide(0.6, [0.98, 0.7, 0.72]).hero, null);
  assert.equal(decide(0.63, [0.98, 0.7]).hero, null);
  assert.equal(decide(0.63, [0.98, 0.7, 0.55], 0.9).hero, null);
  const p = decide(0.63, [0.98, 0.7, 0.55]);
  assert.equal(p.hero, 1);
  assert.match(p.candidates[0].reason, /多帧/);
});

test('after abstention a tied panel without a template remains selectable ahead of a weak look', () => {
  const current = { ...bar, slots: 0, mana_fill: 0, hp_estimate: 1000 };
  const bank = {
    stats: stats.map((s) => ({ ...s, start: 0, hp: [s.id === 4 ? 925 : 1000] })),
    unit: [1, 2, 4].map((id) => ({ id, star: 1, key: id })),
  };
  const decide = (fourth) =>
    G.suggestOpening(
      current,
      current,
      {
        ...V,
        unitSimilarity: (_, ref) => ({ 1: 0.45, 2: 0.42, 4: fourth })[ref],
      },
      bank,
      heroes,
      items
    );
  const weak = decide(0.56);
  assert.equal(weak.hero, null);
  assert.deepEqual(
    weak.candidates.map((v) => v.heroId),
    [1, 2, 3]
  );
  assert.equal(weak.candidates[2].score, 0.56);
  const strong = decide(0.65);
  assert.equal(strong.hero, null);
  assert.deepEqual(strong.candidates.slice(0, 2), weak.candidates.slice(0, 2));
  assert.equal(strong.candidates[2].heroId, 4);
});

test('an empty meter cannot turn a training dummy or weak numeric twin into a champion', () => {
  const target = { ...bar, mana_fill: 0, pooled: 4, slots: 3, hp_estimate: 900, hudHpGain: 800 };
  const decide = (b, candidates, raw) => {
    const bank = { stats: candidates, unit: [{ id: 4, star: 1, key: unit }] };
    return G.suggestOpening(b, b, { ...V, unitSimilarity: () => raw }, bank, heroes, items);
  };
  const dummy = decide(target, stats, 0.78);
  assert(dummy.candidates[0].score > 0.8);
  assert.equal(dummy.hero, null);
  const samePanel = stats.map((s) => (s.id === 2 ? { ...s, hp: [900], start: 0 } : s));
  const unarmed = { ...target, slots: 0, hudHpGain: undefined };
  const twin = decide(unarmed, samePanel, 0.67);
  assert.equal(twin.hero, null);
  assert.match(twin.candidates[0].reason, /同血量/);
  assert.equal(decide(unarmed, samePanel, 0.93).hero, 4);
});

test('equipment precedes panel ranking, manually chosen gear takes priority and unknown slots are wider', () => {
  const p = pick();
  assert.equal(p.hero, 1);
  assert.deepEqual(p.items, [101]);
  assert.match(p.candidates[0].reason, /装备.*血量和蓝条/);
  assert.equal(p.candidates.length, 3);
  assert.equal(new Set(p.candidates.map((r) => r.heroId)).size, 3);
  assert(p.candidates.every((r) => r.reason && r.score >= 0 && r.score <= 1));
  const changed = pick(bar, palette, {}, { items: [102] });
  assert.equal(changed.hero, 2);
  assert.equal(changed.items[0], 102);
  assert.equal(pick(bar, palette, {}, { hero: 4 }).hero, 4);
  const missing = { ...bar, hp_estimate: 1420, mana_fill: 0.2 };
  assert(V.suggest(missing, stats, stats).some((v) => v.id === 1));
  assert(!V.suggest({ ...missing, slots: 0 }, stats, stats).some((v) => v.id === 1));
  assert.equal(pick({ ...bar, keys: { gear: [art] } }).hero, null);
  assert.equal(pick({ ...bar, hp_estimate: null, mana_fill: null }).hero, null);
  assert.equal(
    pick(bar, { ...palette, stats: stats.map((s) => ({ ...s, hp: [1000], start: 20 })) }).hero,
    null
  );
  const noMatch = pick({ ...bar, hp_estimate: 3400, mana_fill: 0.9 });
  assert.equal(noMatch.hero, null);
  assert(noMatch.candidates.length > 0);
});

test('opening keys use only a stable run on the same square and reject time jumps and changes of gear', async () => {
  const first = { time: 1100, stage: '2-1', width: 1440, height: 1080, bars: [bar] };
  const request = [];
  const pooled = await G.poolOpening(
    first,
    (time) => {
      request.push(time);
      return { ...first, time, bars: [{ ...bar, hp_estimate: 1190, slots: time < 500 ? 2 : 1 }] };
    },
    V
  );
  assert.deepEqual(request, [920, 670, 320]);
  assert.equal(pooled.bars[0].pooled, 3);
  assert.deepEqual(pooled.bars[0].keys.poses, [unit, unit, unit]);
  assert.equal(pooled.bars[0].hp_estimate, 1190);
  assert.equal(first.bars[0].hp_estimate, 1200);
  assert.deepEqual(
    await G.poolOpening(
      first,
      () => {
        throw Error('seek failed');
      },
      V
    ),
    first
  );
  await assert.rejects(
    G.poolOpening(
      first,
      () => {
        throw new DOMException('cancel', 'AbortError');
      },
      V
    ),
    { name: 'AbortError' }
  );
  for (const change of [
    { time: 1101 },
    { stage: '3-1' },
    { bars: [bar, bar] },
    { bars: [{ ...bar, at: 'C2' }] },
    { bars: [{ ...bar, star: 2 }] },
    { bars: [{ ...bar, keys: { unit, gear: [other] } }] },
  ]) {
    const result = await G.poolOpening(first, (time) => ({ ...first, time, ...change }), V);
    assert.deepEqual(result, first);
  }
  assert.throws(() => V.analyze(tile(), 1101, { openingOnly: true, start_ms: 1100 }), /晚于/);
  assert.throws(() => pick({ ...bar, source_ms: 1101 }, palette, { time: 1100 }), /晚于/);
  assert.throws(() => pick(bar, palette, { time: 1101, start_ms: 1100 }), /晚于/);
  const empty = { width: 120, height: 90, data: new Uint8ClampedArray(120 * 90 * 4) };
  assert.deepEqual(Object.keys(V.analyze(empty, 1100, { openingOnly: true, labels: true })).sort(), [
    'bars',
    'clock',
    'height',
    'stage',
    'time',
    'width',
  ]);
});

test('a reset requires stable, aligned earlier slots and cannot deduct known HP twice', async () => {
  const first = { time: 2000, clock: { fill: 1 }, width: 1440, height: 900, bars: [bar] };
  async function prior(change = () => ({})) {
    const requested = [];
    const result = await G.poolOpening(
      first,
      (time) => {
        requested.push(time);
        return {
          ...first,
          time,
          clock: { fill: 0.05 },
          bars: [{ ...bar, hp_estimate: 1000 }],
          ...change(time),
        };
      },
      V
    );
    assert(requested.every((time) => time < first.time && time >= first.time - 1000));
    return result.bars[0];
  }
  const b = await prior();
  assert.equal(b.hp_estimate, 1000);
  assert.equal(b.hudHpGain, 200);
  assert.equal(pick(b).hero, 1);
  assert.match(pick(b).candidates[0].reason, /装备生效前/);
  const bonus = (v) =>
    V.suggest(v, stats, stats, '', { items: [101], bonuses: palette.bonuses, all: true })[0];
  assert.equal(bonus(b).hpBonus, 0);
  assert.equal(bonus(b).startBonus, 20);
  assert.equal(bonus({ ...b, hudHpGain: 199 }).hpBonus, 200);
  assert.equal(bonus({ ...b, pooled: 2 }).hpBonus, 200);
  for (const change of [
    () => ({ clock: null }),
    () => ({ clock: { fill: 0.99 } }),
    (t) => (t < 1500 ? { bars: [] } : {}),
    (t) => (t < 1300 ? { bars: [{ ...bar, hp_estimate: 1150 }] } : {}),
    (t) => (t < 1500 ? { bars: [{ ...bar, keys: { unit, gear: [other] } }] } : {}),
  ])
    assert.equal((await prior(change)).hudHpGain, undefined);
  const probes = (a, b) => ({ unit, gear: [a], shifts: [[a, b, ...Array(7).fill(a)]] });
  const x = probes(art, other),
    y = probes(other, art);
  assert(V.sameSlot(x, y, 0));
  assert(!V.sameSlot(x, probes(other, other), 0));
  first.bars = [{ ...bar, keys: x }];
  const aligned = await prior(() => ({ bars: [{ ...bar, hp_estimate: 1000, keys: y }] }));
  assert.equal(aligned.pooled, 4);
  assert.deepEqual(aligned.keys.gear, [art]);
  assert.deepEqual(aligned.keys.shifts, x.shifts);
});

test('two stable extra bars before the cutoff only warn about an incomplete roster', async () => {
  const first = { time: 1000, width: 1440, height: 1080, bars: [bar] };
  const extra = { ...bar, at: 'D3', x: 400, damage: 1200, timed_items: [103] };
  const read = (time) => ({ ...first, time, bars: [bar, extra] });
  const pooled = await G.poolOpening(first, read, V);
  assert.equal(pooled.bars.length, 1);
  assert.equal(pooled.gaps.length, 1);
  assert.equal(pooled.gaps[0].at, 'D3');
  assert.equal(pooled.gaps[0].source_ms, 820);
  assert.doesNotMatch(JSON.stringify(pooled.gaps), /damage|timed_items|"fill"|"x"|"y"/);
  assert.equal(G.labelFirst(pooled, V, palette, heroes, items).length, 1);
  const transient = await G.poolOpening(first, (t) => (t === 820 ? read(t) : { ...first, time: t }), V);
  assert.equal(transient.gaps, undefined);
  const moved = await G.poolOpening(first, (t) => ({ ...read(t), bars: [extra] }), V);
  assert.equal(moved.gaps, undefined);
  const env = { actions: {}, inputs: {}, changes: {}, document: new EventTarget(), RoundGrid: G };
  vm.runInNewContext(readFileSync(new URL('../web/round-view.js', import.meta.url), 'utf8'), env);
  const g = { label: '2-1', points: [pick()], motion: { first: pooled } };
  env.autoPredict(g);
  assert(!g.attempted);
});

test('a two-star Kennen must not turn into Kayn on visual resemblance and two empty meters', () => {
  const all = new Set(openingColors.stats.map((h) => h.id));
  const as = (id) => {
    const b = {
      ...bar,
      star: 2,
      slots: 0,
      hp_estimate: 1260,
      mana_fill: 0,
      pooled: 4,
      keys: { unit: openingColors.unit.find((r) => r.id === id).key },
    };
    return G.suggestOpening(b, b, V, openingColors, all, items, { stage: '2-1' });
  };
  const ambiguous = as(1553);
  assert.equal(ambiguous.hero, null);
  assert(ambiguous.candidates.some((h) => h.heroId === 1554));
  assert.equal(as(1554).hero, 1554);
});

test('manual paused-frame review cannot move the start past a known opening', async () => {
  const ctx = { evidence: { node: { tagName: 'VIDEO' } }, state: {}, actions: {}, changes: {}, inputs: {} };
  const code = readFileSync(new URL('../web/capture.js', import.meta.url), 'utf8');
  vm.runInNewContext(code + '\nglobalThis.scan = scan;', ctx);
  assert.equal(ctx.stillCutoff(2000), null);
  ctx.evidence.start = 2400;
  assert.equal(ctx.stillCutoff(2000), 2400);
  const r = { start: 2500, opening: { time: 2000 } };
  ctx.scan.report = { rounds: [r] };
  assert.equal(ctx.stillCutoff(2000), 2000);
  assert.equal(ctx.stillCutoff(999), null);
  for (const time of [2001, 2400, 2500, 28000]) {
    ctx.scan.frame = { time, openingAllowed: true };
    assert.equal(ctx.stillCutoff(time), null);
    await assert.rejects(ctx.actions.reviewFrame('still'), /战前画面/);
  }
  Object.assign(r, { damage: [123], score_time: 30000, end: 22000, outcome: 'board' });
  assert.equal(ctx.stillCutoff(2001), null);
  assert.equal(ctx.stillOpening({ time: 2000, openingAllowed: false }), false);
  assert.equal(ctx.stillOpening({ time: 2000, openingAllowed: true }), true);
});

test('mutating future frames, score panels, outcomes or timed equipment leaves the opening byte-identical', async () => {
  async function run(dirty) {
    const start = 2000,
      enemy = { ...bar, side: 'opponent', y: 30 };
    const frames = [0, 1000, 2000, 2500, 3000].map((time) => ({
      time,
      width: 1440,
      height: 1080,
      stage: '2-1',
      bars:
        time > start && dirty
          ? [{ ...bar, slots: 3, star: 3, fill: 0.1 }]
          : [bar, enemy].map((b) => (dirty ? { ...b, timed_items: [{ at_ms: 1, item: 102 }] } : b)),
      damage: dirty ? [333, 123] : [],
      score_keys: dirty ? [[other]] : [],
    }));
    const motion = await G.alignedMotion(
      frames,
      {
        extra: [],
        round: { start, end: 3000, outcome: dirty ? 'board' : 'opponent' },
      },
      null,
      2,
      () => assert.fail('no future substitution')
    );
    const first = await G.poolOpening(
      motion.first,
      (time) => {
        assert(time <= start);
        return { ...frames[2], time };
      },
      V
    );
    const points = G.labelFirst(first, V, palette, heroes, items);
    const request = G.requestOf(points, { profile: 'jcc-19.4', round: '2-1', seed: 0 });
    return JSON.stringify({ points, request });
  }
  const clean = await run(false);
  assert.equal(await run(true), clean);
  assert.doesNotMatch(clean, /timed_items|damage|outcome|score_keys/);
});

test('one recording has strict forward-only memory, with replacement and no candidate-only learning', () => {
  const memory = [],
    bank = { ...palette, unit: [], gear: [] };
  const at = (time, b = bar, history = memory) => pick(b, bank, { time, memory: history });
  const before = JSON.stringify(at(9000));
  G.rememberOpening(memory, 10000, [{ ...bar, hero: 1, items: [101] }]);
  assert.equal(memory.length, 0);
  G.rememberOpening(memory, 10000, [{ ...bar, hero: 1, items: [101] }], true);
  assert.equal(JSON.stringify(at(9000)), before);
  assert.equal(JSON.stringify(at(10000)), before);
  const later = at(20000);
  assert.equal(later.hero, 1);
  assert.deepEqual(later.items, [101]);
  assert.match(later.candidates[0].reason, /同场.*确认/);
  assert.equal(at(20000, { ...bar, side: 'opponent' }).hero, null);
  assert.equal(JSON.stringify(at(20000, bar, [])), before);
  G.rememberOpening(memory, 10000, [{ ...bar, hero: 2, items: [102] }], true);
  assert.equal(at(20000).hero, 2);
  assert.equal(memory.length, 1);
  G.rememberOpening(memory, 10000, [], true);
  assert.equal(memory.length, 0);
  G.rememberOpening(memory, 10000, [pick()]);
  assert.equal(at(20000).hero, 1);
});

test('post-match portraits require one friendly instance, a margin and one unique row', () => {
  const members = [
    { id: 101, side: 'board', actor: 0 },
    { id: 101, side: 'opponent', actor: 1 },
    { id: 102, side: 'board', actor: 2 },
  ];
  assert.deepEqual(V.scoreActors([[art], [other]], members, palette.gear), [0, 2]);
  assert.deepEqual(V.scoreActors([[art], [art]], members, palette.gear), [null, null]);
  assert.deepEqual(V.scoreActors([[art]], [...members, { ...members[0], actor: 3 }], palette.gear), [null]);
  assert.deepEqual(V.scoreActors([[art]], members.slice(1), palette.gear), [null]);
  assert.deepEqual(V.scoreActors([[art]], members, [...palette.gear, { id: 103, key: art }]), [null]);
  assert.deepEqual(V.scoreActors([null], members, palette.gear), [null]);
});

test('partial workbench reviews transfer only confirmed choices and preserve later drafts and locked predictions', () => {
  const bank = { ...palette, unit: [], gear: [] };
  const game = (time) => {
    const first = { time, stage: '2-1', bars: [bar, { ...bar, side: 'opponent' }] };
    return { motion: { first }, points: G.labelFirst(first, V, bank, heroes, items) };
  };
  const rounds = [1000, 30000, 60000, 90000].map(game);
  const current = rounds[0];
  const edit = structuredClone(current.points);
  Object.assign(edit[0], { hero: 1, confirmed: true, items: [101], confirmedItems: [true] });
  Object.assign(rounds[2].points[0], { hero: 3, confirmed: true, items: [103], confirmedItems: [true] });
  rounds[2].draft = true;
  rounds[3].prediction = { frozen: true };
  const saved = JSON.stringify(rounds[3]);
  const timeline = { rounds, index: 0, memory: [] };
  const env = {
    actions: {},
    inputs: {},
    changes: {},
    document: new EventTarget(),
    scan: { points: edit, selected: { opening: current.motion.first } },
    RoundGrid: { ...G, track: () => [] },
    Vision: V,
    openingColors: bank,
    heroes,
    items,
    tiles: [],
    state: { request: { profile: 'jcc-19.4' } },
    clone: structuredClone,
    openingOptions: (_, memory) => ({ memory }),
    $: () => ({ value: '2-1' }),
    modal: { close() {} },
    notify() {},
    timeline,
  };
  const script = readFileSync(new URL('../web/round-view.js', import.meta.url), 'utf8');
  vm.runInNewContext(script + '\nduel=timeline; renderRoundView=()=>{};', env);
  env.actions.saveOpeningProgress();
  assert(current.draft);
  assert.equal(current.points[1].hero, null);
  assert.equal(rounds[1].points[0].hero, 1);
  assert.equal(rounds[1].points[0].items[0], 101);
  assert.equal(rounds[1].points[1].hero, null);
  assert.equal(rounds[2].points[0].hero, 3);
  assert.equal(rounds[2].points[0].items[0], 103);
  assert.equal(JSON.stringify(rounds[3]), saved);
  const past = JSON.stringify(current);
  env.refreshLaterOpenings(30000);
  assert.equal(JSON.stringify(current), past);
});

test('static opening panels match only the pinned HUD subset, for both rulesets', () => {
  const expected = openingPanels(readJson('data/catalog.json'));
  for (const key of Object.keys(expected)) assert.deepEqual(openingColors[key], expected[key]);
  assert.equal(expected.stats.length, 94);
  assert.deepEqual(expected.bonuses[1007], { hp: 150, start: 0 });
  assert.deepEqual(expected.bonuses[2022], { hp: 0, start: 10 });
  const real = V.suggest({ ...bar, slots: 2, hp_estimate: 1150, mana_fill: 0.3 }, stats, stats, '2-1', {
    bonuses: expected.bonuses,
    items: [1007, 2022],
  });
  assert.equal(real[0].error, 0);
  assert.equal(real[0].id, 1);
  assert.equal(expected.bonuses[2040].hp, 300);
  assert.equal(expected.tftBonuses[2040].hp, 250);
  assert.notDeepEqual(expected.bonuses, expected.tftBonuses);
});

test('conflicting, unassigned or duplicate original match metadata cannot enter the generator', () => {
  const { clips, rounds } = readJson('data/observations.json'),
    splits = readJson('data/splits.json');
  const map = groupsOf(clips, splits);
  for (const key of ['H', 'I']) assert.equal(map.get(key).group, 'recognition_holdout');
  const bad = structuredClone(splits);
  bad.matches.find((m) => m.match_id === 'cola06').prediction_split = 'debug';
  assert.throws(() => groupsOf(clips, bad), /冲突/);
  assert.throws(() => groupsOf(clips, { matches: splits.matches.slice(1) }), /无原始/);
  assert.throws(() => groupsOf(clips, { matches: [...splits.matches, splits.matches[0]] }), /重复/);
  auditReferences(openingColors, map, rounds);
  const contaminated = structuredClone(openingColors);
  for (const clip of ['H', 'I']) {
    const { start_ms, stage } = rounds.find((r) => r.clip === clip);
    contaminated.sources[0] = { match: 'cola06', clip, stage, time: start_ms };
    assert.throws(() => auditReferences(contaminated, map, rounds), /不合规/);
  }
  const future = structuredClone(openingColors);
  future.sources[0].time += 5000;
  assert.throws(() => auditReferences(future, map, rounds), /不合规/);
  assert.throws(() => auditReferences({ ...openingColors, unit: [{ ref: 99 }] }, map, rounds), /可追溯/);
});

test('local icon descriptors are created on demand, replaced and cleared without writing pixels', () => {
  const lib = LocalIcons.create({ item: [[101, 1, '测试装备', 'local']], hero: [] });
  const canvas = (image) => ({
    width: image.width,
    height: image.height,
    getContext: () => ({ getImageData: () => image }),
  });
  lib.entries.set('item/101', { canvas: canvas(tile()), uri: 'data:image' });
  const one = lib.features(V);
  assert.deepEqual(one.gear, [{ id: 101, key: V.iconKey(tile()) }]);
  assert.doesNotMatch(JSON.stringify(one), /data:image|canvas|uri/);
  lib.entries.set('item/101', { canvas: canvas(tile({ mirror: true })) });
  assert.notDeepEqual(lib.features(V), one);
  lib.clear();
  assert.deepEqual(lib.features(V), { gear: [], score: [] });
});
