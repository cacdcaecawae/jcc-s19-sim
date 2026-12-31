import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { roundExample } from '../web/round-example.mjs';
import { RoundGrid as R } from '../web/round-grid.mjs';
import { Vision } from '../web/vision.mjs';

const tiles = Array.from({ length: 56 }, (_, cell) => {
  const row = Math.floor(cell / 7);
  return {
    cell,
    side: row > 3 ? 'board' : 'opponent',
    at: 'DCBAABCD'[row] + (row > 3 ? 1 + (cell % 7) : 7 - (cell % 7)),
  };
});
const sample = (ms) => roundExample.samples.find((s) => s.ms === ms);
const motion = () => ({ ...structuredClone(roundExample), duration: roundExample.samples.at(-1).ms });
const track = (m, points = m.first.bars) => R.track(m, points, tiles, Vision);
const msAt = (frames, ms) => frames.find((f) => f.ms === ms);
const missing = (f, id = 1) => f.units.find((u) => u.id === id);

function lane(side = 'opponent', len = 23, width = 64) {
  const w = 180,
    h = 80,
    x = 38,
    y = 36;
  const data = new Uint8ClampedArray(w * h * 4);
  const box = (left, top, dx, dy, r, g, b) => {
    for (let j = 0; j < dy; j++)
      for (let i = 0; i < dx; i++) data.set([r, g, b, 255], 4 * ((y + top + j) * w + x + left + i));
  };
  box(-x, -y, w, h, 223, 186, 156);
  box(-2, -6, width + 4, 17, 16, 15, 18);
  const color = side === 'opponent' ? [226, 115, 46] : [50, 212, 49];
  box(0, -2, len, 5, ...color);
  const image = { data, width: w, height: h };
  const hint = { side, x, y, width };
  return { box, image, hint, read: () => Vision.trackedFill(image, hint), color };
}

test('a tracked lane uses the visible edge on the original frame despite missing star markers and overlays', () => {
  for (const side of ['board', 'opponent']) {
    for (const len of [5, 23, 42, 64]) {
      const line = lane(side, len);
      if (len > 10) line.box(5, -3, 4, 7, 50, 135, 249);
      if (len > 30) line.box(17, -2, 1, 5, 8, 9, 9);
      assert.equal(line.read(), Math.round((len * 1000) / 64) / 1000);
      assert.equal(
        Vision.trackedFill(line.image, { ...line.hint, side: side === 'board' ? 'opponent' : 'board' }),
        null
      );
    }
  }
  const line = lane('opponent', 32);
  line.box(0, 0, 64, 1, 63, 128, 255);
  assert.equal(line.read(), 0.5);
  line.box(0, -2, 64, 5, 236, 113, 41);
  assert.equal(line.read(), 1); // healing is not constrained by another sample
});

test('no percentage for an unreadable edge, a wrong color, a menu, a shield, two islands or a clipped frame', () => {
  for (const [name, change] of Object.entries({
    covered: (l) => l.box(15, -3, 14, 7, 64, 128, 242),
    hidden: (l) => l.box(0, -3, 64, 7, 15, 15, 15),
    shield: (l) => l.box(23, -2, 26, 5, 242, 242, 242),
    second: (l) => l.box(38, -2, 14, 5, ...l.color),
    frame: (l) => l.box(-1, -6, 66, 3, 209, 184, 145),
    clipped: (l) => {
      l.hint.x = -5;
    },
    missing: (l) => {
      l.image.data = new Uint8Array(2);
    },
    short: (l) => l.box(2, -2, 21, 5, 12, 12, 15),
  })) {
    const line = lane();
    change(line);
    assert.equal(line.read(), null, name);
  }
});

function reader(m, requests, alter = () => {}) {
  return async (time, hints = []) => {
    const ms = time - m.first.time;
    requests.push({ ms, hints });
    const near = sample(ms < 8000 ? 7500 : ms < 9000 ? 8500 : ms < 10000 ? 9500 : ms < 13000 ? 12500 : 13500);
    const frame = {
      time,
      stage: m.first.stage,
      bars: structuredClone(near.bars),
      fills: hints.map(() => null),
    };
    if (ms >= 7800 && ms <= 8200) frame.bars.find((b) => b.x === 622).fill = ms < 8000 ? 0.375 : 0.313;
    alter(frame, ms, hints);
    return frame;
  };
}

test('only short gaps trigger bounded rereads, timestamps stay real and only the requested crop may repair HP', async () => {
  const m = motion(),
    original = structuredClone(m),
    requests = [];
  const patched = await R.refineMotion(
    m,
    tiles,
    Vision,
    reader(m, requests, (f, ms, hints) => {
      if (ms === 8000) {
        assert.deepEqual(hints, [{ x: 622, y: 117, width: 64, side: 'opponent' }]);
        f.fills = [0.359];
      }
    })
  );
  assert.deepEqual(m, original);
  assert.equal(patched.first, m.first);
  assert.equal(patched.samples, m.samples);
  assert.equal(patched.result, m.result);
  assert.equal(requests.filter((r) => r.ms === 8000).length, 1);
  const frames = track(patched);
  const u = missing(msAt(frames, 8000));
  assert.equal(u.fill, 0.359);
  assert.equal(u.hpSource, 'lane');
  assert(u.uncertain);
  assert.equal(msAt(frames, 8000).detected, 4);
  assert.equal(missing(msAt(frames, 13000), 2).fill, null);
  assert.deepEqual(
    frames.filter((f) => !f.supplemental).map((f) => f.ms),
    track(m).map((f) => f.ms)
  );
  assert(requests.length <= 36);
  assert(requests.every(({ ms }, i) => ms > 0 && ms < m.duration && (!i || ms > requests[i - 1].ms)));
  const reordered = track(patched, [...m.first.bars].reverse());
  assert.equal(missing(msAt(reordered, 8000), 3).fill, 0.359);
  const corrected = structuredClone(m.first.bars);
  corrected[1].at = 'D4';
  assert(!msAt(track(patched, corrected), 8000).units.some((p) => p.hpSource === 'lane'));
});

test('neighboring samples get their own timestamps, baseline gaps and independent discrepancy rules are preserved', async () => {
  const m = motion();
  const patched = await R.refineMotion(m, tiles, Vision, reader(m, []));
  const frames = track(patched);
  assert.deepEqual(
    frames.filter((f) => !f.supplemental),
    track(m)
  );
  assert.equal(missing(msAt(frames, 8000)).fill, null);
  assert.equal(missing(msAt(frames, 7875)).fill, 0.375);
  assert.equal(missing(msAt(frames, 8125)).fill, 0.313);
  assert.equal(R.readAt(frames, 8490, m.step).ms, 8125);
  assert.equal(R.readAt(frames, 8000, m.step).ms, 8000);
  assert.equal(msAt(frames, 8125).supplemental, true);
  assert.equal(msAt(frames, 8125).targetMs, 8000);
  const prediction = {
    duration_ms: 9000,
    opening: { tick_ms: 250 },
    replay: { frames: Array.from({ length: 37 }, () => ({ actors: [{ hp: 1, cell: 4 }] })) },
  };
  assert.equal(
    R.firstSeparation(
      frames.filter((f) => f.ms >= 7500 && f.ms <= 8500),
      [null, 0],
      prediction,
      500
    ),
    null
  );
});

test('no cross-stage, duplicate, incomplete or empty extra frames, no read on clean motion, abort is immediate', async () => {
  const m = motion();
  for (const alter of [
    (f) => {
      f.stage = '2-2';
      f.fills = [0.5];
    },
    (f) => {
      f.time += 1;
      f.fills = [0.5];
    },
    (f) => {
      f.bars = [];
    },
    (f) => {
      f.bars = f.bars.slice(0, 2);
    },
    (f) => {
      f.bars.push({ ...f.bars[0] });
    },
    (f) => {
      f.fills = [-1];
      f.bars = [];
    },
  ]) {
    const patched = await R.refineMotion(m, tiles, Vision, reader(m, [], alter));
    assert.deepEqual(track(patched), track(m));
  }
  const clean = { ...m, samples: m.samples.slice(0, 6) };
  const requests = [];
  assert.deepEqual(track(await R.refineMotion(clean, tiles, Vision, reader(clean, requests))), track(clean));
  assert.equal(requests.length, 0);
  const c = new AbortController();
  await assert.rejects(
    R.refineMotion(
      m,
      tiles,
      Vision,
      reader(m, requests, () => c.abort()),
      { signal: c.signal }
    ),
    { name: 'AbortError' }
  );
  assert.equal(requests.length, 1);
  await assert.rejects(R.refineMotion(m, tiles, Vision, reader(m, requests), { signal: c.signal }), {
    name: 'AbortError',
  });
  assert.equal(requests.length, 1);
  const calls = [];
  await R.refineMotion(m, tiles, Vision, reader(m, calls), { budget: 2 });
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map((c) => c.ms),
    [8000, 13000]
  );
});

test('an optional seek failure keeps the original measurements and stops further seeks', async () => {
  const m = motion();
  const result = await R.refineMotion(m, tiles, Vision, async () => {
    throw Error('decoder timeout');
  });
  assert.deepEqual(track(result), track(m));
  assert.equal(result.review.requested, 1);
  assert.equal(result.review.failed, 1);
  assert(result.review.skipped > 0);
  const mismatch = await R.refineMotion(
    m,
    tiles,
    Vision,
    reader(m, [], (f) => {
      f.bars = f.bars.map((b) => ({ ...b, x: b.x + 190 }));
      f.fills = [0.5];
    })
  );
  assert.deepEqual(track(mismatch), track(m));
});

test('the actual scanner and tracker share a single in-memory decoder, with no video or browser', async () => {
  const m = motion(),
    saved = [];
  const requests = [], openingReads = [];
  const node = new (class extends EventTarget {
    duration = 120;
    videoWidth = 1440;
    videoHeight = 1080;
    readyState = 4;
    now = 0.1;
    set src(_) {
      this.dispatchEvent(new Event('loadeddata'));
    }
    set currentTime(t) {
      this.now = t;
      this.dispatchEvent(new Event('seeked'));
    }
    get currentTime() {
      return this.now;
    }
    pause() {}
    removeAttribute() {}
    load() {}
  })();
  const canvas = {
    getContext: () => ({ drawImage() {}, getImageData: () => ({ ms: Math.round(node.currentTime * 1000) }) }),
  };
  const label = {};
  const ctx = {
    AbortController,
    actions: {},
    changes: {},
    inputs: {},
    tiles,
    setTimeout,
    clearTimeout,
    limit: (x, a, b) => Math.min(b, Math.max(x, a)),
    evidence: { name: 'synthetic', url: 'memory:' },
    modal: { open: false },
    document: { createElement: (tag) => (tag === 'video' ? node : canvas) },
    $: (q) => (q === '#round-progress-label' ? label : null),
    drawScanProgress() {},
    renderRoundView() {},
    savedTraceFrames: () => [],
    resetRoundView() {},
    prepareRoundView: (results) => saved.push(...results),
    RoundGrid: { ...R, refineBounds: async () => ({ round: m.result }), alignedMotion: async () => m },
    Vision: {
      ...Vision,
      analyze: (pixels, t, config) => {
        if (config?.openingOnly) {
          assert.equal(t, pixels.ms);
          assert(t <= m.first.time);
          openingReads.push(t);
          return { ...structuredClone(m.first), time: t };
        }
        if (t < 10000) {
          assert(t >= 100);
          assert.equal(t, pixels.ms);
          return { time: t, width: m.first.width, height: m.first.height, bars: [] };
        }
        const ms = t - m.first.time;
        return {
          time: t,
          stage: m.first.stage,
          bars: structuredClone(sample(ms <= 8000 ? 7500 : 8500).bars),
        };
      },
      trackedFill: (pixels, hint) => {
        requests.push([pixels.ms, hint.x]);
        return pixels.ms === m.first.time + 8000 ? 0.359 : null;
      },
      rounds: () => [m.result],
      refineScores: async () => 0,
    },
  };
  const code = readFileSync(new URL('../web/capture.js', import.meta.url), 'utf8');
  vm.runInNewContext(code + '\nglobalThis.scan=scan;', ctx);
  await ctx.scanVideo(0, 5, 2);
  assert.equal(ctx.scan.report.start_ms, 100);
  assert.equal(saved.length, 1);
  assert.equal(openingReads[0], m.first.time);
  const output = saved[0].motion;
  assert.equal(missing(msAt(track(output), 8000)).fill, 0.359);
  assert.deepEqual(requests[0], [m.first.time + 8000, 622]);
  assert.match(label.textContent, /复核遮挡/);
  assert.equal(ctx.scan.report.extra_samples, output.review.requested);
  assert.equal(ctx.scan.job, null);
});
