import test from 'node:test';
import assert from 'node:assert/strict';
import { openingColors } from '../web/opening-labels.mjs';
import { auditReferences, groupsOf, readJson, referencesAt } from '../tools/opening_frames.mjs';
import { features, receipt, rebuildReferences, referenceFrame } from '../tools/opening_references.mjs';

const { clips, rounds } = readJson('data/observations.json');
const groups = groupsOf(clips, readJson('data/splits.json'));
const { heroes, items } = readJson('data/catalog.json');
const manifest = readJson('tools/opening_exemplars.json');
const source = { match: 'cola12', clip: 'A', stage: '2-2', time: 154600 };
const bar = {
  side: 'board',
  at: 'D3',
  star: 2,
  fill: 1,
  slots: 1,
  width: 62,
  x: 12,
  y: 24,
  keys: { unit: Array(304).fill(2), gear: [Array(256).fill(3)] },
};
const fixture = () => ({
  schema: 'debug-exemplars/1',
  sources: [{ ...source }],
  unit: [[receipt(source, 'unit', { key: bar.keys.unit, star: bar.star }), heroes[0].id]],
  gear: [[receipt(source, 'gear', { key: bar.keys.gear[0] }), items[0].id]],
});
const frame = (_, time) => ({ time, width: 1440, height: 900, bars: [bar] });
const setup = { dir: '.', clips, rounds, groups, heroes, items, read: frame };

test('the shipped extension equals the reviewed numerical receipts, with each original game audited', () => {
  const { sources, unit, gear } = openingColors;
  auditReferences(openingColors, groups, rounds);
  assert.doesNotMatch(
    JSON.stringify(manifest),
    /cola06|"H"|"I"|timed_items|score_keys|outcome|data:image|\.png/
  );
  assert.deepEqual(Object.keys(manifest).sort(), ['gear', 'schema', 'sources', 'unit']);
  assert.deepEqual(
    sources.slice(4),
    manifest.sources.map(({ icons, ...s }) => s)
  );
  assert.deepEqual([...new Set(sources.map((s) => s.match))].sort(), [
    'cola12',
    'cola21',
    'mumu19',
    'xppp18',
  ]);
  const used = new Set();
  for (const [kind, rows] of Object.entries({ unit, gear })) {
    const expected = new Map(manifest[kind]);
    assert.equal(expected.size, manifest[kind].length);
    for (const row of rows.filter((r) => r.ref >= 4)) {
      const digest = receipt(sources[row.ref], kind, row);
      assert.equal(expected.get(digest), row.id);
      assert((kind === 'unit' ? heroes : items).some((v) => v.id === row.id));
      assert(expected.delete(digest));
      used.add(row.ref);
    }
    assert.equal(expected.size, 0);
  }
  assert.equal(used.size, manifest.sources.length);
});

test('unapproved clips, post-match records, timestamps and duplicate sources fail before the first decode', async () => {
  let reads = 0;
  const read = () => {
    reads++;
    throw Error('unexpected decode');
  };
  const invalid = [
    { ...source },
    { ...source, time: 155001 },
    { ...source, time: 153999 },
    { ...source, time: 154400.5 },
    { ...source, match: 'cola06' },
    { match: 'mumu19', clip: 'T', stage: '2-2', time: 44100 },
  ];
  for (const clip of ['H', 'I']) {
    const { stage, start_ms } = rounds.find((r) => r.clip === clip);
    invalid.push({ match: groups.get(clip).match, clip, stage, time: start_ms, icons: [[20, 20, 16]] });
  }
  for (const s of invalid) {
    const data = fixture();
    data.sources.push(s);
    await assert.rejects(rebuildReferences(data, { ...setup, read, pixels: read }), /不合规/);
  }
  const dirty = structuredClone(groups);
  dirty.get('A').rounds.find((v) => v.stage === '2-2').has_post_match_info = true;
  await assert.rejects(rebuildReferences(fixture(), { ...setup, groups: dirty, read }), /不合规/);
  const cut = structuredClone(groups);
  cut.get('A').end = 155000;
  await assert.rejects(rebuildReferences(fixture(), { ...setup, groups: cut, read }), /不合规/);
  for (const icons of [[], 'oops', [[0, 1]], [[1, 1, 100]], [[0, NaN, 12]]]) {
    const bad = fixture();
    bad.sources[0].icons = icons;
    await assert.rejects(rebuildReferences(bad, { ...setup, pixels: read }), /取样/);
  }
  assert.equal(reads, 0);
});

test('aliases of a holdout file and invalid original timestamps cannot masquerade as debug', () => {
  const splits = readJson('data/splits.json');
  const alias = structuredClone(clips);
  alias.A.file = clips.H.file;
  const conflict = structuredClone(splits);
  conflict.matches.find((m) => m.match_id === 'cola12').clips.find((c) => c.clip === 'A').file = alias.A.file;
  assert.throws(() => groupsOf(alias, conflict), /冲突/);
  for (const edit of [
    { offset_s: -1 },
    { offset_s: undefined },
    { exclude_tail_ms: 200000 },
    { negative_control: true },
  ])
    assert.throws(() => groupsOf({ ...clips, A: { ...clips.A, ...edit } }, splits), /冲突/);
  const duplicate = structuredClone(splits);
  duplicate.matches[0].rounds.push(duplicate.matches[0].rounds[0]);
  assert.throws(() => groupsOf(clips, duplicate), /重复/);
});

test('only unique, reviewed features survive and a changed decode cannot silently relabel another unit', async () => {
  const data = fixture();
  const reads = [];
  const rebuilt = await rebuildReferences(data, {
    ...setup,
    read: (file, time) => {
      reads.push(time);
      return frame(file, time);
    },
  });
  assert.deepEqual(reads, [154600, 154420, 154170]);
  assert.equal(rebuilt.unit.length, 1);
  assert.equal(rebuilt.gear.length, 1);
  assert.equal(rebuilt.unit[0].ref, 0);
  assert.doesNotMatch(JSON.stringify(rebuilt), /"side"|"at"|"x"|"y"|"slots"/);
  assert.deepEqual([...features({ bars: [bar, bar] })], []);
  assert.deepEqual([...features({ bars: [{ ...bar, at: null }] })], []);
  await assert.rejects(referenceFrame('.', 155001, 155000, frame), /非战前/);
  await assert.rejects(
    referenceFrame('.', 154500, 155000, (f, t) => frame(f, t + 1)),
    /不可用/
  );
  for (const change of [
    (x) => x.unit.push(x.unit[0]),
    (x) => {
      x.unit[0][1] = -1;
    },
    (x) => {
      x.gear[0][0] = '0'.repeat(64);
    },
    (x) => {
      x.gear[0][0] = x.unit.pop()[0];
    },
    (x) => {
      x.sources[0].time--;
    },
    (x) => {
      x.schema = 'unreviewed';
    },
  ]) {
    const tampered = fixture();
    change(tampered);
    await assert.rejects(rebuildReferences(tampered, setup), /审核|参考/);
  }
});

test('matching the same round, earlier rounds, and other games are distinct diagnostics across clip offsets', () => {
  const bank = {
    sources: [
      { match: 'cola12', clip: 'A', stage: '2-2', time: 154600 },
      { match: 'cola12', clip: 'B', stage: '2-5', time: 157000 },
      { match: 'cola12', clip: 'B', stage: '2-5', time: 157600 },
      { match: 'cola12', clip: 'B', stage: '2-6', time: 234100 },
      { match: 'xppp18', clip: 'X', stage: '2-1', time: 115333 },
    ],
    unit: [0, 1, 2, 3, 4].map((ref) => ({ id: ref + 1, ref })),
  };
  bank.gear = [...bank.unit];
  auditReferences(bank, groups, rounds);
  const check = (scope, stage, expected) => {
    const selected = referencesAt(bank, groups, 'B', 157437, scope, stage);
    for (const kind of ['unit', 'gear'])
      assert.deepEqual(
        selected[kind].map((x) => x.ref),
        expected
      );
  };
  check('library', '2-5', [0, 1, 4]);
  check('past', '2-5', [0, 4]);
  check('past', null, [4]);
  check('other', '2-5', [4]);
  const before = referencesAt(bank, groups, 'A', 154600, 'library', '2-2').unit;
  bank.unit[1].id = 9999;
  assert.deepEqual(referencesAt(bank, groups, 'A', 154600, 'library', '2-2').unit, before);
  assert.throws(() => referencesAt(bank, groups, 'B', 157437, 'unknown'), /无效/);
});
