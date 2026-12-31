import test from 'node:test';
import assert from 'node:assert/strict';
import { GridVideo } from '../web/grid-video.mjs';
import { Vision } from '../web/vision.mjs';
import { RoundGrid } from '../web/round-grid.mjs';
import { RoundData } from '../web/round-data.mjs';
import { openingColors } from '../web/opening-labels.mjs';

const reader = GridVideo.create({
  Vision,
  RoundGrid,
  RoundData,
  openingColors,
  heroes: new Map(),
  items: new Set(),
});
const bar = (side, x, y, fill = 0.48) => ({ side, x, y, width: 62, star: 1, slots: 0, fill });
const clipped = (time) => ({
  time,
  stage: null,
  clock: null,
  width: 1440,
  height: 1080,
  bars: [bar('opponent', 444, 120), bar('board', time < 1000 ? 684 : 725, time < 1000 ? 320 : 262)],
});

test('a clipped battle with no timer, low HP and a midline crossing is playable without any lineup', async () => {
  const read = async (ms) => clipped(ms);
  const scan = await reader.scan(2750, read);
  assert.equal(scan.segments.length, 1);
  assert.equal(scan.segments[0].partial, true);
  const data = await reader.extract(scan, 0, read);
  assert.equal(data.start_ms, 0);
  assert.equal(data.roster.length, 2);
  assert(!data.roster.some((u) => u.hero));
  assert.equal(data.frames[0].units[1].cell, 31);
  assert.equal(data.frames.at(-1).units[1].cell, 24);
  assert.equal(data.frames[0].units[0].hp_pct, 48);
  assert.equal(data.result.outcome, null);
  assert(!JSON.stringify(data).includes('prediction'));
});

test('a positive video start is neither backdated nor duplicated on the scan clock', async () => {
  for (const firstMs of [100, 250, 713, 1000]) {
    const calls = [];
    const read = async (t) => {
      assert(t >= firstMs);
      calls.push(t);
      return clipped(t);
    };
    const scan = await reader.scan(2750, read, { firstMs });
    assert.equal(calls[0], firstMs);
    assert.equal(calls[1], (Math.floor(firstMs / 250) + 1) * 250);
    assert.deepEqual(calls, [...new Set(calls)]);
    assert.equal(scan.segments[0].start, firstMs);
    const result = await reader.extract(scan, 0, read);
    assert.equal(result.start_ms, firstMs);
    assert.equal(result.frames[0].source_ms, firstMs);
  }
  await assert.rejects(reader.scan(5000, clipped, { firstMs: 4950 }), /太短/);
  await assert.rejects(reader.scan(3000, (t) => clipped(t + 1), { firstMs: 100 }), /准确读取/);
});

test('no board, a single false hit, and an aborted scan do not yield a sample', async () => {
  for (const t of [500, -1]) {
    const scan = await reader.scan(2900, async (ms) =>
      ms === t ? clipped(ms) : { ...clipped(ms), bars: [] }
    );
    assert.deepEqual(scan.segments, []);
  }
  const control = new AbortController();
  let calls = 0;
  await assert.rejects(
    reader.scan(
      20000,
      async (ms) => {
        calls++;
        control.abort();
        return clipped(ms);
      },
      { signal: control.signal }
    ),
    { name: 'AbortError' }
  );
  assert.equal(calls, 1);
});

test('a camera cut splits clips; samples and identities never bridge a long empty gap', async () => {
  const read = async (ms) => (ms >= 2000 && ms < 5000 ? { ...clipped(ms), bars: [] } : clipped(ms));
  const scan = await reader.scan(7500, read);
  assert.equal(scan.segments.length, 2);
  const a = await reader.extract(scan, 0, read);
  const b = await reader.extract(scan, 1, read);
  assert(a.start_ms + a.duration_ms < 5000);
  assert.equal(b.start_ms, 5000);
  assert.equal(b.frames[0].units[1].cell, 24);
  assert.equal(b.frames[0].units[1].half, 'opponent');
  assert.equal(b.roster[1].side, 'board');
});

test('standalone HTML embeds 94 bundled portraits, supports --no-art, and keeps no API calls or implicit demo', async () => {
  const { buildGridConverter } = await import('../tools/build_grid_converter.mjs');
  const { execFileSync } = await import('node:child_process');
  const page = buildGridConverter();
  const script = page.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  execFileSync(process.execPath, ['--input-type=module', '--check'], { input: script });
  assert.doesNotMatch(
    page,
    /__MODULES__|__THEME__|__CATALOG__|__PORTRAITS__|<script[^>]+src=|fetch\s*\(|\/api\/v1|XMLHttpRequest|localStorage|autoPredict|模拟胜率|https?:\/\/|["']demo["']\s*:/
  );
  assert.match(page, /connect-src 'none'/);
  assert.match(page, /下载 GIF 动图/);
  assert.match(page, /id="art-open"/);
  assert.match(page, /viewer\/portraits/);
  assert.match(page, /id="cast-options"/);
  const bundled = page.match(/const bundledPortraits=(\[[\s\S]*?\]);/)?.[1];
  assert.ok(bundled, 'bundledPortraits JSON must be embedded');
  const pairs = JSON.parse(bundled);
  assert.equal(pairs.length, 94);
  for (const [id, uri] of pairs) {
    assert.equal(typeof id, 'number');
    assert.match(uri, /^data:image\/png;base64,iVBOR/);
  }
  const plain = buildGridConverter(null, { noArt: true });
  assert.doesNotMatch(plain, /data:image\/(png|webp|jpeg);base64,[a-zA-Z0-9+/=]{30}/);
  assert.doesNotMatch(page, /location.hash === '#demo'\) testClip/);
  const signal = Buffer.from('deliberately included synthetic sample');
  assert(buildGridConverter(signal).includes(signal.toString('base64')));
  assert(!page.includes(signal.toString('base64')));
});

test('synthetic pixels go from first clock reset to the last visible team, with two independent meters', async () => {
  const width = 1440,
    height = 1080;
  const pixels = { width, height, data: new Uint8ClampedArray(4 * width * height) };
  const box = (x, y, w, h, color) => {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) pixels.data.set([...color, 255], 4 * (width * j + i));
  };
  const read = async (ms, hints = []) => {
    pixels.data.fill(0);
    const clock = ms < 1000 ? 85 : Math.round(456 * (1 - (ms - 1000) / 30000));
    box(948 - clock, 55, clock, 4, [30, 155, 168]);
    const bar = (x, y, ally, hp, mp, badge = true) => {
      box(x, y - 2, hp, 5, ally ? [50, 212, 49] : [226, 115, 46]);
      box(x, y + 5, mp, 3, [25, 110, 192]);
      if (badge) for (const dx of [-12, -5]) box(x + dx, y - 3, 2, 9, [202, 205, 208]);
    };
    if (ms >= 1000) {
      bar(683, 320, true, ms >= 5500 ? 24 : 58, ms >= 5500 ? 31 : 0);
      if (ms < 7000) {
        bar(464, 117, false, 60, 0);
        bar(603, 120, false, ms >= 3000 ? 31 : 58, ms >= 3000 ? 16 : 0, ms !== 3000);
      }
    }
    const f = Vision.analyze(pixels, ms, { labels: true });
    f.fills = hints.map((h) => Vision.trackedFill(pixels, h));
    f.manaFills = hints.map((h) => Vision.manaFill(pixels, h));
    return f;
  };
  const scan = await reader.scan(10100, read);
  assert.equal(scan.segments.length, 1);
  const d = await reader.extract(scan, 0, read);
  assert.equal(d.duration_ms, 6000);
  assert.equal(d.start_ms, 1000);
  assert.equal(d.frames[0].units[2].mana_pct, 0);
  const lane = d.frames.find((f) => f.source_ms === 3000).units[1];
  assert.equal(lane.hp_source, 'lane');
  assert.equal(lane.mana_pct, 25.8);
  assert.equal(lane.hp_pct, 50);
  const injured = d.frames.find((f) => f.source_ms === 5500).units[2];
  assert.equal(injured.mana_pct, 50);
  assert.equal(injured.hp_pct, 38.7);
  assert.equal(d.coverage.mana_read, d.coverage.window);
  assert.equal(d.coverage.mana_read_pct, 100);
});
