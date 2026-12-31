import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GridAnimation } from '../web/grid-animation.mjs';
import { GridVideo } from '../web/grid-video.mjs';
import { Vision } from '../web/vision.mjs';
import { RoundGrid } from '../web/round-grid.mjs';
import { RoundData } from '../web/round-data.mjs';
import { openingColors } from '../web/opening-labels.mjs';
import { roundExample } from '../web/round-example.mjs';

const catalog = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url)));
const names = new Map(catalog.heroes.map((h) => [h.id, h.name]));
const reader = GridVideo.create({
  Vision,
  RoundGrid,
  RoundData,
  openingColors,
  heroes: names,
  items: new Set(),
});
const trace = () => reader.trace(roundExample, roundExample.result, true);
const piece = (snapshot, n) => snapshot.pieces.find((p) => p.instance === n);

test('the 2-1 board keeps two separate namesakes, an uncertain D5 and a genuinely unread HP', () => {
  const data = trace();
  const before = JSON.stringify(data);
  const animation = GridAnimation.prepare(data, names);
  assert.equal(animation.duration, 27468);
  assert.equal(animation.frames.length, 56);
  const shot = animation.at(8490);
  assert.equal(shot.pieces.length, 5);
  assert.equal(piece(shot, 1).label, '萨勒芬妮');
  assert.equal(piece(shot, 2).label, '萨勒芬妮');
  assert.equal(piece(shot, 1).cell, 0);
  assert.equal(piece(shot, 2).cell, 2);
  assert.equal(piece(shot, 2).state, 'occlusion');
  assert.equal(piece(shot, 2).hp, null);
  assert.equal(piece(animation.at(8500), 2).hp, 29.7);
  assert.equal(piece(animation.at(10500), 2), undefined);
  assert.equal(animation.at(Infinity).pieces.length, 1);
  assert.equal(JSON.stringify(data), before);
});

test('visual easing moves only a neighboring instance, never its measured HP or an unknown identity', () => {
  const data = trace();
  const animation = GridAnimation.prepare(data, names);
  const a = piece(animation.at(500), 4);
  const b = piece(animation.at(1000), 4);
  const mid = piece(animation.at(750), 4);
  assert.equal(a.cell, 31);
  assert.equal(b.cell, 24);
  assert.equal(mid.cell, 31);
  assert(mid.y < a.y && mid.y > b.y);
  assert.equal(mid.hp, a.hp);
  assert.equal(piece(animation.at(750, false), 4).y, a.y);
  assert.equal(animation.at(-5).ms, 0);
  assert.equal(animation.at(27470).ms, 27468);
  data.frames[2].units[3].cell = 55;
  assert.equal(piece(GridAnimation.prepare(data, names).at(750), 4).y, a.y);
  data.frames[2].units[3].cell = null;
  data.frames[2].units[3].state = 'missing';
  assert.equal(piece(GridAnimation.prepare(data, names).at(750), 4).y, a.y);
});

test('import accepts single and grouped observation traces, never silently substitutes an example', () => {
  const data = trace();
  data.roster[1].hero = null;
  const group = { schema: 'jcc-recording/1', rounds: [{ unavailable: 'scouting' }, data] };
  assert.deepEqual(GridAnimation.traces(group), [data]);
  assert.deepEqual(GridAnimation.traces(data), [data]);
  assert.equal(piece(GridAnimation.prepare(data, names).at(0), 2).label, '2 号');
  for (const invalid of [
    {},
    { schema: 'jcc-recording/1', rounds: [] },
    { ...data, frames: [] },
    { ...data, duration_ms: Infinity },
  ])
    assert.throws(() => GridAnimation.traces(invalid));
  const bad = structuredClone(data);
  bad.frames[2].at_ms = 1;
  assert.throws(() => GridAnimation.traces(bad));
  const offGrid = structuredClone(data);
  offGrid.frames[0].units[0].cell = 56;
  assert.throws(() => GridAnimation.traces(offGrid));
});

test('movement around a hex edge is smooth without replacing an uncertain observation', () => {
  const data = trace();
  const mid = structuredClone(data.frames[1]);
  mid.at_ms = 750;
  mid.source_ms = data.start_ms + 750;
  mid.units[3].uncertain = true;
  data.frames.splice(2, 0, mid);
  const animation = GridAnimation.prepare(data, names);
  const p = piece(animation.at(750), 4);
  assert.equal(p.cell, 31);
  assert.equal(p.uncertain, true);
  assert.equal(p.y, (piece(animation.at(500), 4).y + piece(animation.at(1000), 4).y) / 2);
  assert.equal(piece(animation.at(750, false), 4).y, piece(animation.at(500), 4).y);
});

test('a moving obstruction keeps a numbered route, without inventing a cell or either reading', () => {
  const data = structuredClone(roundExample);
  data.samples[2].bars = data.samples[2].bars.filter((b) => b.star !== 2);
  const animation = GridAnimation.prepare(reader.trace(data, data.result, true), names);
  const snapshot = animation.at(1600);
  assert.equal(piece(snapshot, 4), undefined);
  const [p] = snapshot.gaps;
  assert.deepEqual([p.instance, p.from, p.to], [4, 24, 9]);
  assert.equal(p.cell, null);
  assert.equal(p.hp, null);
  assert.equal(p.mana, null);
  assert.equal(animation.at(2000).gaps.length, 0);
});
