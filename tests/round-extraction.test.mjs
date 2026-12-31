import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractRecording } from '../tools/round_extraction.mjs';
import { Vision } from '../web/vision.mjs';
import { roundExample as example } from '../web/round-example.mjs';

test('the CLI exposes a separate trajectory mode without changing legacy frame export', () => {
  const text = execFileSync(
    process.execPath,
    [fileURLToPath(new URL('../tools/analyze_recording.mjs', import.meta.url)), '--help'],
    { encoding: 'utf8' }
  );
  assert.match(text, /--trajectories/);
  assert.match(text, /--frames/);
});

test('CLI extraction ignores H tutorial ids and independently projects existing measurements', async () => {
  const { first, samples, step, result } = structuredClone(example);
  const round = { ...result, flags: [], end_range_ms: null };
  const frames = [
    first,
    ...samples.map((s) => ({ time: s.ms + first.time, stage: first.stage, bars: s.bars })),
  ];
  const recording = await extractRecording(frames, [round], 1000 / step, async () => null);
  const [data] = recording.rounds;
  assert.equal(recording.schema, 'jcc-recording/1');
  assert.equal(data.schema, 'jcc-round-trace/1');
  assert.equal(data.source, 'recording');
  assert.equal(data.start_ms, 47750);
  assert(data.roster.every((p) => p.hero === null));
  assert.equal(data.roster[0].hero, data.roster[1].hero);
  assert.equal(data.coverage.window, 203);
  assert.equal(data.coverage.hp_read, 201);
  assert.equal(data.frames.find((f) => f.at_ms === 8000).units[1].hp_pct, null);
  assert.equal(data.frames.find((f) => f.at_ms === 8000).units[1].at, 'D5');
  assert.equal(data.frames.at(-1).at_ms, 27468);
  assert(data.coverage.failed_rereads > 0);
  assert.doesNotMatch(JSON.stringify(recording), /"keys"|"file"|"prediction"|"actorIds"/);
});

test('skipped rounds preserve ordering and empty data never fabricates a fight', async () => {
  const list = [
    { flags: ['scouting'], stage: '2-1', start: 1000 },
    { flags: ['hidden_start'], stage: '2-2', start: 30000 },
    { flags: [], stage: '2-3', start: 56000 },
  ];
  const never = async () => assert.fail('must not decode for missing opening');
  const { rounds } = await extractRecording([], list, 2, never);
  assert.deepEqual(
    rounds.map((r) => r.unavailable),
    ['scouting', 'hidden_start', 'no_opening']
  );
  assert.deepEqual((await extractRecording([], [], 4, never)).rounds, []);
  await assert.rejects(extractRecording([], [], 5, never), /采样/);
});

const width = 1440,
  height = 1080;
function imageAt(ms) {
  const data = new Uint8ClampedArray(4 * width * height);
  const box = (x, y, w, h, r, g, b) => {
    for (let v = y; v < y + h; v++)
      for (let col = x; col < x + w; col++) data.set([r, g, b, 255], 4 * (width * v + col));
  };
  const meter = (x, y, side, length, badge = true) => {
    box(x, y - 2, length, 5, ...(side === 'board' ? [50, 212, 49] : [226, 115, 46]));
    if (badge) for (const dx of [-12, -5]) box(x + dx, y - 3, 2, 9, 202, 205, 208);
  };
  const len = ms < 1000 ? 85 : Math.round(456 * (1 - (ms - 1000) / 30000));
  box(948 - len, 55, len, 4, 30, 155, 168);
  if (ms >= 1000) {
    meter(683, 320, 'board', ms >= 5500 ? 35 : 58);
    if (ms < 7000) {
      meter(464, 117, 'opponent', 60);
      meter(603, 120, 'opponent', ms < 3000 ? 58 : 31, ms !== 3000);
    }
  }
  return { data, width, height };
}

test('synthetic RGBA clock, ranks, obscured health meter and settlement are decoded without a user video', async () => {
  const read = async (ms, hints = []) => {
    const pixels = imageAt(ms);
    const f = Vision.analyze(pixels, ms, { labels: true });
    f.fills = hints.map((h) => Vision.trackedFill(pixels, h));
    return f;
  };
  const frames = [];
  for (let ms = 0; ms <= 10000; ms += 500) frames.push(await read(ms));
  const rounds = Vision.rounds(frames);
  assert.equal(rounds.length, 1);
  const [data] = (await extractRecording(frames, rounds, 2, read)).rounds;
  assert.equal(data.start_ms, 1000);
  assert.equal(data.result.duration_ms, 6000);
  assert.equal(data.result.outcome, 'board');
  assert.equal(data.roster.length, 3);
  assert.equal(data.coverage.lane_reads, 1);
  const gap = data.frames.find((f) => f.source_ms === 3000);
  assert.equal(gap.units.find((u) => u.hp_source === 'lane').hp_pct, 50);
  assert(data.coverage.supplemental_frames > 0);
});

// Use only the generated test signal. The four temporal boundaries fail if
// the decoder returns a future frame for a request between native timestamps.
test('FFmpeg end-to-end at 8 fps keeps the 1 s start and measures the 3 s occlusion at 50%', async (t) => {
  if (['ffmpeg', 'ffprobe'].some((cmd) => spawnSync(cmd, ['-version']).status !== 0))
    return t.skip('no local FFmpeg');
  const dir = mkdtempSync(join(tmpdir(), 'jcc-synthetic-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'diagnostic-only.mkv');
  const ff = spawn(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgba',
      '-video_size',
      width + 'x' + height,
      '-framerate',
      '8',
      '-i',
      'pipe:0',
      '-an',
      '-c:v',
      'ffv1',
      '-level',
      '3',
      '-pix_fmt',
      'bgr0',
      file,
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] }
  );
  const finished = once(ff, 'close');
  for (let ms = 0; ms <= 10000; ms += 125) {
    if (!ff.stdin.write(imageAt(ms).data)) await once(ff.stdin, 'drain');
  }
  ff.stdin.end();
  assert.equal((await finished)[0], 0);
  const script = fileURLToPath(new URL('../tools/analyze_recording.mjs', import.meta.url));
  const run = (...args) =>
    JSON.parse(execFileSync(process.execPath, [script, file, ...args], { encoding: 'utf8' }));
  const fresh = run('--trajectories');
  assert.equal(fresh.schema, 'jcc-recording/1');
  assert.equal(fresh.rounds.length, 1);
  const [data] = fresh.rounds;
  assert.equal(data.start_ms, 1000);
  assert.equal(data.frames.at(-1).source_ms, 7000);
  assert.equal(data.coverage.regular_frames, 13);
  assert.equal(data.coverage.supplemental_frames, 2);
  assert.equal(data.coverage.lane_reads, 1);
  const focus = data.frames.find((f) => f.source_ms === 3000);
  assert.equal(focus.at_ms, 2000);
  assert.equal(focus.units.find((u) => u.hp_source === 'lane').hp_pct, 50);
  assert.doesNotMatch(JSON.stringify(fresh), /diagnostic-only|jcc-synthetic-|"keys"|"image"/);
  const old = run('--frames', '--seconds', '3');
  assert.equal(old.schema, 'jcc-vision/1');
  assert.equal(old.fps, 3);
  assert.equal(old.frames.length, 9);
  assert.equal(old.file, 'diagnostic-only.mkv');
  assert(!('opening_candidates' in data));

  const out = fileURLToPath(new URL('../out/', import.meta.url));
  mkdirSync(out, { recursive: true });
  const crops = mkdtempSync(join(out, 'synthetic-crops-'));
  t.after(() => rmSync(crops, { recursive: true, force: true }));
  const dumped = run('--dump-crops', crops);
  const manifest = JSON.parse(readFileSync(join(crops, 'manifest.json'), 'utf8'));
  assert.equal(manifest.schema, 'opening-candidates/1');
  const [row] = manifest.rounds;
  assert.equal(row.start_ms, 1000);
  assert.equal(row.source_ms, 1000);
  assert.equal(row.bars.length, 3);
  assert.deepEqual(dumped.rounds[0].roster, data.roster);
  assert.equal(dumped.rounds[0].opening_candidates.length, 3);
  row.bars[0].candidates = [{ heroId: 1554, score: 0.99 }];
  const reply = join(dir, 'reply.json');
  writeFileSync(reply, JSON.stringify(manifest));
  const injected = run('--candidates', reply).rounds[0];
  const [first] = injected.opening_candidates;
  assert(first.candidates.some((c) => c.heroId === 1554 && c.reason.includes('本地模型')));
  // An unmarked, featureless meter gives no numerical evidence.
  assert.equal(injected.roster[0].hero, null);
  assert.doesNotMatch(JSON.stringify(injected), /\.png|"keys"|unit_crop|item_crops/);
});
