import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openingExchange, readCandidates, outputDirectory } from '../tools/opening_candidates.mjs';
import { pixelsAt } from '../tools/opening_frames.mjs';
import { itemTemplates, validateItems } from '../tools/item_templates.mjs';
import { RoundGrid } from '../web/round-grid.mjs';
import { Vision } from '../web/vision.mjs';
import { openingColors } from '../web/opening-labels.mjs';

const out = fileURLToPath(new URL('../out/', import.meta.url));
const temp = (t) => {
  mkdirSync(out, { recursive: true });
  const dir = mkdtempSync(join(out, 'candidates-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const noFFmpeg = spawnSync('ffmpeg', ['-version']).status !== 0;
const png = (data, size) =>
  execFileSync(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      size,
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      '-f',
      'image2pipe',
      '-c:v',
      'png',
      'pipe:1',
    ],
    { input: data }
  );
const pixels = () => {
  const data = Buffer.alloc(160 * 160 * 4);
  for (let i = 0; i < data.length; i += 4)
    data.set([Math.floor(i / 4) % 160, i % 640 < 320 ? 32 : 202, Math.floor(i / 640), 255], i);
  return { width: 160, height: 160, data };
};

test(
  'dump only below out/, never follow symlinks or overwrite earlier observations',
  { skip: noFFmpeg },
  (t) => {
    const dir = temp(t);
    assert.throws(() => outputDirectory(join(out, '..', 'web')), /out/);
    assert.throws(() => outputDirectory(out), /out/);
    symlinkSync(dir, join(dir, 'link'));
    assert.throws(() => outputDirectory(join(dir, 'link', 'nested')), /符号链接/);
    const first = {
      time: 2000,
      width: 160,
      height: 160,
      stage: '2-1',
      bars: [
        {
          side: 'board',
          at: 'A1',
          x: 40,
          y: 30,
          width: 62,
          star: 1,
          slots: 1,
          hp_estimate: 650,
          mana_fill: 0.625,
          timed_items: ['forbidden'],
        },
      ],
      damage: [999],
      score_keys: [[1]],
      outcome: 'board',
    };
    const exchange = openingExchange({
      dump: dir,
      pixels: (time) => {
        assert.equal(time, first.time);
        return pixels();
      },
    });
    exchange.onOpening(first);
    exchange.finish();
    assert.throws(() => exchange.onOpening(first), /EEXIST/);
    const raw = readFileSync(join(dir, 'manifest.json'), 'utf8');
    assert.doesNotMatch(raw, /timed_items|damage|score_keys|forbidden|outcome|data:image|hp_estimate/);
    const json = JSON.parse(raw),
      row = json.rounds[0],
      bar = row.bars[0];
    for (const path of [bar.unit_crop, ...bar.item_crops])
      assert.equal(readFileSync(join(dir, path)).toString('ascii', 1, 4), 'PNG');
    bar.candidates = [{ heroId: 1562, score: 0.99 }];
    bar.itemCandidates[0] = [{ itemId: 1007, score: 0.99 }];
    const candidates = join(dir, 'predictions.json');
    writeFileSync(candidates, JSON.stringify(json));
    const reply = openingExchange({ candidates, pixels });
    const external = reply.onOpening({ ...first, outcome: 'opponent', damage: [] });
    reply.finish();
    const [predicted] = RoundGrid.labelFirst(
      first,
      Vision,
      openingColors,
      new Set(openingColors.stats.map((h) => h.id)),
      new Set([1007]),
      { external }
    );
    assert.equal(predicted.hero, 1562);
    assert.deepEqual(predicted.items, [1007]);
    assert.match(predicted.candidates[0].reason, /本地模型/);
    const swapped = openingExchange({ candidates, pixels });
    assert.throws(() => swapped.onOpening({ ...first, bars: [{ ...first.bars[0], at: 'B1' }] }), /不匹配/);
    const unmatched = openingExchange({ candidates, pixels });
    assert.throws(() => unmatched.finish(), /不匹配/);
    const changed = openingExchange({
      candidates,
      pixels: () => {
        const img = pixels();
        img.data.fill(0);
        return img;
      },
    });
    assert.throws(() => changed.onOpening(first), /不匹配/);
    for (const bad of [
      { ...row, source_ms: 2001 },
      { ...row, timed_items: [] },
      { ...row, damage: [111] },
      { ...row, bars: [{ ...bar, candidates: [{ heroId: 1562, score: 2 }] }] },
      { ...row, bars: [{ ...bar, candidates: [{ heroId: 777777, score: 1 }] }] },
      { ...row, bars: [{ ...bar, candidates: [...bar.candidates, ...bar.candidates] }] },
      { ...row, bars: [{ ...bar, itemCandidates: [] }] },
    ]) {
      writeFileSync(candidates, JSON.stringify({ ...json, rounds: [bad] }));
      assert.throws(() => readCandidates(candidates), /不匹配/);
    }
  }
);

test(
  'FFmpeg keeps the prior presentation timestamp just before a frame boundary',
  { skip: noFFmpeg },
  (t) => {
    const file = join(temp(t), 'timing.mkv');
    const input = Buffer.concat([20, 100, 180, 220].map((v) => Buffer.alloc(96 * 80 * 3, v)));
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-nostdin',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-s',
        '96x80',
        '-framerate',
        '8',
        '-i',
        'pipe:0',
        '-c:v',
        'ffv1',
        '-pix_fmt',
        'bgr0',
        file,
      ],
      { input }
    );
    for (const [t, expected] of [
      [0, 20],
      [124, 20],
      [125, 100],
      [249, 100],
      [250, 180],
      [374, 180],
    ]) {
      assert.equal(pixelsAt(file, t, 96, 80).data[0], expected);
    }
    // The second track fixes movie time zero. fps must never fill the first
    // track's missing opening with its first, later presentation timestamp.
    const delayed = join(temp(t), 'late.mkv');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-nostdin',
      '-itsoffset',
      '0.125',
      '-i',
      file,
      '-i',
      file,
      '-map',
      '0:v:0',
      '-map',
      '1:v:0',
      '-c',
      'copy',
      delayed,
    ]);
    assert.equal(pixelsAt(delayed, 0, 96, 80), null);
    assert.equal(pixelsAt(delayed, 124, 96, 80), null);
    assert.equal(pixelsAt(delayed, 125, 96, 80).data[0], 20);
  }
);

test(
  'icon directory matches catalog ids and aliases, not duplicate dummy art or arbitrary files',
  { skip: noFFmpeg },
  (t) => {
    const dir = temp(t);
    const image = png(pixels().data, '160x160');
    writeFileSync(join(dir, 'DA_Component_BFSword.png'), image);
    writeFileSync(join(dir, 'ignore.txt'), 'ignored');
    const table = itemTemplates(dir);
    assert.equal(table.schema, 'opening-items/1');
    assert.equal(table.gear.length, 1);
    assert.equal(table.gear[0].id, 1001);
    assert.equal(table.gear[0].key.length, 256);
    assert.doesNotMatch(JSON.stringify(table), /png|data:image|BFSword/);
    assert.throws(() => validateItems({ ...table, gear: [{ id: 999999, key: table.gear[0].key }] }));
    writeFileSync(join(dir, '1002.png'), image);
    assert.throws(() => itemTemplates(dir), /重复/);
  }
);
