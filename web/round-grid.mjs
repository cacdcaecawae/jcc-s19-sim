// Geometry and time only. No API, editor state, forecast, outcome or scoreboard
// is available to the visual tracker. The browser injects the same Vision used by the CLI.
export const RoundGrid = (() => {
  const activeStage = (stage) => /^[2-8]-[12356]$/.test(stage);
  const teams = ['board', 'opponent'];
  const visible = (bar) => Number.isFinite(bar.fill) && bar.fill > 0 && bar.fill <= 1;
  const keyOf = (p) => p.side + '/' + p.at;

  // The coarse scan can be almost a full sample late. Search only between
  // adjacent samples bracketing a visible change, without choosing a prettier
  // lineup. A hidden clock or an inconsistent ending keeps the coarse bounds.
  async function refineBounds(frames, round, read) {
    const first = frames.findIndex((f) => f.time === round.start);
    const last = frames.findIndex((f) => f.time === round.end);
    const boundary = async (index, predicate) => {
      let low = frames[index - 1],
        high = frames[index];
      if (
        !low ||
        !high ||
        predicate(low) !== false ||
        predicate(high) !== true ||
        high.time - low.time > 1001
      )
        return null;
      while (high.time - low.time > 24) {
        const t = Math.floor((high.time + low.time) / 2);
        const frame = await read(t);
        if (frame?.time !== t) return null;
        const next = predicate(frame);
        if (next == null) return null;
        if (next) high = frame;
        else low = frame;
      }
      return high === frames[index] ? null : high;
    };
    if (round.flags.some((k) => k === 'hidden_start' || k === 'scouting')) return null;
    const opening = await boundary(first, (f) => (f.clock?.fill ?? 0) >= 0.88);
    const ending =
      round.outcome && round.end != null && round.end_range_ms?.[0] === frames[last - 1]?.time
        ? await boundary(last, (f) => {
            const seen = teams.filter((side) => f.bars.some((b) => b.side === side && b.fill >= 0.1));
            return seen.length === 2 ? false : seen.length === 1 && seen[0] === round.outcome ? true : null;
          })
        : null;
    const start = opening?.time ?? round.start;
    const end = ending?.time ?? round.end;
    return {
      round: { ...round, start, end, duration_ms: round.duration_ms == null ? null : end - start },
      extra: [opening, ending].filter(Boolean),
    };
  }

  // Choose only the sampled start. Never borrow a cleaner, later picture when
  // the clock, the camera or the opening is hidden.
  function firstFrame(start, frames) {
    const frame = frames.find((f) => f.time === start);
    if (!frame) return null;
    const bars = frame.bars.filter((b) => visible(b) && b.fill > 0.65);
    const middle = teams.map((side) => {
      const group = bars.filter((b) => b.side === side);
      return group.reduce((s, b) => s + b.y, 0) / group.length;
    });
    if (!(middle[0] > middle[1])) return null;
    return {
      time: start,
      stage: frame.stage,
      bars,
      clock: frame.clock,
      width: frame.width,
      height: frame.height,
    };
  }

  // A strict allowlist also strips timed items and any extra fields on a
  // serialized detection. Slot counts alone cannot resolve equipment.
  function requestOf(points, { round, profile, seed }) {
    if (!activeStage(round)) throw Error('请确认开局回合');
    const req = { profile, seed, round, star: 1, board: [], opponent: [] };
    const occupied = new Set();
    for (const [i, p] of points.entries()) {
      const label = '第 ' + (i + 1) + ' 枚棋子';
      if (!teams.includes(p.side) || !/^[A-D][1-7]$/.test(p.at)) throw Error('请核对' + label + '的格子');
      if (occupied.has(keyOf(p))) throw Error('同一方的 ' + p.at + ' 重复，请核对站位');
      occupied.add(keyOf(p));
      if (!Number.isInteger(p.hero) || p.hero < 1 || ![1, 2, 3].includes(p.star))
        throw Error('请补全' + label + '的名字与星级');
      const items = (p.items || []).filter(Boolean);
      if (items.length < p.slots && !p.gearChecked) throw Error('请核对' + label + '的装备');
      if (items.length > 3 || items.some((id) => !Number.isInteger(id) || id < 1))
        throw Error('请核对' + label + '的装备');
      req[p.side].push({ hero: p.hero, star: p.star, at: p.at, items });
    }
    if (teams.some((s) => !req[s].length)) throw Error('请先补齐双方棋子');
    return req;
  }

  function reviewField(p, points) {
    if (!p.at || points.some((q) => p !== q && keyOf(p) === keyOf(q))) return 'at';
    if (!p.hero) return 'hero';
    if (!p.star) return 'star';
    if (!p.gearChecked && p.items.filter(Boolean).length < p.slots) {
      for (let i = 0; i < 3; i++) if (!p.items[i]) return 'item' + i;
    }
    return null;
  }
  function missing(points) {
    return points.filter((p) => reviewField(p, points)).length;
  }

  // The clock detector locates the cutoff. From here on we accept only an
  // exact start and a short, backwards-only sequence of stable observations.
  // Keep the start's boxes, instance order, equipment slots and stage.
  async function poolOpening(first, read, vision) {
    if (!first || !Number.isSafeInteger(first.time)) return null;
    const tracks = first.bars.map((b) => [b]);
    const prior = [];
    const continuous = first.bars.map(
      (b) => !!b.keys?.unit && !!b.at && first.bars.filter((p) => keyOf(p) === keyOf(b)).length === 1
    );
    // Avoid the brief zoom and buff animation just before a full clock.
    // A paused, non-reset opening still uses the nearest earlier frame.
    const reset = first.clock?.fill >= 0.88;
    for (const dt of reset ? [430, 560, 780] : [180, 430, 780]) {
      const t = first.time - dt;
      if (t < 0 || !continuous.some(Boolean)) break;
      let f;
      try {
        f = await read(t);
      } catch (error) {
        // Preroll is optional. A seek failure must not discard the exact
        // opening, continue beyond a gap, or swallow cancellation.
        if (error.name === 'AbortError') throw error;
        break;
      }
      if (
        !f ||
        f.time !== t ||
        f.time > first.time ||
        f.width !== first.width ||
        f.height !== first.height ||
        (first.stage && f.stage && first.stage !== f.stage)
      )
        break;
      prior.push(f);
      for (const [i, b] of first.bars.entries()) {
        if (!continuous[i]) continue;
        const same = f.bars.filter((p) => p.side === b.side && p.at === b.at);
        const p = same[0];
        if (
          same.length !== 1 ||
          p.star !== b.star ||
          p.slots !== b.slots ||
          !(p.fill > 0.65) ||
          Math.abs(p.width - b.width) > 2 ||
          Math.hypot(p.x - b.x, p.y - b.y) > b.width * 0.14 ||
          vision.unitSimilarity(p.keys?.unit, b.keys.unit, false) < 0.42 ||
          (b.slots && b.keys.gear?.length !== b.slots) ||
          b.keys.gear?.some((_, slot) => !vision.sameSlot(b.keys, p.keys, slot))
        ) {
          continuous[i] = false;
          continue;
        }
        tracks[i].push(p);
      }
    }
    const bars = tracks.map((list) => {
      const b = list[0];
      if (list.length === 1) return b;
      const pool = (select) => {
        const keys = list.map(select);
        if (keys.some((k) => !k || k.length !== keys[0]?.length)) return keys[0];
        return keys[0].map((_, n) => Math.round(keys.reduce((sum, k) => sum + k[n], 0) / keys.length));
      };
      const keys = { ...b.keys, unit: pool((q) => q.keys.unit) };
      // Retain the observed poses alongside the average only for this
      // opening. Neither the reference table nor memory stores the set.
      if (list.length >= 3) keys.poses = list.map((q) => q.keys.unit);
      // A shifted match confirms continuity, but averaging unaligned
      // probes would blur the icon. Keep the exact opening in that case.
      if (b.keys.shifts) {
        keys.shifts = b.keys.shifts.map((probes, slot) =>
          list.every((q) => vision.iconSimilarity(q.keys.gear[slot], b.keys.gear[slot]) >= 0.9)
            ? probes.map((_, i) => pool((q) => q.keys.shifts?.[slot]?.[i]))
            : probes
        );
        keys.gear = keys.shifts.map((probes) => probes[0]);
      }
      const median = (k) => {
        const sorted = list
          .map((q) => q[k])
          .filter(Number.isFinite)
          .sort((a, b) => a - b);
        return sorted.length >= 3 ? sorted[sorted.length >> 1] : b[k];
      };
      const hp = median('hp_estimate');
      const before = list.slice(1);
      const activated =
        reset &&
        b.slots > 0 &&
        before.length >= 2 &&
        hp > 0 &&
        b.hp_estimate > hp * 1.05 &&
        before.every(
          (p, i) =>
            prior[i].clock?.fill <= 0.2 && p.hp_estimate > 0 && Math.abs(p.hp_estimate - hp) <= hp * 0.045
        ) &&
        vision.unitSimilarity(b.keys.unit, before[0].keys.unit, false) >= 0.65 &&
        vision.unitSimilarity(before[0].keys.unit, before[1].keys.unit, false) >= 0.65;
      return {
        ...b,
        keys,
        pooled: list.length,
        ...(activated ? { hudHpGain: b.hp_estimate - hp } : {}),
        hp_estimate: hp,
        mana_fill: median('mana_fill'),
      };
    });
    // A disappearing bar can make the remaining roster look complete. Only
    // flag stable extra cells seen on BOTH immediately preceding samples.
    // Neither the first-frame observations nor the raw trace gains a unit.
    const gaps = [];
    if (prior.length >= 2) {
      for (const side of teams) {
        const group = (list) => list.filter((b) => b.side === side && b.at && b.fill > 0.65);
        const [near, earlier] = prior.slice(0, 2).map((f) => group(f.bars));
        const now = bars.filter((b) => b.side === side);
        if (Math.min(near.length, earlier.length) <= now.length) continue;
        for (const b of near) {
          if (now.some((p) => p.at === b.at) || near.filter((p) => p.at === b.at).length !== 1) continue;
          const found = earlier.filter((p) => p.at === b.at);
          const p = found[0];
          if (
            found.length !== 1 ||
            p.star !== b.star ||
            p.slots !== b.slots ||
            Math.hypot(p.x - b.x, p.y - b.y) > b.width * 0.14
          )
            continue;
          const { at, star, slots, keys, hp_estimate, mana_fill } = b;
          gaps.push({
            side,
            at,
            star,
            slots,
            keys,
            hp_estimate,
            mana_fill,
            source_ms: prior[0].time,
            uncertain: true,
          });
        }
      }
    }
    return { ...first, bars, ...(gaps.length ? { gaps } : {}) };
  }

  // A fresh array belongs to exactly one source. Re-confirming a round
  // replaces its record. Never turn a candidate list into training data.
  function rememberOpening(memory, time, points, confirmed = false) {
    if (!Number.isSafeInteger(time) || time < 0) return;
    for (let i = memory.length - 1; i >= 0; i--) if (memory[i].time === time) memory.splice(i, 1);
    for (const p of points) {
      if (
        !p.at ||
        !teams.includes(p.side) ||
        !p.keys ||
        points.filter((q) => keyOf(q) === keyOf(p)).length !== 1
      )
        continue;
      const manual = confirmed || p.confirmed;
      const hero = p.hero && (manual || p.autoHero) ? p.hero : null;
      const gear = (p.items ?? []).flatMap((id, i) =>
        id && (confirmed || p.confirmedItems?.[i] || p.autoItems?.[i]) && p.keys.gear?.[i]
          ? [{ id, key: p.keys.gear[i] }]
          : []
      );
      if (hero || gear.length)
        memory.push({
          time,
          side: p.side,
          at: p.at,
          id: hero,
          star: p.star,
          key: p.keys.unit,
          manual: !!manual,
          gear,
        });
    }
  }
  const rounded = (score) => Math.round(Math.min(1, Math.max(0, score)) * 1000) / 1000;
  const order = (a, b) => b.score - a.score || (a.heroId ?? a.itemId) - (b.heroId ?? b.itemId);
  const clear = (a, b, threshold, gap) => a?.score >= threshold && a.score - (b?.score ?? 0) >= gap;
  function chooseGear(matches, external, items) {
    const ranked = new Map();
    for (const { id, score } of matches)
      if (items.has(id)) {
        ranked.set(id, { itemId: id, score, reason: score >= 0.7 ? '图标纹理吻合' : '图标相似度低' });
      }
    for (const { itemId, score } of external ?? []) {
      if (!items.has(itemId)) continue;
      const old = ranked.get(itemId);
      if (!old || old.score < score)
        ranked.set(itemId, { itemId, score, reason: '本地模型候选', external: true });
    }
    const list = [...ranked.values()].sort(order).slice(0, 3);
    const [a, b] = list;
    const accepted = clear(a, b, a?.external ? 0.97 : 0.84, 0.09);
    return {
      list: list.map(({ itemId, score, reason }) => ({ itemId, score, reason })),
      id: accepted ? a.itemId : null,
    };
  }
  function rankHeroes(bar, vision, palette, heroes, worn, past, options) {
    const stats = options.stats ?? palette.stats ?? [];
    const panels = vision.suggest(bar, options.catalog ?? palette.stats ?? [], stats, options.stage, {
      items: worn,
      bonuses: options.bonuses ?? palette.bonuses,
      all: true,
    });
    const byId = new Map(panels.map((x) => [x.id, x]));
    const external = options.external?.candidates ?? [];
    const references = [...(palette.unit ?? []), ...past.filter((r) => r.id && r.side === bar.side)];
    const looks = new Map();
    for (const r of references) {
      if (!heroes.has(r.id)) continue;
      const pooled = vision.unitSimilarity(bar.keys?.unit, r.key);
      let raw = pooled;
      // A moving weapon can blur a good match in the average. Require
      // the pooled appearance to clear the usual gate AND at least two
      // frames to support this exact template before using the best pose.
      if (pooled >= 0.61 && pooled < 0.9 && bar.keys?.poses?.length >= 3) {
        const support = bar.keys.poses
          .map((key) => vision.unitSimilarity(key, r.key))
          .filter((s) => s >= 0.65);
        if (support.length >= 2) raw = Math.max(pooled, ...support);
      }
      const prior = r.time != null && r.side === bar.side;
      const same = prior && r.at === bar.at;
      const visual = rounded(
        raw -
          (r.star === bar.star ? 0 : 0.055) +
          (prior && raw >= 0.52 ? (same && bar.side === 'board' ? 0.08 : 0.03) : 0)
      );
      if (visual > (looks.get(r.id)?.visual ?? 0))
        looks.set(r.id, { visual, prior, manual: r.manual, raw, poses: raw > pooled });
    }
    for (const { heroId, score } of external) {
      if (heroes.has(heroId) && score > (looks.get(heroId)?.visual ?? 0))
        looks.set(heroId, { visual: score, raw: score, external: true });
    }
    const ids = new Set([...byId.keys(), ...looks.keys()]);
    const candidates = [];
    for (const heroId of ids) {
      if (!heroes.has(heroId)) continue;
      const m = byId.get(heroId),
        look = looks.get(heroId);
      const visual = look?.visual ?? 0;
      // A well-observed nonzero starting meter is useful when a team buff
      // raises HP. A zero meter cannot disambiguate two manaless openings.
      const boosted =
        !look?.external &&
        !m?.unknown &&
        bar.pooled >= 2 &&
        bar.mana_fill >= 0.15 &&
        look?.raw >= 0.76 &&
        m?.manaError != null &&
        m.manaError <= 0.03 &&
        m.hpError > 0.065 &&
        m.hpError <= 0.2;
      const numeric = boosted ? 0.82 : m ? Math.exp(-0.32 * m.error) : 0;
      const observed = !!bar.hp_estimate || Number.isFinite(bar.mana_fill);
      if (!observed && !visual) continue;
      const matched = (boosted || m?.plausible) && observed;
      const reasons = [];
      if (look?.external) reasons.push('本地模型候选');
      else if (look?.prior && visual >= 0.53)
        reasons.push(look.manual ? '同场较早回合已确认' : '同场较早回合外观接近');
      else if (look?.poses) reasons.push('多帧开局外观吻合');
      else if (visual >= 0.5) reasons.push('开局外观接近');
      if (m?.beforeHpGain) reasons.push('已取装备生效前的稳定血量');
      else if (m?.hpBonus || m?.startBonus) reasons.push('已折算装备');
      if (boosted) reasons.push('蓝条吻合，可能有额外生命');
      else if (matched) {
        const hp = m.hpError != null && Math.abs(m.hpError) < 0.065;
        const mana = m.manaError != null && m.manaError < 0.065;
        reasons.push(hp && mana ? '血量和蓝条吻合' : hp ? '血量接近' : mana ? '蓝条接近' : '面板近似');
      } else if (observed) reasons.push('面板偏差较大');
      if (m?.unknown) reasons.push('装备待定');
      // Several champions share exactly the same base HP and an empty
      // initial meter. A missing template for one of them must not make a
      // weak resemblance to another one decisive.
      const identical =
        bar.mana_fill === 0 &&
        m?.manaError === 0 &&
        panels.some((v) => v.id !== heroId && v.hpError === m.hpError && v.manaError === 0);
      if (identical && !(look?.raw >= 0.7)) reasons.push('同血量空蓝条，需核对外观');
      const score = rounded(0.56 * numeric + 0.44 * visual);
      const supported =
        matched &&
        m.hpError != null &&
        (boosted || Math.abs(m.hpError) <= (m.unknown ? 0.19 : 0.065)) &&
        (m.manaError == null ? visual >= 0.84 : m.manaError < (m.unknown ? 0.13 : 0.09)) &&
        (!identical || look?.raw >= 0.7) &&
        // A geared training dummy can have the same early HP and empty
        // meter as a champion. History alone must not bridge this ambiguity.
        (!(bar.hudHpGain > 0) || bar.mana_fill > 0 || look?.raw >= 0.84) &&
        visual >= (look?.external ? 0.94 : 0.61);
      candidates.push({ heroId, score, reason: reasons.join(' · ') || '仅有外观线索', supported });
    }
    candidates.sort(order);
    const [a, b] = candidates;
    const auto = a?.supported && clear(a, b, 0.765, 0.09);
    const shortlist = candidates.slice(0, 3);
    // Two visually inconclusive leads may share a precise panel with
    // another hero missing from the library. Prefer that tied alternative
    // to a weak third look. Do not change any score or the auto decision.
    const panel = byId.get(a?.heroId);
    if (
      !auto &&
      shortlist.length === 3 &&
      !shortlist.some((x) => x.supported || (looks.get(x.heroId)?.visual ?? 0) >= 0.61) &&
      !panel?.unknown &&
      panel?.hpError != null &&
      Math.abs(panel.hpError) <= 0.065 &&
      panel.manaError != null &&
      panel.manaError <= 0.065
    ) {
      const tied = ({ heroId }) => {
        const m = byId.get(heroId);
        return m?.hpError === panel.hpError && m.manaError === panel.manaError;
      };
      if (tied(b)) shortlist[2] = candidates.slice(2).find(tied) ?? shortlist[2];
    }
    return {
      candidates: shortlist.map(({ heroId, score, reason }) => ({ heroId, score, reason })),
      hero: auto ? a.heroId : null,
    };
  }

  // No score, timing, outcome, simulated roster or equipment events are inputs.
  function suggestOpening(bar, point, vision, palette, heroes, items, options = {}) {
    const limit = options.start_ms ?? options.time;
    if (limit != null && [options.time, bar.time, bar.source_ms].some((t) => t > limit))
      throw Error('开局画面晚于开战时刻');
    const past = (options.memory ?? []).filter((r) => r.time < options.time && r.time >= 0);
    const templates = [
      ...(palette.gear ?? []),
      ...(options.gear ?? []),
      ...past.flatMap((r) => r.gear ?? []),
    ];
    const p = {};
    for (const k of [
      'side',
      'at',
      'star',
      'slots',
      'fill',
      'x',
      'y',
      'width',
      'uncertain',
      'keys',
      'pooled',
      'hp_estimate',
      'hudHpGain',
      'mana_fill',
      'gearChecked',
      'confirmed',
      'confirmedItems',
    ]) {
      if (Object.hasOwn(point, k)) p[k] = point[k];
    }
    p.items = [...(point.items ?? [])];
    p.itemCandidates = [];
    p.autoItems = [];
    for (let i = 0; i < bar.slots; i++) {
      const matches = vision.iconMatches(bar.keys?.shifts?.[i] ?? bar.keys?.gear?.[i], templates);
      const gear = chooseGear(matches, options.external?.itemCandidates?.[i], items);
      p.itemCandidates.push(gear.list);
      const eligible = !p.confirmedItems?.[i] && !p.gearChecked && (!p.items[i] || point.autoItems?.[i]);
      p.autoItems.push(eligible && !!gear.id);
      if (eligible) p.items[i] = gear.id;
    }
    const measured = p.gearChecked ? { ...bar, slots: p.items.filter(Boolean).length } : bar;
    const ranked = rankHeroes(measured, vision, palette, heroes, p.items, past, options);
    p.candidates = ranked.candidates;
    const keep = p.confirmed || (point.hero && !point.autoHero);
    p.autoHero = !keep && !!ranked.hero;
    p.hero = keep ? point.hero : ranked.hero;
    if (p.autoHero || p.autoItems.some(Boolean)) {
      p.reference = true;
      p.suggestion = p.autoHero ? ranked.candidates[0].reason + '，请核对' : '装备图标吻合，请核对';
    }
    return p;
  }
  function labelFirst(first, vision, palette, heroes, items, options = {}) {
    return first.bars.map((b, i) => {
      const edit = options.edits?.get(i + 1);
      const point = { ...b, hero: edit?.hero ?? null, items: edit?.items ?? [] };
      if (edit && Object.hasOwn(edit, 'hero')) point.confirmed = true;
      if (edit?.items) point.confirmedItems = edit.items.map(() => true);
      const p = suggestOpening(b, point, vision, palette, heroes, items, {
        ...options,
        time: first.time,
        stage: first.stage,
        external: options.external?.[i],
      });
      return p;
    });
  }
  // Called only by the explicit tutorial. Its hand-reviewed opening carries
  // no keys, never enters memory and cannot match an uploaded video.
  function exampleOpening(first) {
    return first.bars.map((b) => ({
      ...b,
      items: [],
      hero: first.reviewed?.find((r) => keyOf(r) === keyOf(b))?.hero ?? null,
    }));
  }

  // Save only motion observations for the visible round. In particular, no
  // appearance keys or inferred labels from later frames enter the opening.
  function motionBars(bars) {
    return bars.filter(visible).map(({ side, star, fill, x, y, width, slots, mana_fill }) => ({
      side,
      star,
      fill,
      x,
      y,
      width,
      slots,
      ...(mana_fill != null ? { mana_fill } : {}),
    }));
  }
  function measurements(frames, start, stop, step) {
    const first = firstFrame(start, frames);
    const samples = frames
      .filter((f) => f.time > start && f.time <= stop)
      .map((f) => ({
        ms: f.time - start,
        bars: f.stage && first?.stage && f.stage !== first.stage ? [] : motionBars(f.bars),
      }));
    return { first, samples, step, duration: stop - start };
  }

  // The scan starts at movie time zero, but the battle can begin between its
  // samples. Re-read on the battle clock so 12 s means start + 12000 ms on
  // both boards. Never relabel the closest old picture as an exact match.
  async function alignedMotion(frames, bounds, nextStart, fps, read, progress) {
    if (!bounds || !(fps >= 1 && fps <= 4)) return null;
    const { start, end, end_range_ms: range } = bounds.round;
    const stop = Math.min(
      end ?? range?.[0] ?? start + 45000,
      nextStart == null ? Infinity : nextStart - 1,
      frames.at(-1)?.time ?? start
    );
    if (stop < start) return null;
    const known = new Map(frames.filter((f) => f.time >= start && f.time <= stop).map((f) => [f.time, f]));
    for (const f of bounds.extra) known.set(f.time, f);
    const first = known.get(start);
    if (!first || !firstFrame(start, [first])) return null;
    const observed = [first];
    const count = Math.ceil(((stop - start) * fps) / 1000);
    for (let i = 1; i <= count; i++) {
      // Round absolute offsets independently, including for 3 fps.
      const t = Math.min(stop, start + Math.round((i * 1000) / fps));
      if (t === observed.at(-1).time) break;
      const frame = known.get(t) ?? (await read(t));
      observed.push(frame?.time === t ? frame : { time: t, bars: [] });
      progress?.(i, count);
    }
    return measurements(observed, start, stop, 1000 / fps);
  }

  // Canonical board indices use odd rows shifted to the right. Distance
  // only filters a measured probe, never supplies a missing position.
  function hexDistance(a, b) {
    const r1 = Math.floor(a / 7),
      r2 = Math.floor(b / 7);
    const dr = r2 - r1;
    const dq = (b % 7) - Math.floor(r2 / 2) - ((a % 7) - Math.floor(r1 / 2));
    return Math.max(Math.abs(dr), Math.abs(dq), Math.abs(dq + dr));
  }
  function track(measurement, points, tiles, vision) {
    const { first, samples, step } = measurement;
    if (!first) return [];
    const normalize = (bar) => vision.boardPoint(bar, first.width, first.clock, first.height);
    // Mid-fight clips may already have crossed the center line. Only the
    // observation-only clip reader supplies a measured full-board start cell.
    const toCell = (p) =>
      measurement.partial ? p.startCell : tiles.find((t) => t.side === p.side && t.at === p.at)?.cell;
    const tracks = [],
      initial = [];
    for (const [id, p] of points.entries()) {
      const cell = toCell(p);
      if (cell == null) continue;
      const barIndex = first.bars.findIndex((b) => b.side === p.side && b.x === p.x && b.y === p.y);
      initial.push({
        id,
        cell,
        side: p.side,
        star: p.star,
        barIndex,
        fill: p.fill ?? null,
        uncertain: !!p.uncertain,
      });
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      const pos = normalize(p);
      tracks.push({
        id,
        side: p.side,
        star: p.star,
        prev: pos,
        slots: p.slots,
        last: 0,
        offset: vision.barOffset(pos, cell),
      });
    }
    const uniqueCells = (pieces) => {
      const cells = new Set(),
        collisions = new Set();
      for (const p of pieces) {
        if (cells.has(p.cell)) collisions.add(p.cell);
        cells.add(p.cell);
      }
      // Overlaps have no reliable owner. Never move a bar to a nearby empty hex.
      return pieces.filter((p) => !collisions.has(p.cell));
    };
    const frames = [{ ms: 0, units: uniqueCells(initial), detected: first.bars.length }];
    const extras = [];
    const readings = measurement.extras?.length
      ? [...samples, ...measurement.extras].sort((a, b) => a.ms - b.ms)
      : samples;
    for (const { ms, bars, targetMs } of readings) {
      const units = [];
      const positions = bars.map(normalize);
      const spatial = [];
      for (const [i, b] of bars.entries()) {
        for (const t of tracks) {
          if (b.side !== t.side) continue;
          const dt = ms - t.last;
          if (dt > Math.max(1800, step * 2.1)) continue;
          const distance = (p) => Math.hypot((t.prev.x - p.x) / 90, (t.prev.y - p.y) / 60);
          let position = positions[i];
          let dist = distance(position);
          // The same overlay can look like a star and an item icon. Test
          // the unchanged HUD height for an anonymous rank conflict only.
          // Never rewrite measured slots or use this for a normal move.
          if (t.star !== b.star && !!t.slots !== !!b.slots) {
            const original = normalize({ ...b, slots: t.slots });
            if (distance(original) < dist) {
              position = original;
              dist = distance(original);
            }
          }
          if (dist > 0.6 + (3.3 * dt) / 1000) continue;
          spatial.push({ i, t, dist, position });
        }
      }
      const unique = (c, options) =>
        !options.some((o) => o !== c && (o.i === c.i || o.t === c.t) && o.dist < c.dist + 0.19);
      // A damaged rank plate must not hand a stationary piece's HP to a
      // distant teammate. Reserve this reading as anonymous until a future
      // independent observation confirms the original instance on that hex.
      const hints = new Map(),
        held = new Set();
      for (const c of spatial) {
        if (c.t.star === bars[c.i].star || c.dist > 0.32 || ms - c.t.last > 1001) continue;
        if (!unique(c, spatial)) continue;
        hints.set(c.i, c);
        held.add(c.t);
      }
      const costs = spatial.filter(({ i, t }) => !hints.has(i) && !held.has(t) && bars[i].star === t.star);
      // Require a unique mutual nearest match. Ambiguous same-star neighbors,
      // new summons and long gaps may still be visible as anonymous readings.
      const used = new Set();
      for (const c of costs) {
        if (!unique(c, costs)) continue;
        const { i, t } = c;
        const landing = vision.combatCell(positions[i], t.offset);
        if (!landing) continue;
        used.add(i);
        // A supplemental observation is independent of the regular track.
        // It cannot change later assignments or act as a recovery endpoint.
        if (targetMs == null) {
          t.prev = positions[i];
          t.slots = bars[i].slots;
          t.last = ms;
        }
        units.push({ id: t.id, ...landing, side: t.side, star: t.star, fill: bars[i].fill, barIndex: i });
      }
      for (const [i, b] of bars.entries()) {
        if (used.has(i)) continue;
        const hint = hints.get(i);
        const landing = vision.combatCell(hint?.position ?? positions[i], hint?.t.offset);
        if (landing)
          units.push({
            id: null,
            barIndex: i,
            ...(hint ? { nearId: hint.t.id } : {}),
            cell: landing.cell,
            side: b.side,
            star: b.star,
            fill: b.fill,
            uncertain: true,
          });
      }
      const frame = { ms, units: uniqueCells(units), detected: bars.length };
      if (targetMs == null) frames.push(frame);
      else extras.push({ ...frame, targetMs, supplemental: true });
    }
    const resolved = resolveGaps(frames, step);
    if (!measurement.lanes?.length && !extras.length) return resolved;
    const byTime = new Map(resolved.map((f) => [f.ms, f]));
    for (const lane of measurement.lanes || []) {
      const u = byTime.get(lane.ms)?.units.find((p) => p.cell === lane.cell && p.side === lane.side);
      if (u?.recovery !== 'occlusion' || u.star !== lane.star || !visible(lane)) continue;
      if (u.between.some((ms, i) => ms !== lane.between[i])) continue;
      u.hpSource = 'lane';
      u.fill = lane.fill;
      u.manaFill = lane.manaFill;
    }
    for (const f of extras) {
      const base = byTime.get(f.targetMs);
      if (!base || byTime.has(f.ms) || f.detected !== f.units.length) continue;
      const same = (p) => f.units.some((u) => u.id === p.id && u.cell === p.cell && !u.uncertain);
      // Add only useful observations. A probe cannot trade another lost
      // piece for the one we wanted, introduce a collision, or change views.
      const moving = base.transitions?.length;
      if (
        moving &&
        !base.transitions.every(({ id, from, to, between }) => {
          const u = f.units.find((p) => p.id === id && !p.uncertain);
          return (
            u &&
            f.ms > between[0] &&
            f.ms < between[1] &&
            hexDistance(from, u.cell) + hexDistance(u.cell, to) === hexDistance(from, to)
          );
        })
      )
        continue;
      if (!moving && !base.units.some((p) => p.recovery && same(p))) continue;
      if (!base.units.some((p) => p.id != null && !p.uncertain && same(p))) continue;
      if (!base.units.every((p) => p.id == null || f.units.some((u) => u.id === p.id))) continue;
      resolved.push(f);
    }
    return resolved.sort((a, b) => a.ms - b.ms);
  }

  // Offline second pass. Endpoints, witnesses and conflicts always come from
  // the original observations. A repaired gap must never justify another one.
  function resolveGaps(frames, step) {
    const output = frames.map((f) => ({ ...f, units: f.units.slice() }));
    const last = new Map();
    const reliable = (p) => p.id != null && !p.uncertain && visible(p);
    const same = (a, b) =>
      a.id === b.id && a.cell === b.cell && a.side === b.side && a.star === b.star && reliable(b);
    for (const [end, after] of frames.entries()) {
      for (const to of after.units) {
        if (!reliable(to)) continue;
        const start = last.get(to.id);
        last.set(to.id, end);
        if (start == null || end === start + 1) continue;
        const before = frames[start];
        const span = after.ms - before.ms;
        // At most one second of missing samples, at most 1.5 s between
        // anchors. Do not bridge a skipped sample or a change of scene.
        if (span > Math.min(1500, 1000 + step) + 1) continue;
        const from = before.units.find((u) => u.id === to.id && reliable(u));
        if (!from || from.side !== to.side || from.star !== to.star) continue;
        const window = frames.slice(start, end + 1);
        if (
          window.some((f, i) => {
            const dt = i && f.ms - window[i - 1].ms;
            return !f.units.length || f.units.length !== f.detected || (i && (dt <= 0 || dt > step + 1));
          })
        )
          continue;
        // Another independently tracked piece must stay on its own hex
        // throughout. Neither predictions nor end-of-round labels are used.
        if (
          !before.units.some(
            (w) => w.id !== to.id && reliable(w) && window.every((f) => f.units.some((u) => same(w, u)))
          )
        )
          continue;
        const gap = window.slice(1, -1);
        if (from.cell !== to.cell) {
          // Endpoints establish the instance only. Never snap a moving unit
          // onto either cell, even when a third unit occupies one endpoint.
          if (
            gap.some(
              (f) =>
                f.detected >= Math.max(before.detected, after.detected) ||
                f.units.some((p) => p.id === to.id || (p.id == null && p.side === to.side))
            )
          )
            continue;
          for (let j = start + 1; j < end; j++) {
            (output[j].transitions ??= []).push({
              id: to.id,
              from: from.cell,
              to: to.cell,
              between: [before.ms, after.ms],
            });
          }
          continue;
        }
        if (
          gap.some((f) => {
            if (
              f.units.some(
                (u) =>
                  u.id === to.id ||
                  (u.id == null &&
                    u.side === to.side &&
                    u.cell !== to.cell &&
                    (u.nearId == null || u.nearId === to.id))
              )
            )
              return true;
            const occupant = f.units.find((u) => u.cell === to.cell);
            if (!occupant) return f.detected >= Math.max(before.detected, after.detected);
            // An unresolved same-star tie must stay unresolved.
            return (
              occupant.id != null ||
              occupant.side !== to.side ||
              occupant.star === to.star ||
              occupant.nearId !== to.id
            );
          })
        )
          continue;
        for (const [index, f] of gap.entries()) {
          const units = output[start + 1 + index].units;
          const i = f.units.findIndex((u) => u.cell === to.cell);
          const recovered = {
            id: to.id,
            cell: to.cell,
            side: to.side,
            star: to.star,
            uncertain: true,
            between: [before.ms, after.ms],
          };
          if (i < 0) units.push({ ...recovered, recovery: 'occlusion', fill: null });
          else
            units[i] = {
              ...recovered,
              recovery: 'identity',
              measuredStar: f.units[i].star,
              barIndex: f.units[i].barIndex,
              fill: f.units[i].fill,
            };
        }
      }
    }
    return output;
  }

  // Re-read only local gaps after the regular scan. Do not pass identities,
  // previous HP or results to the pixel reader. The original samples are kept.
  async function refineMotion(motion, tiles, vision, read, { signal, progress, budget = 36 } = {}) {
    signal?.throwIfAborted();
    if (!motion?.first || motion.review || budget <= 0) return motion;
    const { first, samples, step } = motion;
    const frames = track(motion, first.bars, tiles, vision);
    const byTime = new Map(frames.map((f) => [f.ms, f]));
    const barsAt = new Map(samples.map((f) => [f.ms, f.bars]));
    barsAt.set(0, first.bars);
    const jobs = [];
    for (const [i, f] of frames.entries()) {
      const gaps = f.units.filter((u) => u.recovery);
      if (!gaps.length && !f.transitions?.length) continue;
      const crops = [];
      for (const u of gaps) {
        if (u.recovery !== 'occlusion') continue;
        const [a, b] = u.between.map((ms) => {
          const index = byTime.get(ms).units.find((p) => p.id === u.id).barIndex;
          return barsAt.get(ms)?.[index];
        });
        if (!a || !b || a.slots !== b.slots || Math.abs(a.width - b.width) > 1) continue;
        if (Math.abs(a.x - b.x) > 2 || Math.abs(a.y - b.y) > 2) continue;
        const mid = (key) => Math.round((a[key] + b[key]) / 2);
        const hint = { x: mid('x'), y: mid('y'), width: mid('width'), side: u.side };
        crops.push({ u, hint });
      }
      if (crops.length) jobs.push({ ms: f.ms, crops, priority: 0 });
      const offset = Math.min(125, Math.round(step / 3));
      for (const ms of [f.ms - offset, f.ms + offset]) {
        if (ms <= frames[i - 1].ms || ms >= frames[i + 1].ms) continue;
        const priority = gaps.some((p) => p.recovery === 'occlusion') || f.transitions?.length ? 1 : 2;
        jobs.push({ ms, targetMs: f.ms, priority });
      }
    }
    if (!jobs.length) return motion;
    const queue = jobs
      .sort((a, b) => a.priority - b.priority)
      .slice(0, Math.min(36, budget))
      .sort((a, b) => a.ms - b.ms);
    const lanes = [],
      extras = [];
    const review = { requested: 0, failed: 0, skipped: jobs.length - queue.length };
    for (const [i, job] of queue.entries()) {
      signal?.throwIfAborted();
      const time = first.time + job.ms;
      let f;
      review.requested++;
      try {
        f = await read(time, job.crops?.map((c) => c.hint) || []);
      } catch (error) {
        signal?.throwIfAborted();
        if (error.name === 'AbortError') throw error;
        // Optional rereads cannot discard a successfully scanned round.
        review.failed++;
        review.skipped += queue.length - i - 1;
        break;
      }
      signal?.throwIfAborted();
      progress?.(i + 1, queue.length);
      if (
        f?.time !== time ||
        !f.bars?.length ||
        (f.stage && first.stage && f.stage !== first.stage) ||
        (f.width && first.width !== f.width) ||
        (f.height && first.height !== f.height)
      ) {
        review.failed++;
        continue;
      }
      if (!job.crops) {
        const bars = motionBars(f.bars);
        if (bars.length) extras.push({ ms: job.ms, targetMs: job.targetMs, bars });
        continue;
      }
      // Re-seeking can decode a different picture. Require another
      // independently recognized bar at the original pixel coordinates.
      const witness = byTime.get(job.ms).units.some((u) => {
        if (u.uncertain || u.id == null) return false;
        const b = barsAt.get(job.ms)[u.barIndex];
        return f.bars.some(
          (p) =>
            p.side === b.side &&
            p.star === b.star &&
            Math.abs(p.x - b.x) <= 2 &&
            Math.abs(p.y - b.y) <= 2 &&
            visible(p)
        );
      });
      if (!witness) {
        review.failed++;
        continue;
      }
      for (const [j, { u }] of job.crops.entries()) {
        const fill = f.fills?.[j];
        if (!visible({ fill })) continue;
        const { cell, side, star, between } = u;
        const manaFill = f.manaFills?.[j];
        lanes.push({
          ms: job.ms,
          cell,
          side,
          star,
          between,
          fill,
          ...(manaFill != null ? { manaFill } : {}),
        });
      }
    }
    return { ...motion, lanes, extras, review };
  }

  function readAt(frames, ms, step) {
    const last = frames.findLast((f) => f.ms <= ms);
    return last && ms - last.ms < step + 1 ? last : null;
  }
  // Actor ids are assigned by the engine in side order. Match each starting
  // instance by its own cell, never by hero name or final damage.
  function actorIds(points, opening) {
    return points.map((p) => opening[p.side].find((m) => m.at === p.at && m.id === p.hero)?.actor ?? null);
  }
  // This is a read-only comparison after both timelines have been built.
  // Ignore single-frame jitter, ambiguous positions and unobserved deaths.
  function firstSeparation(frames, ids, prediction, step) {
    const { tick_ms } = prediction.opening;
    let previous = new Map();
    for (const f of frames) {
      if (f.ms > prediction.duration_ms) break;
      if (f.supplemental) continue;
      const predicted = prediction.replay.frames[Math.floor(f.ms / tick_ms)]?.actors;
      const current = new Map();
      for (const p of f.units) {
        if (p.uncertain || p.id == null || ids[p.id] == null) continue;
        const actor = predicted?.[ids[p.id]];
        if (!actor || actor.hp <= 0 || actor.cell === p.cell) continue;
        const last = previous.get(p.id);
        if (last != null && f.ms - last <= step + 1) return { ms: last, id: p.id };
        current.set(p.id, f.ms);
      }
      previous = current;
    }
    return null;
  }
  return {
    firstFrame,
    measurements,
    alignedMotion,
    refineMotion,
    requestOf,
    reviewField,
    missing,
    suggestOpening,
    labelFirst,
    exampleOpening,
    poolOpening,
    rememberOpening,
    track,
    readAt,
    actorIds,
    activeStage,
    firstSeparation,
    refineBounds,
  };
})();
