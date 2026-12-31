import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { openingColors } from '../web/opening-labels.mjs';
import { roundExample } from '../web/round-example.mjs';
import { RoundGrid } from '../web/round-grid.mjs';
import { Vision } from '../web/vision.mjs';

const load = (name) => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const catalog = JSON.parse(load('data/catalog.json'));
const tiles = Array.from({ length: 56 }, (_, cell) => {
  const row = Math.floor(cell / 7);
  return {
    cell,
    side: row > 3 ? 'board' : 'opponent',
    at: 'DCBAABCD'[row] + (row > 3 ? 1 + (cell % 7) : 7 - (cell % 7)),
  };
});

function page(example) {
  const messages = [],
    requests = [];
  const env = {
    actions: {},
    changes: {},
    inputs: {},
    document: new EventTarget(),
    $: () => null,
    scan: { report: null },
    evidence: {},
    tiles,
    RoundGrid,
    Vision,
    openingColors,
    heroes: new Map(catalog.heroes.map((h) => [h.id, h])),
    items: new Map(catalog.items.map((e) => [e.id, e])),
    roundExample: example,
    clone: structuredClone,
    go: async () => {},
    notify: (msg) => messages.push(msg),
    state: { request: { profile: 'tft-19.1c', seed: 331, board: [{ hero: 1553 }] } },
    api: async (method, request) => {
      assert.equal(method, 'replay');
      requests.push(structuredClone(request));
      let actor = 0;
      const units = (side) => request[side].map((p) => ({ actor: actor++, id: p.hero, at: p.at }));
      return {
        opening: { tick_ms: 250, board: units('board'), opponent: units('opponent') },
        replay: { frames: [] },
        duration_ms: 0,
      };
    },
  };
  vm.runInNewContext(
    load('web/round-view.js') +
      `
    Object.assign(globalThis, { currentDuel, async run() {
      const g = currentDuel();
      await predictRound(g,g.points,g.label,false);
    } });
  `,
    env
  );
  return { env, messages, requests };
}

test('tutorial runs the same replay call from the actual first frame, independently from later observations', async () => {
  const alternate = structuredClone(roundExample);
  alternate.result = {
    ...alternate.result,
    stage: '5-3',
    outcome: 'board',
    duration_ms: 7520,
    damage: [1111, 1],
    scores: [],
    start: 0,
    end: 7520,
  };
  alternate.samples = [{ ms: 7520, bars: [] }];
  const payloads = [];
  for (const fixture of [roundExample, alternate]) {
    const { env, requests } = page(fixture);
    await env.actions.roundExample();
    await env.run();
    assert.equal(requests.length, 1);
    payloads.push(requests[0]);
    assert.equal(env.currentDuel().projected.length, fixture.samples.length + 1);
    assert.equal(env.currentDuel().projected[0].units.length, 5);
    assert.deepEqual(env.state.request.board, [{ hero: 1553 }]);
  }
  assert.deepEqual(payloads[0], payloads[1]);
  const req = payloads[0];
  assert.equal(req.seed, 0);
  assert.equal(req.round, '2-1');
  assert.equal(req.profile, 'jcc-19.4');
  assert.deepEqual(req.board, [
    { hero: 1554, at: 'A4', star: 2, items: [] },
    { hero: 1562, at: 'D7', star: 1, items: [] },
  ]);
  assert.deepEqual(req.opponent.map((p) => p.at).sort(), ['D5', 'D6', 'D7']);
  assert(!JSON.stringify(req).includes('timed_items'));
});

test('example contains only the observed source and never a stored forecast or raw image', () => {
  const { first, samples, step, result } = roundExample;
  assert.deepEqual(Object.keys(roundExample).sort(), ['first', 'result', 'samples', 'step']);
  assert.equal(first.time, result.start);
  assert.equal(result.duration_ms, result.end - result.start);
  assert.equal(samples.at(-1).ms, result.duration_ms);
  assert.equal(step, 500);
  assert(!JSON.stringify(roundExample).includes('data:'));
  assert.equal(first.bars.length, 5);
  assert(first.bars.every((b) => !b.hero && !b.items && !b.timed_items && !b.keys));
  assert.equal(first.reviewed.length, 5);
  assert(first.reviewed.every((r) => Object.keys(r).sort().join() === 'at,hero,side'));
  assert.equal(first.bars.find((b) => b.at === 'D6').uncertain, true);
  assert(samples.length > 50 && samples.length < 60);
  let t = 0;
  for (const s of samples) {
    assert(s.ms > t && s.ms - t <= step);
    t = s.ms;
    assert(
      s.bars.every((b) =>
        Object.keys(b).every((k) => ['x', 'y', 'width', 'side', 'fill', 'star', 'slots'].includes(k))
      )
    );
  }
  assert.equal(result.outcome, 'opponent');
  assert.deepEqual(result.damage, [1085, 767]);
  assert.deepEqual(
    result.scores.map((s) => s.at),
    ['D7', 'A4']
  );
});

test('opening an example never replaces an active file, live scan, imported measurement or frozen result', async () => {
  for (const occupied of [
    { evidence: { node: {} } },
    { scan: { job: {} } },
    { scan: { report: {} } },
    { state: { metrics: {} } },
  ]) {
    const { env, requests, messages } = page(roundExample);
    Object.assign(env, occupied);
    await env.actions.roundExample();
    assert.equal(messages.length, 1);
    assert.equal(env.currentDuel(), undefined);
    assert.equal(requests.length, 0);
  }
});

test('the exported opening is the original replay body even after picking a hero or reassigning the scoreboard', async () => {
  const { env, requests } = page(roundExample);
  const files = [];
  env.download = (name, value) => files.push({ name, value: structuredClone(value) });
  await env.actions.roundExample();
  assert.throws(() => env.actions.exportOpening(), /请先用首帧预测/);
  await env.run();
  const game = env.currentDuel();
  game.focus = 2;
  game.elapsed = 13500;
  game.damageActors = [1, 0];
  game.r.damage = [1234, 111];
  game.points[0].hero = 1234;
  game.points[0].items.push(2001);
  env.actions.exportOpening();
  assert.equal(files.length, 1);
  assert.match(files[0].name, /2-1.*0/);
  assert.deepEqual(files[0].value, requests[0]);
  assert.deepEqual(Object.keys(files[0].value).sort(), [
    'board',
    'opponent',
    'profile',
    'round',
    'seed',
    'star',
  ]);
});
