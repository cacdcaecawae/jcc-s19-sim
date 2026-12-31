import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vision } from '../web/vision.mjs';

function image(width = 1440, height = 1080) {
  const data = new Uint8ClampedArray(width * height * 4);
  const box = (x, y, w, h, r, g, b) => {
    for (let i = y; i < y + h; i++)
      for (let j = x; j < x + w; j++) data.set([r, g, b, 255], 4 * (i * width + j));
  };
  return { data, width, height, box };
}

test('blank frames and invalid buffers cannot invent a lineup', () => {
  const black = image(320, 180);
  const f = Vision.analyze(black);
  assert.equal(f.clock, null);
  assert.deepEqual(f.damage, []);
  assert.deepEqual(f.bars, []);
  assert.equal(f.stage, null);
  assert.throws(() => Vision.analyze({ ...black, width: 319 }));
  assert.throws(() => Vision.analyze(black, -1));
});

test('synthetic geometry separates bars, ornaments, meter noise and timing', () => {
  const f = image();
  f.box(492, 55, 456, 4, 30, 155, 168);
  const add = (x, y, ally, ornament = true) => {
    f.box(x, y - 2, 62, 5, ...(ally ? [50, 212, 49] : [226, 115, 46]));
    if (ornament) for (const dx of [-12, -5]) f.box(x + dx, y - 3, 2, 9, 202, 205, 208);
  };
  add(683, 320, true);
  add(777, 256, false);
  add(912, 240, false, false);
  const c = Vision.findClock(f);
  assert.equal(c.fill, 1);
  assert.equal(c.scale, 1);
  const bars = Vision.findBars(f, c);
  assert.deepEqual(
    bars.map((b) => b.side),
    ['opponent', 'board']
  );
  // Two notches at ~1/3 and 2/3, a short blue meter, and blue scene below it.
  f.box(703, 318, 1, 5, 0, 0, 0);
  f.box(724, 318, 1, 5, 0, 0, 0);
  f.box(683, 325, 19, 3, 25, 110, 192);
  f.box(725, 325, 20, 3, 25, 110, 192);
  f.box(683, 329, 62, 3, 20, 130, 190);
  const bar = { x: 683, y: 320, width: 62, fill: 1 };
  const measurement = Vision.gauge(f, bar);
  assert(Math.abs(measurement.hp_estimate - 900) < 30);
  assert(Math.abs(measurement.mana_fill - 0.3) < 0.02);
  assert.equal(Vision.gauge(f, { ...bar, fill: 0.4 }).hp_estimate, null);
});

test('the board rotates enemy coordinates and ignores meters outside combat', () => {
  const project = (x, y, side) =>
    Vision.project({ x, y, width: 62, side, slots: 0 }, 1440, { scale: 1, y: 56 }, 1080);
  assert.equal(project(684 + 2 * 95, 320, 'board').at, 'A6');
  assert.equal(project(725 + 2 * 91, 262, 'opponent').at, 'A2');
  assert.equal(project(684 - 3 * 80, 120, 'opponent').at, 'D7');
  assert.equal(project(729 - 3 * 111, 531, 'board').at, 'D1');
  assert.equal(project(103, 123, 'board').uncertain, true);
  assert(!Vision.insideArena({ x: 184, y: 589, width: 66 }, 1440, 1080, { y: 58, scale: 1.066 }));
  assert(!Vision.insideArena({ x: 173, y: 458, width: 66 }, 1440, 810, { y: 19, scale: 0.921 }));
  assert(Vision.insideArena({ x: 1108, y: 489, width: 66 }, 1440, 810, { y: 19, scale: 0.921 }));
});

test('an opening can recover a compressed blue prefix but rejects gaps and isolated highlights', () => {
  const f = image(120, 60);
  const b = { x: 20, y: 15, width: 66 };
  f.box(21, 20, 6, 2, 70, 104, 114);
  f.box(27, 20, 9, 2, 60, 125, 159);
  assert.equal(Vision.manaFill(f, b), 0);
  assert.equal(Vision.manaFill(f, b, true), 0.242);
  f.box(25, 20, 1, 2, 0, 0, 0);
  assert.equal(Vision.manaFill(f, b, true), 0);
  f.box(25, 20, 1, 2, 70, 104, 114);
  f.box(27, 21, 9, 1, 0, 0, 0);
  assert.equal(Vision.manaFill(f, b, true), 0);
});

test('opening-only alignment recovers paired slot borders without moving bars or inventing a lone item', () => {
  const f = image();
  f.box(492, 55, 456, 4, 30, 155, 168);
  f.box(683, 318, 62, 5, 50, 212, 49);
  for (const dx of [-12, -5]) f.box(683 + dx, 317, 2, 9, 202, 205, 208);
  f.box(655, 331, 123, 33, 156, 146, 141);
  const opening = () => Vision.analyze(f, 100, { openingOnly: true }).bars[0];
  const initial = opening();
  assert.equal(initial.slots, 0);
  for (const x of [679, 703]) {
    f.box(x, 332, 17, 17, 8, 10, 4);
    f.box(x + 2, 334, 13, 13, 185, 192, 229);
    if (x === 679) assert.equal(opening().slots, 0);
  }
  assert.equal(Vision.analyze(f, 100).bars[0].slots, 0);
  const recovered = opening();
  assert.equal(recovered.slots, 2);
  for (const key of ['side', 'x', 'y', 'width', 'star', 'hp_estimate'])
    assert.equal(recovered[key], initial[key]);
});

const hud = { scale: 1.026, y: 56 };
const meter = (x, y, side = 'opponent') => ({ x, y, side, width: 64, slots: 0, fill: 0.95 });
const group = (bars) => Vision.projectFormation(bars, 1440, hud, 1080);
test('a short model between two aligned units gets a tentative same-row cell, on either scale', () => {
  // Only HUD measurements, in detection order. The lower middle bar alone looks like C6.
  const bars = [meter(464, 117), meter(622, 117), meter(547, 144), meter(704, 311, 'board'), meter(1070, 520, 'board')];
  const expected = ['D7', 'D5', 'D6', 'A4', 'D7'];
  assert.equal(Vision.project(bars[2], 1440, hud, 1080).at, 'C6');
  const placed = group(bars);
  assert.deepEqual(placed.map((p) => p.at), expected);
  assert.deepEqual(placed.map((p) => p.uncertain), [false, false, true, false, false]);
  assert.deepEqual(group([...bars].reverse()), [...placed].reverse());
  const small = bars.map((b) => ({ ...b, x: b.x / 2, y: b.y / 2, width: b.width / 2 }));
  assert.deepEqual(Vision.projectFormation(small, 720, { scale: 0.513, y: 28 }, 540), placed);
});

test('respect staggered rows, occupied cells, ambiguous or missing neighbors, and different sides', () => {
  const left = meter(464, 117), right = meter(622, 117), mid = meter(547, 144);
  for (const bars of [
    [meter(573, 144), left, right], // horizontal offset to the next row
    [meter(547, 163), left, right], // full vertical row separation
    [mid, left], [mid, left, { ...right, side: 'board' }],
    [mid, left, { ...right, fill: 0.15 }], [mid, left, right, meter(542, 117)],
    [mid, left, right, { ...left }], [mid, left, right, { ...mid }],
  ]) {
    assert.equal(group(bars)[0].at, 'C6');
  }
});

test('a lone, split, or out-of-order score is left unknown', () => {
  const votes = (...rows) => Vision.consensus(rows.map((damage) => ({ damage }))).values;
  assert.deepEqual(votes([250, 100]), [null, null]);
  assert.deepEqual(votes([220, 20], [221, 20]), [null, 20]);
  assert.deepEqual(votes([240, 360], [240, 360], [230, 18]), [240, null]);
  assert.deepEqual(votes([304, 111], [304, null], [303, 111]), [304, 111]);
});

test('evidence ambiguity abstains even with two near-identical label records', () => {
  const key = [20, 80],
    a = { id: 1, key },
    b = { id: 2, key: [22, 78] };
  assert.equal(Vision.identity(key, [a, b], 0.2), null);
  assert.equal(Vision.identity(key, [a, a], 0.2).id, 1);
  assert.equal(Vision.identity([95, 5], [a], 0.2), null);
  assert.deepEqual(Vision.suggest({}, [], []), []);
  const stats = [{ hp: [700, 1260, 2268], start: 20, cap: 60, cost: 1 }];
  const bar = { hp_estimate: 704, mana_fill: 0.33, star: 1 };
  assert.equal(Vision.suggest(bar, [{ key: 0, id: 42 }], stats, '2-1')[0].id, 42);
  assert.deepEqual(Vision.suggest({ ...bar, star: 3 }, [{ key: 0, id: 42 }], stats), []);
});

function recording({ stage = '2-1', end = 10000, through = 15500, winner = 'board', view = 'normal' } = {}) {
  const a = { x: 690, side: 'board', fill: 1, y: view === 'normal' ? 320 : 230, at: 'A4' };
  const b = { x: 751, side: 'opponent', fill: 1, y: view === 'normal' ? 250 : 366, at: 'A4' };
  return Array.from({ length: 1 + Math.floor(through / 500) }, (_, i) => {
    const time = i * 500;
    const fighting = time >= 1000 && time < end;
    const bars = fighting ? [a, b] : time < end ? [] : [winner === 'board' ? a : b];
    return {
      stage,
      time,
      clock: { fill: time >= 1000 ? 1 - (time - 1000) / 30000 : 0.08 },
      bars,
      damage: time >= end + 500 ? [801, 299] : [],
    };
  });
}

test('clock reset, sustained engagement and stable survivors delimit the round', () => {
  const [r] = Vision.rounds(recording());
  assert.equal(r.start, 1000);
  assert.equal(r.end, 10000);
  assert.equal(r.duration_ms, 9000);
  assert.deepEqual(r.end_range_ms, [9500, 10000]);
  assert.equal(r.outcome, 'board');
  assert.equal(r.opening.bars.length, 2);
  assert.deepEqual(r.damage, [801, 299]);
  assert.equal(Vision.rounds(recording({ winner: 'opponent' }))[0].outcome, 'opponent');
  assert.deepEqual(Vision.rounds(recording({ stage: '2-7' })), []);
  assert.deepEqual(Vision.rounds(recording().map((r) => ({ ...r, bars: r.bars.slice(0, 1) }))), []);
  assert.deepEqual(
    Vision.rounds(
      recording().map((r) => ({
        ...r,
        bars: r.bars.map((b) => (b.side === 'opponent' ? { ...b, fill: 0.15 } : b)),
      }))
    ),
    []
  );
  assert.throws(() => Vision.rounds(recording().reverse()), /递增/);
});

test('a clearer frame after the clock reset is never selected as the deployment', () => {
  const frames = recording();
  const before = JSON.stringify(Vision.rounds(frames)[0].opening);
  const frame = frames[2];
  const extra = { ...frame.bars[0], at: 'D1', star: 3, slots: 3 };
  frames.splice(3, 0, { ...frame, time: 1250, bars: [...frame.bars, extra] });
  const [round] = Vision.rounds(frames);
  assert.equal(round.start, 1000);
  assert.equal(round.opening.time, round.start);
  assert.equal(JSON.stringify(round.opening), before);
});

test('reversed boards, camera cuts and short clips cannot fabricate observations', () => {
  const [scout] = Vision.rounds(recording({ view: 'scouting' }));
  assert.equal(scout.opening, null);
  assert(scout.flags.includes('scouting'));
  const [cut] = Vision.rounds(recording({ through: 9000 }));
  assert.equal(cut.end, null);
  assert.equal(cut.outcome, null);
  assert.deepEqual(cut.damage, []);
  const frames = recording();
  for (const f of frames) if (f.time >= 7000 && f.time < 10000) f.bars = [];
  const [hidden] = Vision.rounds(frames);
  assert.equal(hidden.end, null);
  assert.equal(hidden.outcome, 'board');
  assert.equal(hidden.duration_ms, null);
  assert.deepEqual(hidden.end_range_ms, [6500, 10000]);
  assert(hidden.flags.includes('hidden_end'));
});

test('a multi-second overlay clears before combat really ends', () => {
  const frames = recording({ end: 16000, through: 22000 });
  for (const f of frames) if (f.time >= 6000 && f.time < 11000) f.bars = f.bars.slice(1);
  const [r] = Vision.rounds(frames);
  assert.equal(r.end, 16000);
  assert.equal(r.outcome, 'board');
});

test('a covered reset can be located from deployment without inventing its duration', () => {
  const frames = recording({ end: 13000, through: 19000 }).map((f) => ({ ...f, time: f.time + 6000 }));
  for (const f of frames) if (f.time < 9700) f.clock = null;
  for (let i = 0; i < 12; i++)
    frames.unshift({
      time: 5500 - 500 * i,
      clock: { fill: 1 - (5500 - 500 * i) / 6000 },
      stage: '2-1',
      bars: [],
      damage: [],
    });
  const [r] = Vision.rounds(frames);
  assert.equal(r.start, 6000);
  assert.equal(r.outcome, 'board');
  assert(r.flags.includes('hidden_start'));
  assert.equal(r.duration_ms, null);
  assert.equal(r.opening, null);
});

test('densify only a short settlement and keep results independent of score reading', async () => {
  const frames = recording();
  for (const f of frames) if (f.time !== 10500) f.damage = [];
  const results = Vision.rounds(frames);
  assert.deepEqual(results[0].damage, [null, null]);
  const seen = [];
  const extra = await Vision.refineScores(frames, results, async (time) => {
    seen.push(time);
    return { time, damage: time > 10350 && time < 10600 ? [801, 299] : [] };
  });
  assert.equal(new Set(seen).size, extra);
  assert(!seen.includes(10500));
  assert.deepEqual(results[0].damage, [801, 299]);
  assert(!results[0].flags.includes('no_score'));
  assert.equal(results[0].outcome, 'board');
  assert.equal(results[0].end, 10000);
  assert.equal(await Vision.refineScores(frames, results, () => assert.fail('already stable')), 0);
});

test('in combat a unit can cross the middle, keeping its individual bar height through item changes', () => {
  const point = (x, y, slots = 0) => Vision.boardPoint({ ...meter(x, y, 'board'), slots }, 1440, hud, 1080);
  const anchor = Vision.barOffset(point(704, 311), 31);
  assert.equal(Vision.combatCell(point(704, 311), anchor).cell, 31);
  assert.equal(Vision.combatCell(point(661, 156), anchor).cell, 9);
  assert.equal(Vision.combatCell(point(622, 111), anchor).cell, 2);
  assert.equal(Vision.combatCell(point(622, 91, 1), anchor).cell, 2);
  assert.equal(Vision.combatCell(point(44, 85), anchor), null);
  const middle = point(547, 144);
  assert.equal(Vision.combatCell(middle, Vision.barOffset(middle, 1)).cell, 1);
});
