// Shared numeric pipeline. Its only input is a frame reader; in the standalone
// page that reader decodes a local Blob. No editor, simulator, or stored labels.
export const GridVideo = (() => {
  const tiles = Array.from({ length: 56 }, (_, cell) => {
    const row = Math.floor(cell / 7);
    return {
      cell,
      side: row > 3 ? 'board' : 'opponent',
      at: 'DCBAABCD'[row] + (row > 3 ? 1 + (cell % 7) : 7 - (cell % 7)),
    };
  });
  const bothSides = (f) =>
    ['opponent', 'board'].every((side) => f.bars.some((b) => b.side === side && b.fill > 0));

  // A clip need not include the clock reset. Bound these *visible intervals*
  // separately and never label one a complete round or infer its outcome.
  function visibleIntervals(frames) {
    const segments = [];
    let first = null,
      last = null,
      both = null,
      count = 0,
      stage = null;
    function finish() {
      if (first && count >= 2 && last.time - first.time >= 200)
        segments.push({ partial: true, start: first.time, end: last.time, stage });
      first = last = both = stage = null;
      count = 0;
    }
    for (const f of frames) {
      if (
        first &&
        (f.time - both.time > 1500 || f.time - first.time > 45000 || (stage && f.stage && stage !== f.stage))
      )
        finish();
      if (bothSides(f)) {
        first ??= f;
        stage ??= f.stage;
        both = f;
        count++;
      }
      if (first && f.bars.length) last = f;
    }
    finish();
    return segments;
  }

  function create({ Vision, RoundGrid, RoundData, openingColors, heroes, items }) {
    function label(first, options) {
      return RoundGrid.labelFirst(first, Vision, openingColors, heroes, items, options);
    }
    function game(motion, r, example = false, points) {
      points ??= motion.partial
        ? motion.first.bars.map((b) => ({ ...b, items: [] }))
        : example
          ? RoundGrid.exampleOpening(motion.first)
          : label(motion.first);
      const projected = RoundGrid.track(motion, points, tiles, Vision);
      const stage = motion.first.stage || (motion.partial ? r?.stage : null);
      return { r, motion, points, projected, example, label: stage };
    }
    const trace = (...args) => RoundData.collect(game(...args), tiles);

    async function scan(duration, read, { signal, progress, firstMs = 0 } = {}) {
      if (!Number.isSafeInteger(firstMs) || firstMs < 0 || !Number.isFinite(duration) || duration - firstMs < 250)
        throw Error('录像太短，至少需要两帧能看清双方血条的画面。');
      const end = Math.floor(duration) - 1,
        step = duration < 5000 ? 250 : 500;
      const count = Math.ceil(end / step);
      const frames = [];
      // A delayed track has no picture at zero. Keep its true first
      // timestamp and resume on the regular grid without duplicating it.
      for (let i = Math.floor(firstMs / step); i <= count; i++) {
        signal?.throwIfAborted();
        const t = Math.max(firstMs, Math.min(i * step, end));
        const f = await read(t);
        signal?.throwIfAborted();
        if (f?.time !== t) throw Error('无法准确读取时间，请换用可定位的本地视频。');
        frames.push(f);
        progress?.('查找对战画面', i + 1, count + 1);
      }
      const rounds = Vision.rounds(frames);
      const segments = [];
      for (const [i, r] of rounds.entries()) {
        const next = rounds[i + 1]?.start;
        if (r.flags.includes('scouting')) continue;
        if (!r.flags.includes('hidden_start') && RoundGrid.firstFrame(r.start, frames)) {
          segments.push({
            start: r.start,
            end: Math.min(
              r.end ?? r.end_range_ms?.[0] ?? r.start + 45000,
              next == null ? end : next - 1,
              end
            ),
            stage: r.stage,
            round: r,
            next,
          });
        } else {
          const stop = Math.min(r.end ?? r.start + 45000, next ?? Infinity);
          segments.push(...visibleIntervals(frames.filter((f) => f.time >= r.start && f.time <= stop)));
        }
      }
      if (!rounds.length) segments.push(...visibleIntervals(frames));
      return { frames, segments };
    }

    async function readRound(frames, coarse, next, fps, read, options = {}) {
      const { progress, signal, readOpening = read } = options;
      const bounds = await RoundGrid.refineBounds(frames, coarse, read);
      const r = bounds?.round ?? coarse;
      if (!bounds) return { r };
      // Resolve the opening before tracking. Only the appearance reader can
      // provide its pixels. In-memory callers may already have the exact frame.
      const t = r.start;
      const sample = options.readOpening
        ? await readOpening(t)
        : (bounds.extra.find((f) => f.time === t) ?? frames.find((f) => f.time === t));
      const start = sample && RoundGrid.firstFrame(t, [sample]);
      if (!start) return { r };
      const first = await RoundGrid.poolOpening(start, readOpening, Vision);
      const external = await options.onOpening?.(first);
      const points = label(first, { ...options, external });
      bounds.extra.push(first);
      const aligned = await RoundGrid.alignedMotion(frames, bounds, next, fps, read, (n, total) =>
        progress?.('读取站位与血条', n, total)
      );
      if (!aligned?.first) return { r };
      const g = game(await refine(aligned, read, { progress, signal }), r, false, points);
      if (options.memory) RoundGrid.rememberOpening(options.memory, t, points);
      options.onPoints?.(first, points);
      return g;
    }
    function refine(motion, read, { progress, signal }) {
      return RoundGrid.refineMotion(motion, tiles, Vision, read, {
        signal,
        progress: (n, total) => progress?.('复查遮挡位置', n, total),
      });
    }
    async function partialMotion(frames, segment, fps, read, { progress, signal }) {
      const { start, end } = segment;
      const known = new Map(frames.filter((f) => f.time >= start && f.time <= end).map((f) => [f.time, f]));
      const origin = known.get(start);
      if (!origin || !bothSides(origin)) return null;
      const bars = origin.bars
        .filter((b) => b.fill > 0)
        .map((b) => {
          const landing = Vision.combatCell(Vision.boardPoint(b, origin.width, origin.clock, origin.height));
          return {
            ...b,
            startCell: landing?.cell,
            at: tiles[landing?.cell]?.at ?? null,
            uncertain: landing?.uncertain ?? true,
          };
        });
      const first = { ...origin, bars };
      const samples = [],
        count = Math.ceil(((end - start) * fps) / 1000);
      for (let i = 1; i <= count; i++) {
        signal?.throwIfAborted();
        const t = Math.min(start + Math.round((i * 1000) / fps), end);
        const f = known.get(t) ?? (await read(t));
        const visible = f?.time === t && (!f.stage || !segment.stage || segment.stage === f.stage);
        samples.push({ ms: t - start, bars: visible ? f.bars.filter((b) => b.fill > 0) : [] });
        progress?.('读取可见片段', i, count);
      }
      return refine({ first, samples, step: 1000 / fps, duration: end - start, partial: true }, read, {
        progress,
        signal,
      });
    }
    async function extract({ frames, segments }, index, read, options = {}) {
      const { signal, fps = 4 } = options;
      const segment = segments[index];
      if (!segment) throw Error('没找到连续的双方血条。请选一段棋盘和血条都清晰可见的横屏录像。');
      if (!(fps >= 1 && fps <= 4)) throw Error('采样率需为每秒 1 到 4 次。');
      signal?.throwIfAborted();
      let g;
      if (segment.round) g = await readRound(frames, segment.round, segment.next, fps, read, options);
      if (!g?.motion) {
        const motion = await partialMotion(frames, segment, fps, read, options);
        if (motion) g = game(motion, { stage: segment.stage });
      }
      signal?.throwIfAborted();
      if (!g?.motion || g.projected.filter((f) => f.units.length > 0).length < 2)
        throw Error('这个片段没有足够的格子读数。请换一个回合或更清晰的录像。');
      const data = RoundData.collect(g, tiles);
      if (g.motion.partial) data.partial = true;
      return data;
    }
    return { scan, extract, trace, readRound };
  }
  return { create, tiles };
})();
