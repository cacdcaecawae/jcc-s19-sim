// Offline measurement of a visible health-bar / clock HUD. Works on ImageData
// and on a raw RGBA buffer from ffmpeg. Times are milliseconds. No network/I/O.
export const Vision = (() => {
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const round = Math.round;
  const ratio = (n, d) => round((1000 * n) / d) / 1000;
  const average = (items) => items.reduce((a, b) => a + b, 0) / items.length;
  function findClock({ data: d, width: w, height: h }) {
    const mid = w >> 1;
    const maxY = round(h * 0.155),
      minX = round(w * 0.19),
      maxX = round(w * 0.805);
    const minRight = mid + round(w * 0.102);
    const candidates = [];
    const gap = Math.max(1, round(w / 1000));
    for (let y = 2; y < maxY; y++) {
      let start = -1,
        end = 0;
      for (let x = minX, k = (y * w + minX) * 4; x <= maxX; x++, k += 4) {
        const r = d[k],
          g = d[k + 1],
          b = d[k + 2];
        if (g > 115 && b > 125 && g > r + 30 && b > r + 35 && Math.abs(b - g) < 38) {
          if (start < 0) start = x;
          end = x;
        } else if (start >= 0 && x - end > gap) {
          if (end > minRight && end - start > w * 0.005 && start >= w - end - w * 0.016) {
            let edge = 0;
            for (let j = 1; j <= Math.max(3, round(w / 350)); j++)
              if (d[(y * w + end + j) * 4 + 1] < 82) edge++;
            if (edge >= 1) candidates.push({ x: start, y, end, length: end - start + 1 });
          }
          start = -1;
        }
      }
    }
    // The fill is right anchored. The two short dark banks distinguish it
    // from a chromatic background, even when the stream is cropped vertically.
    let best = null,
      topScore = -1;
    for (const c of candidates) {
      const scale = (c.end + 1 - mid) / 228;
      if (c.y < scale * 15 || scale < h / 1390 || scale > h / 580) continue;
      const span = round(4.8 * scale);
      const band = candidates.filter(
        (v) =>
          Math.abs(v.end - c.end) < 3 &&
          Math.abs(v.y - c.y) <= span &&
          Math.abs(v.length - c.length) < 12 * scale
      );
      if (band.length < Math.max(2, round(2.3 * scale))) continue;
      const y = round(average(band.map((v) => v.y)));
      let hits = 0;
      for (let j = 0; j < 16; j++) {
        const x = c.end - round(scale * (8 + j * 28));
        for (const dy of [-6, 6]) {
          const i = (round(y + dy * scale) * w + x) * 4;
          if (d[i] < 85 && d[i + 1] < 93 && d[i + 2] < 95) hits++;
        }
      }
      if (hits < 18) continue;
      const score = hits + Math.min(band.length / scale, 6) * 1.5 + Math.min(1, c.length / (456 * scale));
      if (score > topScore) {
        topScore = score;
        best = {
          x: c.end + 1,
          y,
          scale: ratio(scale, 1),
          fill: Math.min(1, ratio(Math.max(...band.map((z) => z.length)), 456 * scale)),
        };
      }
    }
    return best;
  }
  // Compact (phone) HUD puts the round number beside the clock. Its bar
  // width is independent of the compact clock's length. A shop overlay can
  // replace that clock temporarily without changing the game's viewport.
  function compact(w, h) {
    return w / h >= 1.55;
  }
  function ruler(w, h, clock) {
    return compact(w, h) ? h / 760 : clock?.scale || Math.min(w / 1440, h / 940);
  }
  const healthColor = (r, g, b, ally) =>
    ally
      ? g > 95 && g > r + 29 && g > b + 30 && r > b - 32
      : r > 103 && r > g + 32 && g > b + 8 && g > 40 && b < 134;

  // A second look at a known, stationary bar when its rank marker or part
  // of the lane was obscured. Only this image determines the percentage.
  function trackedFill({ data, width: w, height: h }, { side, x, y, width }) {
    if (
      ![x, y, width, w, h].every(Number.isInteger) ||
      width < 24 ||
      width > 160 ||
      !['board', 'opponent'].includes(side) ||
      data?.length !== w * h * 4
    )
      return null;
    const scale = width / 62;
    const dy = Math.max(1, round(scale));
    if (x < dy || x + width + dy >= w || y < 7 * scale || y + 11 * scale >= h) return null;
    const pixel = (col, row) => {
      const k = 4 * ((y + row) * w + x + col);
      const r = data[k],
        g = data[k + 1],
        b = data[k + 2];
      if (healthColor(r, g, b, side === 'board')) return 1;
      if (r + g + b < 216 && Math.max(r, g, b) < 128) return -1;
      return 0;
    };
    // Retain the dark frame, lane separator and end caps as independent
    // checks against spells, backgrounds and another unit's adjacent bar.
    for (const band of [
      [-6, -5, -4],
      [3, 4, 5],
      [8, 9, 10],
    ]) {
      if (
        !band.some((offset) => {
          let dark = 0;
          for (let i = 0; i < width; i++) if (pixel(i, round(offset * scale)) === -1) dark++;
          return dark >= width * 0.68;
        })
      )
        return null;
    }
    const vote = (i) => {
      const a = pixel(i, -dy),
        b = pixel(i, 0),
        c = pixel(i, dy);
      return a === b || a === c ? a : b === c ? b : 0;
    };
    if (vote(-dy) !== -1 || vote(width) !== -1) return null;
    const lane = Array.from({ length: width }, (_, i) => vote(i));
    const end = lane.lastIndexOf(1) + 1;
    if (end < Math.max(4, round(width * 0.05)) || lane.indexOf(1) > width * 0.12) return null;
    // Unknown colors at the edge include overlays and white absorption.
    // An obscured boundary cannot yield even an approximate measurement.
    if (lane.slice(end, end + 2 * dy).some((p) => p !== -1)) return null;
    if (lane[end - 2] !== 1 || lane[end - 3] !== 1) return null;
    let hits = 0,
      gap = 0,
      dark = 0;
    for (const p of lane.slice(0, end)) {
      if (p === 1) hits++;
      gap = p === 1 ? 0 : gap + 1;
      dark = p === -1 ? dark + 1 : 0;
      if (gap > width * 0.2 || dark > 2 * dy) return null;
    }
    return hits >= 0.63 * end ? ratio(end, width) : null;
  }
  function findBars({ data: d, width: w, height: h }, clock, config = {}) {
    const s = config.scale || ruler(w, h, clock);
    const middle = w / 2,
      top = clock?.y ?? round(h * 0.045);
    const left = Math.max(4, round(middle - 520 * s)),
      right = Math.min(w - 6, round(middle + 520 * s));
    const first = Math.max(6, round(top + 10 * s)),
      last = Math.min(h - 11, round(top + 577 * s));
    const length = round(62 * s),
      minRun = Math.max(4, round(s * 4));
    const dx = Math.max(1, round(s * 3));
    const raw = [];
    const dark = (k) =>
      d[k] + d[k + 1] + d[k + 2] < 189 && Math.max(d[k], d[k + 1], d[k + 2]) < (compact(w, h) ? 127 : 95);
    const line = (x, y, width = length) => {
      if (x < 0 || x + width >= w || y < 0 || y >= h) return 0;
      let n = 0;
      for (let j = 0, k = (w * y + x) * 4; j < width; j += dx, k += 4 * dx) n += +dark(k);
      return n / Math.ceil(width / dx);
    };
    const strip = (x, y, a, b) => {
      let best = 0;
      for (let dy = round(a * s); dy <= round(b * s); dy++) best = Math.max(best, line(x, y + dy));
      return best;
    };
    function bar(sx, y, side) {
      if (sx < left + 3 || sx + length > right + 4) return;
      const up = strip(sx, y, -6, -4);
      if (up < 0.75) return;
      const lower = strip(sx, y, 3, 5);
      if (lower < 0.68 || strip(sx, y, 8, 10) < 0.6) return;
      // Locate the two narrow black end caps, allowing 1–2 px compression
      // bleed. Player-level plates have a noticeably taller fill and no gap.
      let x = sx,
        best = -1;
      for (let xx = sx - round(3 * s); xx <= sx + round(s); xx++) {
        let score = -Math.abs(xx - sx) * 0.38;
        for (const j of [-2, 0, 2]) {
          const k = (round(y + j * s) * w + xx) * 4;
          for (const a of [-2, -1, 62, 63]) {
            const i = k + round(s * a) * 4;
            score += +(d[i] + d[i + 1] + d[i + 2] < 143) * (a < 0 ? 1.4 : 0.65);
          }
        }
        if (score > best) {
          best = score;
          x = xx;
        }
      }
      if (best < 4) return;
      // Rank plates contain two bright strokes separated by nearly black ink.
      // Flat menu backgrounds and player level numbers have no such divider.
      let ornament = 0,
        edge = 0;
      for (let j = -2; j <= 5; j++) {
        const k = (round(y + s * j) * w + x) * 4;
        let a = 0,
          b = 0,
          c = 255;
        for (let m = -14; m <= -3; m++) {
          const idx = k + 4 * round(m * s);
          const z = Math.max(d[idx], d[idx + 1], d[idx + 2]);
          if (m <= -9) a = Math.max(a, z);
          if (m >= -6) b = Math.max(b, z);
          if (m >= -9 && m <= -6) c = Math.min(c, z);
        }
        if (a > 98 && b > 92 && a - c > 45 && b - c > 38) ornament++;
        if (dark(k - 4 * round(2 * s)) || dark(k - 4 * round(s))) edge++;
      }
      if (ornament < 3 || edge < 4) return;
      const upper = strip(x, y, -6, -4),
        sep = strip(x, y, 3, 5),
        bottom = strip(x, y, 8, 10);
      if (upper < 0.76 || sep < 0.68 || bottom < 0.68) return;
      let hits = 0,
        total = 0,
        luminance = 0,
        contrast = 0,
        lastPixel = -1,
        mask = 0;
      let other = 0,
        bright = 0;
      const stride = w * 4;
      const rise = round(5 * s) * stride,
        fall = round(4 * s) * stride;
      for (let a = 0, k = (y * w + x) * 4; a < length; a++, k += 4) {
        const r = d[k],
          g = d[k + 1],
          b = d[k + 2];
        const value = side === 1 ? g : r;
        const ok = healthColor(r, g, b, side === 1);
        if (ok) {
          if (a - lastPixel < round(6 * s) || lastPixel < 0) lastPixel = a;
          hits++;
          luminance += value;
          const ch = k + (side === 1 ? 1 : 0);
          contrast += value - (d[ch - rise] + d[ch + fall]) / 2;
          const above = d[ch - stride],
            below = d[ch + stride];
          if (above > value * 0.64 && below > value * 0.64) mask++;
        } else if (Math.min(r, g, b) > 154 && Math.max(r, g, b) - Math.min(r, g, b) < 42 && hits > minRun) {
          // Absorption shield: white can take up most of the HP lane.
          bright--;
        } else if (value > 103 && Math.max(r, g, b) > 120) other++;
        if (!dark(k)) bright++;
        total++;
      }
      if (
        hits < Math.max(minRun, round(length * 0.095)) ||
        other > round(0.29 * total) ||
        hits < 0.51 * bright ||
        mask < 0.56 * hits ||
        luminance / hits < 129 ||
        contrast / hits < 72
      )
        return;
      const strength =
        upper + sep + bottom + best / 12 + hits / length + mask / length + (contrast / hits) * 0.003;
      raw.push({
        x,
        y,
        len: Math.max(hits, lastPixel + 1),
        side: side === 1 ? 'board' : 'opponent',
        strength,
      });
    }
    for (let y = first; y <= last; y++) {
      let active = 0;
      for (let x = left, i = (y * w + left) * 4; x <= right; x++, i += 4) {
        const r = d[i],
          g = d[i + 1],
          b = d[i + 2];
        const color =
          g > 100 && g > r + 35 && g > b + 35 && r > b - 31
            ? 1
            : r > 112 && r > g + 34 && g > b + 11 && g > 41 && b < 137
              ? 2
              : 0;
        if (color && !active) {
          if (dark(i - 4) || dark(i - 8) || dark(i - 12) || dark(i - 16) || dark(i - 20)) bar(x, y, color);
        }
        active = color;
      }
    }
    const bars = [];
    for (const c of raw.sort((a, b) => b.strength - a.strength)) {
      if (bars.some((b) => Math.abs(c.x - b.x) < 0.6 * length && Math.abs(c.y - b.y) < 9 * s)) continue;
      let blue = 0,
        gold = 0;
      for (let j = -5; j <= 9; j++) {
        for (let k = -14; k <= -4; k++) {
          const i = (round(c.y + j * s) * w + round(c.x + k * s)) * 4;
          const r = d[i],
            g = d[i + 1],
            b = d[i + 2];
          if (b > 109 && b > r + 17 && g > r + 8) blue++;
          if (r > 166 && g > 108 && r > b + 60) gold++;
        }
      }
      bars.push({
        side: c.side,
        x: c.x,
        y: c.y,
        width: length,
        fill: Math.min(1, ratio(c.len, length)),
        star: blue >= 21 ? 2 : gold >= 65 ? 3 : 1,
      });
    }
    return bars.filter((b) => insideArena(b, w, h, clock)).sort((a, b) => a.y - b.y || a.x - b.x);
  }
  // A persistent health meter on the left platform or on a player avatar
  // can outlive the whole team. Never use those edge cells to decide a win.
  function insideArena(b, w, h, clock) {
    const s = ruler(w, h, clock);
    const dx = Math.abs(b.x + b.width / 2 - w / 2) / s;
    const y = (b.y - (clock?.y ?? h * 0.045)) / s;
    if (dx > 425) return false;
    if (!compact(w, h) && y > 544) return false;
    if (compact(w, h) && y > 515) return false;
    return true;
  }
  // Locate the long first damage strip on the right and read each numeric row
  // above its strip. Read only isolated high-contrast decimal glyphs.
  const digitShapes = [
    '036630266683560077760078760068761076484374058861',
    '015992378993344993003893002893002893003894004885',
    '268861762485850077430283001760016610168323488888',
    '387786232572001720006830002496000049562267488773',
    '002871016871037671164570471571797896222683000571',
    '276673294442381000497530012495100089762485478951',
    '016720067210494320787883950068940048672275168861',
    '466666432386000472000760002820005500028400037200',
    '177782571176680074179871283495930039961148497683',
    '168851573474850067761077387796023483012761037510',
  ];
  function digitsIn(image, left, top, right, bottom, s, threshold = 151) {
    const { width: w, height: h, data: d } = image;
    const x0 = Math.max(0, round(left)),
      x1 = Math.min(w, round(right));
    const y0 = Math.max(0, round(top)),
      y1 = Math.min(h, round(bottom));
    let start = -1;
    const found = [];
    const white = (i) => {
      const r = d[i],
        g = d[i + 1],
        b = d[i + 2],
        m = Math.min(r, g, b);
      return m > threshold && Math.max(r, g, b) - m < 67;
    };
    for (let x = x0; x <= x1; x++) {
      let count = 0;
      if (x < x1) {
        for (let i = (y0 * w + x) * 4; i < 4 * (y1 * w + x); i += w * 4) count += +white(i);
      }
      if (threshold > 151 && count < Math.max(1, round(2 * s))) count = 0;
      if (count && start < 0) start = x;
      if (count || start < 0) continue;
      const a = start,
        b = x;
      start = -1;
      let low = y1,
        high = y0;
      for (let y = y0; y < y1; y++) {
        for (let i = (y * w + a) * 4; i < (y * w + b) * 4; i += 4)
          if (white(i)) {
            low = Math.min(low, y);
            high = Math.max(high, y + 1);
            break;
          }
      }
      const height = high - low,
        width = b - a;
      if (height < 8 * s || height > 18 * s || width < 2 * s || width > 14 * s) continue;
      // 6×8 spatial occupancy descriptor. Store no pixels in the scan report.
      const feat = [];
      for (let row = 0; row < 8; row++)
        for (let col = 0; col < 6; col++) {
          let sum = 0;
          for (let j = 0; j < 4; j++)
            for (let k = 0; k < 4; k++) {
              const x = a + Math.floor(((col + (k + 0.5) / 4) * width) / 6),
                y = low + Math.floor(((row + (j + 0.5) / 4) * height) / 8);
              const idx = (y * w + x) * 4;
              const min = Math.min(d[idx], d[idx + 1], d[idx + 2]);
              const floor = threshold - 51;
              sum += clamp((min - floor) / (226 - floor), 0, 1);
            }
          feat.push(round((9 * sum) / 16));
        }
      const aspect = width / height;
      const choices = digitShapes
        .map((shape, num) => {
          const error = feat.reduce((v, p, k) => v + (p - Number(shape[k])) ** 2, 0) / feat.length;
          return {
            num,
            error: error + (num === 1 ? Math.max(0, aspect - 0.48) : Math.max(0, 0.54 - aspect)) ** 2 * 160,
          };
        })
        .sort((a, b) => a.error - b.error);
      found.push({
        x: a,
        y: low,
        w: width,
        h: height,
        feat: feat.join(''),
        digit: choices[0]?.num,
        err: choices[0]?.error,
        margin: choices[1]?.error - choices[0]?.error,
      });
    }
    return found;
  }
  // A bright arena can join adjacent digits. Compare a few ink thresholds,
  // favouring complete, evenly spaced runs over a confident single fragment.
  function scoreDigits(image, x, cy, s) {
    const alternatives = [];
    for (const threshold of [151, 172, 190, 205]) {
      const glyphs = digitsIn(image, x - 3 * s, cy - 10.5 * s, x + 81 * s, cy + 10.5 * s, s, threshold);
      if (!glyphs.length || glyphs.length > 7 || Math.abs(glyphs[0].x - x) > 6 * s) continue;
      if (glyphs.some((g, i) => Math.abs(g.x + g.w / 2 - x - s * (4.3 + 11.3 * i)) > 4.4 * s)) continue;
      const err = average(glyphs.map((g) => g.err + Math.max(0, 1 - g.margin)));
      if (err > 11) continue;
      alternatives.push({
        glyphs,
        score: glyphs.length * 5 - err * 0.42 - Math.abs(threshold - 151) * 0.024,
      });
    }
    return alternatives.sort((a, b) => b.score - a.score)[0]?.glyphs || [];
  }
  function scorePanel(image, clock) {
    const { width: w, height: h, data: d } = image;
    const s = ruler(w, h, clock);
    const lo = Math.max(0, round(w - 212 * s)),
      hi = w - 2;
    const maxY = Math.min(h - 1, round((clock?.y || 0) + 285 * s));
    const segments = [];
    for (let y = round((clock?.y || 0) + 128 * s); y < maxY; y++) {
      let start = 0,
        last = 0;
      for (let x = lo, i = (y * w + lo) * 4; x <= hi; x++, i += 4) {
        const r = d[i],
          g = d[i + 1],
          b = d[i + 2];
        if (
          (r > 128 && r - g > 60 && g - b > 12 && g < 157) ||
          (b > 174 && g > 143 && g - r > 46 && b - r > 61) ||
          (Math.min(r, g, b) > 180 && Math.max(r, g, b) - Math.min(r, g, b) < 40)
        ) {
          if (last < x - round(3 * s)) {
            const prev = last - start + 1;
            if (last > w - 55 * s && prev > 78 * s && prev < 104 * s)
              segments.push({ start, y, length: prev });
            start = x;
          }
          last = x;
        }
      }
      const length = last - start + 1;
      if (last > w - 55 * s && length > 78 * s && length < 104 * s) segments.push({ start, y, length });
    }
    for (const seg of segments) {
      const nearby = segments.filter(
        (b) => Math.abs(b.y - seg.y) < round(10 * s) && Math.abs(b.start - seg.start) < 5 * s
      );
      if (nearby.length < round(4 * s)) continue;
      const x = round(average(nearby.map((b) => b.start))),
        y = round(average(nearby.map((b) => b.y)));
      const pitch = average(nearby.map((b) => b.length)) / 90;
      const scale = clamp(pitch, 0.9 * s, 1.05 * s);
      const rows = [];
      let cy = y - 23 * scale;
      for (let i = 0; i < 14; i++) {
        const glyphs = scoreDigits(image, x, cy, scale);
        if (!glyphs.length || glyphs.length > 7 || Math.abs(glyphs[0].x - x) > 6 * scale) break;
        if (glyphs.some((d, k) => k > 0 && d.x - glyphs[k - 1].x > 16 * scale)) break;
        const center = average(glyphs.map((d) => d.y + d.h / 2));
        rows.push({ glyphs, center });
        cy = center + 48 * scale;
      }
      if (rows.length) return { x, y, scale, rows };
    }
    return null;
  }
  // Geometry in a 1440-pixel reference view. Each successive row gets
  // wider. The input label of the opponent is always rotated through 180°.
  const pitches = [80, 83, 87, 91, 95, 100, 105, 111];
  const centers = [-5, 36, -5, 36, -5, 43, -5, 40];
  const levels = [120, 163, 213, 262, 320, 381, 450, 531];
  function boardPoint(bar, w, clock, h) {
    const phone = compact(w, h);
    // The tablet HUD size can be changed without moving the board.
    // When the whole top strip is visible, scale the grid with the viewport.
    const tablet = clock && clock.y / h > 0.048 && w / h >= 1.3 && w / h <= 1.37;
    const s = phone ? h / 715 : tablet ? w / 1440 : clock?.scale || bar.width / 62;
    const x = (bar.x + bar.width / 2 - w / 2) / s;
    const y = (phone ? bar.y / (h / 810) : (bar.y - (clock?.y ?? 56 * s)) / s + 56) + (bar.slots ? 25 : 0);
    const baseY = phone ? [112, 164, 207, 249, 296, 360, 436, 521] : levels;
    return { x, y, baseY };
  }
  function gridEstimate(bar, w, clock, h) {
    const { x, y, baseY } = boardPoint(bar, w, clock, h);
    const own = bar.side === 'board';
    const possible = [];
    for (let row = own ? 4 : 0; row < (own ? 8 : 4); row++) {
      const f = (x - centers[row]) / pitches[row];
      const column = clamp(round(f), -3, 3);
      const dist = Math.hypot((f - column) * 3, (y - baseY[row]) / (row < 4 ? 24 : 29));
      const at = String.fromCharCode(65 + (own ? row - 4 : 3 - row)) + (own ? column + 4 : 4 - column);
      possible.push({ at, dist, row, column });
    }
    possible.sort((a, b) => a.dist - b.dist);
    const [first, second] = possible;
    const at = first.dist <= 1.55 ? first.at : null;
    const uncertain = !at || first.dist > 1 || second.dist - first.dist < 0.42;
    return { x, y, baseY, first, second, cell: { at, uncertain } };
  }
  function project(bar, w, clock, h) {
    return gridEstimate(bar, w, clock, h).cell;
  }

  // Cell indices follow the engine's row-major 7 x 8 board. A moving unit
  // can cross the midline. Correct for its own bar height measured at rest.
  function barOffset(point, cell) {
    const row = Math.floor(cell / 7);
    const dx = point.x - centers[row] - ((cell % 7) - 3) * pitches[row];
    const dy = point.y - point.baseY[row];
    return { dx: clamp(dx, -32, 32), dy: clamp(dy, -34, 34) };
  }
  function combatCell(point, { dx = 0, dy = 0 } = {}) {
    const choices = [];
    for (const [row, level] of point.baseY.entries()) {
      const col = (point.x - dx - centers[row]) / pitches[row] + 3;
      const x = clamp(round(col), 0, 6);
      const height =
        (point.baseY[Math.min(7, row + 1)] - point.baseY[Math.max(0, row - 1)]) /
        (row === 0 || row === 7 ? 1 : 2);
      const distance = Math.hypot(col - x, (point.y - dy - level) / height);
      choices.push({ cell: row * 7 + x, distance });
    }
    choices.sort((a, b) => a.distance - b.distance);
    const [first, next] = choices;
    if (first.distance > 0.68) return null;
    return { cell: first.cell, uncertain: first.distance > 0.4 || next.distance - first.distance < 0.18 };
  }

  // Different model heights move the HUD without moving the feet. Only reconsider
  // a close second choice when both of its neighbors agree on the local grid.
  function projectFormation(bars, w, clock, h) {
    const grid = bars.map((b) => gridEstimate(b, w, clock, h));
    const occupied = new Map(),
      claims = new Map();
    // Rows 0..3 and 4..7 are distinct even if the two cell names are identical.
    const key = (row, column) => row * 7 + column;
    for (const [i, p] of grid.entries()) {
      if (!p.cell.at) continue;
      const id = key(p.first.row, p.first.column);
      const usable = !p.cell.uncertain && (bars[i].fill ?? 1) > 0.65;
      occupied.set(id, usable && !occupied.has(id) ? p : null);
    }
    for (const [i, p] of grid.entries()) {
      const { row, column, at, dist } = p.second;
      const id = key(row, column);
      if (!p.cell.at || (bars[i].fill ?? 1) <= 0.65 || occupied.has(id) || Math.abs(column) === 3) continue;
      if (Math.abs(p.first.row - row) !== 1 || dist > 1.65 || dist - p.first.dist > 0.8) continue;
      const left = occupied.get(id - 1),
        right = occupied.get(id + 1);
      if (!left || !right) continue;
      const pitch = pitches[row],
        gap = Math.abs(p.baseY[row] - p.baseY[p.first.row]);
      if (Math.abs(right.x - left.x - 2 * pitch) > 0.24 * pitch) continue;
      if (Math.abs(p.x - (left.x + right.x) / 2) > 0.14 * pitch) continue;
      if (Math.abs(left.y - right.y) > 0.23 * gap || Math.abs(p.y - (left.y + right.y) / 2) > 0.74 * gap)
        continue;
      claims.set(id, claims.has(id) ? null : { i, at });
    }
    // Apply at the end so a correction cannot become an anchor for another one.
    const cells = grid.map((p) => p.cell);
    for (const c of claims.values()) if (c) cells[c.i] = { at: c.at, uncertain: true };
    return cells;
  }

  // Estimate visible equipment slots by their four straight edges. A slot
  // count is a hint; it must never be treated as an equipment identity.
  function itemSlots({ data, width: w, height: h }, bar, s) {
    const lum = (x, y) => {
      const i = 4 * (round(y) * w + round(x));
      return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    };
    let slots = 0;
    for (let slot = 0; slot < 3; slot++) {
      const cx = bar.x + (3 + 24 * slot) * s;
      const cy = bar.y + 22 * s;
      if (cx < 12 * s || cy + 13 * s >= h || cx + 13 * s >= w) break;
      let edges = 0;
      for (const [rx, ry] of [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
      ]) {
        let best = 0;
        for (let r = 8; r <= 11; r++) {
          let n = 0;
          for (let p = -7; p <= 7; p++) {
            const pixel = (q) => lum(cx + (q * rx + p * ry) * s, cy + (q * ry - p * rx) * s);
            const edge = pixel(r),
              outer = pixel(r + 2),
              inner = pixel(r - 2);
            if (
              (edge < 83 && outer - edge > 22) ||
              (inner - edge > 43 && edge < 75) ||
              (edge - outer > 63 && edge - inner > 22)
            )
              n++;
          }
          best = Math.max(n, best);
        }
        if (best >= 10) edges++;
      }
      if (edges < 3) break;
      slots++;
    }
    return slots;
  }
  // Subpixel scaling can hide the first border. Use the measured bar
  // width (as in regions) and require the original edge test to find a
  // pair of contiguous boxes over an entire 2×3 or 3×2 patch of offsets.
  // One rectangle, a single good offset, or a possible third icon cannot
  // trigger a correction. Never move the bar or borrow a later reading.
  function openingSlots(image, bar, s) {
    const slots = itemSlots(image, bar, s);
    if (slots >= 2 || bar.fill <= 0.65 || bar.width < 54) return slots;
    let previous = 0,
      earlier = 0;
    for (let dx = -2; dx <= 2; dx++) {
      let column = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const n = itemSlots(image, { x: bar.x + dx, y: bar.y + dy }, bar.width / 62);
        if (n === 2) column |= 1 << (dy + 2);
      }
      const both = previous & column,
        three = both & earlier;
      if (both & (both >> 1) & (both >> 2) || three & (three >> 1)) return 2;
      earlier = previous;
      previous = column;
    }
    return slots;
  }
  function readStage(image, c) {
    if (!c) return null;
    const phone = compact(image.width, image.height);
    if (!phone && c.y < 42 * c.scale) return null;
    const { scale: s, y } = c,
      mid = image.width / 2;
    const chars = phone
      ? digitsIn(
          image,
          mid - 269 * (image.height / 810),
          y - 12 * (image.height / 810),
          mid - 217 * (image.height / 810),
          y + 11 * (image.height / 810),
          image.height / 790
        )
      : digitsIn(image, mid - 231 * s, y - 47 * s, mid - 184 * s, y - 24 * s, s);
    if (chars.length !== 2 || chars.some((g) => g.err > 8 || g.margin < 1)) return null;
    const [stage, lane] = chars.map((g) => g.digit);
    if (stage < 1 || stage > 8 || lane < 1 || lane > 7) return null;
    return stage + '-' + lane;
  }
  function readDamage(panel) {
    const result = [];
    if (!panel) return result;
    let last = 9999999;
    for (const row of panel.rows) {
      const v = Number(row.glyphs.map((g) => g.digit).join(''));
      if (v > last || row.glyphs.some((g) => g.err > 11 || g.margin < 0.45)) result.push(null);
      else {
        result.push(v);
        last = v;
      }
    }
    return result;
  }
  // Independent of HP notch detection. A dark, readable strip can mean zero.
  // A covered strip, missing frame, or blue background must stay unknown.
  function manaFill({ data: d, width: w, height: h }, { x, y, width }, openingOnly = false) {
    if (
      ![x, y, width, w, h].every(Number.isInteger) ||
      width < 12 ||
      width > 200 ||
      x < 0 ||
      y < 0 ||
      x + width > w ||
      d?.length !== w * h * 4
    )
      return null;
    const s = width / 62;
    if (y + round(10 * s) >= h) return null;
    const dark = (i) => d[i] + d[i + 1] + d[i + 2] < 245 && Math.max(d[i], d[i + 1], d[i + 2]) < 142;
    const at = (j, dy) => 4 * ((y + round(dy * s)) * w + x + j);
    const edge = [8, 9, 10].some((dy) => {
      let count = 0;
      for (let j = 0; j < width; j++) if (dark(at(j, dy))) count++;
      return count >= width * 0.64;
    });
    if (!edge) return null;
    let last = -1,
      obscured = 0,
      firstCover = width;
    // The dark end cap can desaturate a whole compression block, making
    // a short starting meter look empty. A disconnected blue object must
    // never count. Require two cyan rows all the way from the left, then
    // a continuous double row passing the usual full colour check.
    let prefix = openingOnly,
      solid = 0;
    for (let j = 0; j < width; j++) {
      let blue = 0,
        cyan = 0,
        background = 0;
      for (let dy = 4; dy <= 7; dy++) {
        const i = at(j, dy),
          r = d[i],
          g = d[i + 1],
          b = d[i + 2];
        const hue = b > 100 && g > r + 14 && b >= g - 12;
        if (hue) cyan++;
        if (hue && b - r >= 55) blue++;
        else if (dark(i)) background++;
      }
      if (prefix && j && last < 0) {
        if (cyan < 2 || (!solid && j > round(8 * s))) prefix = false;
        else if (blue >= 2) {
          if (++solid >= Math.max(6, round(6 * s))) last = j;
        } else if (solid) prefix = false;
      }
      if (blue && j - last <= Math.max(3, round((last < 0 ? 6 : 3) * s))) last = j;
      else if (!blue && background < 2) {
        obscured++;
        firstCover = Math.min(firstCover, j);
      }
    }
    if (obscured > width * 0.12 || (obscured && firstCover <= last + 2)) return null;
    return ratio(last + 1, width);
  }
  // In the supported HUD skins, one narrow black notch corresponds to
  // approximately 300 HP. Use several notch positions to reduce pixel noise.
  // Keep this a measurement, never a server-side combat rule.
  function gauge(image, b, openingOnly = false) {
    const { width: w, data: d } = image;
    const mana_fill = manaFill(image, b, openingOnly);
    if (b.fill < 0.64) return { hp_estimate: null, mana_fill };
    const s = b.width / 62;
    const lum = [],
      indices = [];
    for (let j = 0; j < b.width; j++) {
      let sum = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const i = 4 * (round(b.y + dy * s) * w + b.x + j);
        sum += Math.max(d[i], d[i + 1], d[i + 2]);
      }
      lum.push(sum / 5);
    }
    const step = Math.max(1, round(2 * s));
    for (let j = step; j < Math.min(lum.length - step, b.width * b.fill - 2 * s); j++) {
      const contrast = (lum[j - step] + lum[j + step]) * 0.5 - lum[j];
      if (contrast < 23) continue;
      if (indices.length && j - indices.at(-1).last <= step) {
        const last = indices.at(-1);
        last.sum += j * contrast;
        last.weight += contrast;
        last.last = j;
      } else indices.push({ sum: j * contrast, weight: contrast, last: j });
    }
    const ticks = indices.map((t) => t.sum / t.weight).filter((t) => t > 3.2 * s);
    let hp = null;
    if (ticks.length) {
      const first = ticks[0];
      let numerator = 0,
        denominator = 0;
      for (const [i, t] of ticks.entries()) {
        if (Math.abs(t / (i + 1) - first) > Math.max(1.75 * s, 0.12 * first)) break;
        numerator += (i + 1) * t;
        denominator += (i + 1) ** 2;
      }
      if (denominator && (first > 17 * s || denominator > 1)) {
        const estimated = (300 * (b.width - 0.45 * s) * denominator) / numerator;
        if (estimated > 290 && estimated <= 6800) hp = round(estimated / 10) * 10;
      }
    }
    return { hp_estimate: hp, mana_fill };
  }
  // Legacy colour bins remain readable by older offline callers. New opening
  // and score paths use spatial descriptors and never mix the two formats.
  function fingerprint({ data: d, width: w, height: h }, cx, cy, rx, ry) {
    const freq = Array(40).fill(0);
    let seen = 0;
    for (let j = -8; j <= 8; j++)
      for (let k = -8; k <= 8; k++) {
        if (k * k + j * j > 80) continue;
        const x = round(cx + (k * rx) / 8),
          y = round(cy + (j * ry) / 8);
        if (x < 0 || x >= w || y < 0 || y >= h) continue;
        const i = 4 * (w * y + x),
          r = d[i],
          g = d[i + 1],
          b = d[i + 2];
        const hi = Math.max(r, g, b),
          lo = Math.min(r, g, b),
          span = hi - lo;
        if (span < 26 || span * 4 < hi) freq[Math.floor(hi / 64)]++;
        else {
          const h = hi === r ? ((g - b) / span + 6) % 6 : hi === g ? (b - r) / span + 2 : (r - g) / span + 4;
          freq[4 + Math.floor(hi / 86) * 12 + (round(h * 2) % 12)]++;
        }
        seen++;
      }
    return seen < 150 ? null : freq.map((v) => round(100 * Math.sqrt(v / seen)));
  }
  // 8 x 8 spatial moments, not pixels. Remove each channel's mean and
  // normalise its energy before quantising. A noise floor avoids amplifying
  // near-grey compression noise. Gradients are computed on the pooled cells.
  function spatial(image, cx, cy, width, height = width, body = false) {
    const { data, width: w, height: h } = image;
    const x0 = cx - width / 2,
      y0 = cy - height / 2;
    if (!(width >= 6 && height >= 6 && x0 >= 0 && y0 >= 0 && x0 + width <= w && y0 + height <= h))
      return null;
    const y = [],
      u = [],
      v = [],
      gradient = [],
      color = Array(48).fill(0);
    const n = Math.min(5, Math.max(2, round(Math.min(width, height) / 8)));
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        let red = 0,
          green = 0,
          blue = 0;
        for (let dy = 0; dy < n; dy++) {
          const py = Math.floor(y0 + ((row + (dy + 0.5) / n) * height) / 8);
          for (let dx = 0; dx < n; dx++) {
            const px = Math.floor(x0 + ((col + (dx + 0.5) / n) * width) / 8);
            const i = (py * w + px) * 4;
            red += data[i];
            green += data[i + 1];
            blue += data[i + 2];
            if (!body) continue;
            const r = data[i],
              g = data[i + 1],
              b = data[i + 2];
            const hi = Math.max(r, g, b),
              span = hi - Math.min(r, g, b);
            const offset = row < 4 ? 0 : 24;
            const sat = clamp((span - 12) / 45, 0, 1);
            color[offset + Math.floor(hi / 64)] += 1 - sat;
            if (!sat) continue;
            const hue =
              hi === r ? ((g - b) / span + 6) % 6 : hi === g ? (b - r) / span + 2 : (r - g) / span + 4;
            const index = (hue * 10) / 6,
              bucket = Math.floor(index);
            const band = offset + (hi < 134 ? 4 : 14);
            color[band + (bucket % 10)] += sat * (1 - (index - bucket));
            color[band + ((bucket + 1) % 10)] += sat * (index - bucket);
          }
        }
        const k = n * n;
        y.push((red + 2 * green + blue) / (4 * k));
        u.push((red - green) / k);
        v.push((blue - (red + green) / 2) / k);
      }
    }
    for (let i = 0; i < y.length; i++) {
      const dx = y[i % 8 === 7 ? i : i + 1] - y[i % 8 === 0 ? i : i - 1];
      const dy = y[i >= 56 ? i : i + 8] - y[i < 8 ? i : i - 8];
      gradient.push(Math.hypot(dx, dy));
    }
    const key = [];
    let energy = 0;
    for (const channel of [y, u, v, gradient]) {
      const mean = average(channel);
      const length = Math.sqrt(channel.reduce((s, a) => s + (a - mean) ** 2, 0));
      if (channel !== gradient) energy += length;
      const scale = (channel === y ? 120 : channel === gradient ? 65 : 80) / Math.max(80, length);
      for (const a of channel) key.push(round((a - mean) * scale));
    }
    if (energy < 96) return null;
    if (body) for (const value of color) key.push(round(100 * Math.sqrt(value / (32 * n * n))));
    return key;
  }
  function iconKey(image, fraction = 0.8) {
    return spatial(image, image.width / 2, image.height / 2, Math.min(image.width, image.height) * fraction);
  }
  function alignments(image, x, y, size, outer = false) {
    const keys = [spatial(image, x, y, size)];
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) if (i || j) keys.push(spatial(image, x + i, y + j, size));
    // Allow a second pixel of decoder jitter only for large enough item
    // crops. The centre and first ring retain their original ordering.
    if (outer && size >= 14)
      for (let i = -2; i <= 2; i++)
        for (let j = -2; j <= 2; j++)
          if (Math.abs(i) === 2 || Math.abs(j) === 2) keys.push(spatial(image, x + i, y + j, size));
    return keys;
  }
  function regions(b) {
    const s = b.width / 62;
    return {
      unit: { x: b.x + b.width * 0.5, y: b.y + (b.slots ? 59 : 40) * s, width: 40 * s, height: 48 * s },
      gear: Array.from({ length: b.slots }, (_, i) => ({
        x: b.x + (3 + 24 * i) * s,
        y: b.y + 22 * s,
        width: 16 * s,
        height: 16 * s,
      })),
    };
  }
  function signatures(image, b) {
    const { unit, gear } = regions(b);
    const shifts = gear.map((r) => alignments(image, r.x, r.y, r.width, true));
    return {
      unit: spatial(image, unit.x, unit.y, unit.width, unit.height, true),
      gear: shifts.map((keys) => keys[0]),
      shifts,
    };
  }
  function cosine(a, b, start, end) {
    let dot = 0,
      aa = 0,
      bb = 0;
    for (let i = start; i < end; i++) {
      dot += a[i] * b[i];
      aa += a[i] ** 2;
      bb += b[i] ** 2;
    }
    return aa && bb ? clamp(dot / Math.sqrt(aa * bb), -1, 1) : 0;
  }
  // The HUD can sit higher on a short model. Compare only the overlapping
  // cells, re-centering each channel there. No wrap at row boundaries.
  function alignedBody(a, b) {
    let best = 0;
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) {
        const count = (8 - Math.abs(dx)) * (8 - Math.abs(dy));
        for (const mirror of [false, true]) {
          let aa = 0,
            bb = 0,
            ab = 0;
          for (let channel = 0; channel < 256; channel += 64) {
            let ax = 0,
              bx = 0;
            for (let row = Math.max(0, -dy); row < Math.min(8, 8 - dy); row++) {
              for (let col = Math.max(0, -dx); col < Math.min(8, 8 - dx); col++) {
                const x = a[channel + row * 8 + col];
                const y = b[channel + (row + dy) * 8 + (mirror ? 7 - col - dx : col + dx)];
                ax += x;
                bx += y;
                aa += x * x;
                bb += y * y;
                ab += x * y;
              }
            }
            aa -= (ax * ax) / count;
            bb -= (bx * bx) / count;
            ab -= (ax * bx) / count;
          }
          if (aa < 1 || bb < 1) continue;
          const penalty = 0.025 * (Math.abs(dx) + Math.abs(dy)) + (mirror ? 0.022 : 0);
          best = Math.max(best, ab / Math.sqrt(aa * bb) - penalty);
        }
      }
    return best;
  }
  function unitSimilarity(a, b, align = true) {
    if (a?.length !== 304 || b?.length !== 304) return 0;
    // The two hue distributions survive idle animation better than structure
    // alone. Centered channels distinguish models on similar coloured boards.
    const shape = cosine(a, b, 0, 256);
    const hue = 0.5 * (cosine(a, b, 256, 280) + cosine(a, b, 280, 304));
    const direct = 0.46 * shape + 0.54 * hue;
    if (!align || hue < 0.7 || direct >= 0.9) return direct;
    const aligned = alignedBody(a, b);
    return aligned >= 0.35 ? Math.max(direct, 0.4 * aligned + 0.6 * hue) : direct;
  }
  // The centre is stored first, followed by the eight neighbours in
  // column-major order. Interpolate half-pixel probes in feature space so
  // resampling by a decoder does not require another group of pixel reads.
  function iconProbes(keys) {
    const probes = (keys.length === 256 ? [keys] : keys).filter((k) => k?.length === 256);
    if (![9, 25].includes(keys.length) || probes.length < 2) return probes;
    const grid = [...keys.slice(1, 5), keys[0], ...keys.slice(5, 9)];
    function blend(...vectors) {
      if (vectors.some((v) => v?.length !== 256)) return;
      // Cosine ignores the common scale.
      probes.push(vectors[0].map((_, i) => vectors.reduce((sum, v) => sum + v[i], 0)));
    }
    for (let i = 0; i < 9; i++) {
      if (i % 3 !== 2) blend(grid[i], grid[i + 1]);
      if (i < 6) blend(grid[i], grid[i + 3]);
      if (i < 6 && i % 3 !== 2) blend(grid[i], grid[i + 1], grid[i + 3], grid[i + 4]);
    }
    return probes;
  }
  function iconMatches(keys, templates) {
    if (!Array.isArray(keys)) return [];
    const probes = iconProbes(keys);
    const best = new Map();
    for (const { id, key } of templates) {
      if (key?.length !== 256) continue;
      for (const k of probes) {
        const score = cosine(k, key, 0, 256);
        if (score > (best.get(id) ?? -Infinity)) best.set(id, Math.max(0, score));
      }
    }
    return [...best]
      .map(([id, score]) => ({ id, score: ratio(score, 1) }))
      .sort((a, b) => b.score - a.score || a.id - b.id);
  }
  function iconSimilarity(a, b) {
    return a?.length === 256 && b?.length === 256 ? cosine(a, b, 0, 256) : 0;
  }
  // For temporal continuity only. If the HUD moved by a pixel, both
  // centres must match a neighbouring crop in the other frame.
  function sameSlot(a, b, slot) {
    const x = a?.gear?.[slot],
      y = b?.gear?.[slot];
    if (iconSimilarity(x, y) >= 0.9) return true;
    const aligned = (probes, key) =>
      probes?.length >= 9 && iconProbes(probes.slice(0, 9)).some((p) => iconSimilarity(p, key) >= 0.94);
    return aligned(a?.shifts?.[slot], y) && aligned(b?.shifts?.[slot], x);
  }
  // Only for the result panel. Establish a portrait against the whole library
  // before looking for exactly one friendly actor. Do not break a tie by rank.
  function scoreActors(rows, members, templates) {
    const actors = (rows ?? []).map((keys) => {
      const [a, b] = iconMatches(keys, templates);
      if (!a || a.score < 0.78 || a.score - (b?.score ?? 0) < 0.1) return null;
      const matches = members.filter((m) => m.side === 'board' && m.id === a.id);
      return matches.length === 1 ? matches[0].actor : null;
    });
    return actors.map((id) => (actors.filter((other) => other === id).length === 1 ? id : null));
  }
  function identity(key, labels, maxDistance) {
    if (!Array.isArray(key) || !Array.isArray(labels)) return null;
    const nearest = new Map();
    for (const label of labels) {
      if (!Array.isArray(label?.key) || label.key.length !== key.length) continue;
      const distance = Math.sqrt(key.reduce((sum, v, i) => sum + (v - label.key[i]) ** 2, 0) / 20000);
      if (distance < (nearest.get(label.id) ?? Infinity)) nearest.set(label.id, distance);
    }
    const [first, second] = [...nearest].sort((a, b) => a[1] - b[1]);
    if (!first || first[1] > maxDistance || (second && second[1] - first[1] < 0.07)) return null;
    return { id: first[0], distance: ratio(first[1], 1) };
  }
  // Compare the *opening* panel only. Subtract a confirmed flat bonus once.
  // A missing slot is not zero bonus. Keep a wider one-sided upper bound
  // for unknown equipment and augments, and never let cost alone confirm an id.
  function suggest(bar, catalog, stats, stage = '', { items = [], bonuses = {}, all = false } = {}) {
    const worn = items.filter(Boolean);
    const unknown = worn.length < (bar.slots || 0);
    const flat = (field) => worn.reduce((n, id) => n + (bonuses[id]?.[field] ?? 0), 0);
    const equippedHp = flat('hp');
    // At the reset, the opening HUD can switch from base to equipped HP.
    // Only a measured rise covering the entire bonus can explain why the
    // stable median is still a pre-activation reading. Never fit this per id.
    const beforeHpGain = equippedHp > 0 && bar.pooled >= 3 && bar.hudHpGain >= equippedHp;
    const hpBonus = beforeHpGain ? 0 : equippedHp,
      startBonus = flat('start');
    const haveHp = bar.hp_estimate > 0,
      haveMana = Number.isFinite(bar.mana_fill);
    if (!haveHp && !haveMana && !all) return [];
    const scored = [];
    for (const h of catalog) {
      const panel = stats[h.key],
        hp = panel?.hp?.[bar.star - 1];
      if (!hp || hp < 1) continue;
      const hpError = haveHp ? (bar.hp_estimate - hpBonus - hp) / hp : null;
      const expected = panel.cap > 0 ? clamp((panel.start + startBonus) / panel.cap, 0, 1) : 0;
      const manaError = haveMana ? Math.abs(bar.mana_fill - expected) : null;
      const plausible =
        (hpError == null || (hpError >= -0.085 && hpError <= (unknown ? 0.52 : 0.14))) &&
        (manaError == null || manaError <= (unknown ? 0.46 : 0.19));
      if (!plausible && !all) continue;
      const early = Number((stage || '')[0]) === 2;
      const cost = early ? Math.max(0, (panel.cost ?? 1) - 2) * 0.45 : 0;
      const hpLoss = hpError == null ? 0.72 : Math.abs(hpError) / (unknown && hpError > 0 ? 0.18 : 0.052);
      const manaLoss = manaError == null ? 0.45 : manaError / (unknown ? 0.16 : 0.079);
      const error = hpLoss + manaLoss + cost;
      scored.push({
        id: h.id,
        error: ratio(error, 1),
        hpError,
        manaError,
        plausible,
        unknown,
        hpBonus,
        ...(beforeHpGain ? { beforeHpGain } : {}),
        startBonus,
        cost,
      });
    }
    scored.sort((a, b) => a.error - b.error || a.id - b.id);
    return all ? scored : scored.slice(0, 5);
  }
  // An HTML media seek addresses the frame covering currentTime. Where the
  // decoder exposes presentation timestamps, reject a future or stale frame.
  function atOrBefore(video, time) {
    if (video.seeking || video.readyState < 2 || Math.round(video.currentTime * 1e6) > time * 1000)
      return false;
    if (typeof VideoFrame === 'undefined') return true;
    let frame;
    try {
      frame = new VideoFrame(video);
      return frame.timestamp <= time * 1000 && frame.timestamp >= (time - 1000) * 1000;
    } catch {
      return false;
    } finally {
      frame?.close();
    }
  }
  function analyze(image, time = 0, config = {}) {
    if (config.openingOnly && time > (config.start_ms ?? time)) throw Error('开局画面晚于开战时刻');
    if (
      !Number.isFinite(time) ||
      time < 0 ||
      image.width < 80 ||
      image.height < 60 ||
      image.width * image.height * 4 !== image.data.length
    )
      throw Error('无效的图像或时间');
    const clock = findClock(image);
    const bars = findBars(image, clock, config);
    const scale = ruler(image.width, image.height, clock);
    const slots = config.openingOnly ? openingSlots : itemSlots;
    for (const b of bars) b.slots = slots(image, b, scale);
    const cells = projectFormation(bars, image.width, clock, image.height);
    for (const [i, b] of bars.entries()) {
      Object.assign(b, cells[i], gauge(image, b, config.openingOnly));
      if (config.labels && !config.scanOnly) b.keys = signatures(image, b);
    }
    const stage = readStage(image, clock);
    if (config.openingOnly)
      return { time: round(time), width: image.width, height: image.height, clock, stage, bars };
    const panel = scorePanel(image, clock);
    const damage = readDamage(panel);
    const score_keys =
      config.labels && panel
        ? panel.rows.map((r) =>
            alignments(image, panel.x - 25 * panel.scale, r.center + 7 * panel.scale, 26 * panel.scale)
          )
        : undefined;
    return {
      time: round(time),
      width: image.width,
      height: image.height,
      clock,
      stage,
      bars,
      damage,
      score_keys,
    };
  }
  function vote(values) {
    const hist = new Map();
    for (const v of values) if (v != null) hist.set(v, (hist.get(v) || 0) + 1);
    return [...hist].sort((a, b) => b[1] - a[1])[0] || [null, 0];
  }
  function consensus(frames) {
    const best = Math.max(0, ...frames.map((f) => f.damage?.length || 0));
    const values = [],
      support = [];
    let last = 9999999;
    for (let i = 0; i < best; i++) {
      const votes = frames.map((f) => f.damage?.[i]);
      const [value, count] = vote(votes);
      if (count < 2 || count <= votes.filter((x) => x != null).length / 2 || value > last) values.push(null);
      else {
        values.push(value);
        last = value;
      }
      support.push(count);
    }
    return { values, support };
  }
  // Snap to a frame just before the clock resets; reject a scouted board with
  // reversed colours or a view occluded by a modal window. No synthetic units.
  function deployment(frames, start) {
    const options = [];
    let inverted = false;
    for (const f of frames) {
      if (f.time < start - 1550 || f.time > start) continue;
      const bars = f.bars.filter((b) => b.fill > 0.65);
      const a = bars.filter((b) => b.side === 'board'),
        b = bars.filter((b) => b.side === 'opponent');
      if (!a.length || !b.length) continue;
      if (average(a.map((z) => z.y)) < average(b.map((z) => z.y))) {
        inverted = true;
        continue;
      }
      const assigned = bars.filter((z) => z.at);
      const places = new Set(assigned.map((z) => z.side + z.at));
      if (!assigned.some((z) => z.side === 'board') || !assigned.some((z) => z.side === 'opponent')) continue;
      const quality =
        places.size * 10 -
        (bars.length - places.size) * 4 -
        assigned.filter((z) => z.uncertain).length -
        Math.abs(f.time - start) / 1100;
      options.push({ time: f.time, bars, quality, duplicates: places.size < assigned.length });
    }
    options.sort((a, b) => b.quality - a.quality);
    if (!options.length) return { opening: null, reason: inverted ? 'scouting' : 'occluded' };
    const { time, bars, duplicates } = options[0];
    return {
      opening: { time, bars },
      reason: duplicates || bars.some((b) => b.uncertain) ? 'placement' : null,
    };
  }
  function situation(f) {
    const present = (side) => f.bars.some((b) => b.side === side && b.fill >= 0.1);
    const a = present('board'),
      b = present('opponent');
    return a && b ? 'both' : a ? 'board' : b ? 'opponent' : null;
  }
  function finish(frames, start, step) {
    // The score pane can be opened manually. Anchor it to a sustained
    // disappearance of one side; never treat a camera cut alone as victory.
    const status = frames.map(situation);
    let engaged = 0,
      first = null;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      if (f.time < start) continue;
      if (status[i] === 'both' && f.bars.filter((b) => b.fill > 0.18).length >= 2) {
        if (first == null) first = f.time;
        engaged++;
        continue;
      }
      const outcome = status[i];
      if (engaged < 2 || !outcome || outcome === 'both' || f.time - start < 1800) continue;
      const stable = Math.max(1250, step * 1.9);
      const window = [];
      let reverse = false;
      for (let j = i; j < frames.length && frames[j].time - f.time <= Math.max(3000, step * 3); j++) {
        if (status[j] && status[j] !== outcome) {
          reverse = true;
          break;
        }
        if (status[j] === outcome) window.push(frames[j]);
      }
      if (reverse || !window.length || window.at(-1).time - f.time < stable) continue;
      const panel = frames.filter(
        (x) => x.time >= f.time - 500 && x.time <= f.time + 9900 && x.damage?.length
      );
      const { values, support } = consensus(panel);
      const best = panel
        .map((x) => ({
          time: x.time,
          count: x.damage.reduce((n, value, k) => n + Number(value != null && value === values[k]), 0),
        }))
        .sort((a, b) => b.count - a.count)[0];
      const prev = frames
        .slice(0, i)
        .reverse()
        .find((x) => situation(x) === 'both');
      if (!prev || f.time - prev.time > 9500) continue;
      // The shop can hide both bars, or just one side. After a cut, the score
      // and a stable surviving side can retain the outcome, but not a point time.
      const hasScores = values.some((x) => x != null);
      // Menus can mask one team for several seconds. If combat resumes
      // before a reliable settlement, discard this candidate entirely.
      const later = frames
        .slice(i + 1)
        .filter(
          (x) =>
            x.time - f.time <= 12000 &&
            situation(x) === 'both' &&
            x.bars.filter((b) => b.fill > 0.18).length >= 2
        );
      if (
        later.length >= Math.max(2, Math.floor(950 / step)) &&
        (!hasScores || later[0].time - best.time < 2000)
      )
        continue;
      const livePanel = frames.some(
        (x) => x.time >= f.time - 2800 && x.time < f.time - 450 && x.damage?.length
      );
      const panelGap = livePanel && best && best.time - f.time > 2400;
      const hidden = f.time - prev.time > Math.max(1500, step * 1.8) || panelGap;
      if (hidden && (!hasScores || window.length < 3)) continue;
      if (panelGap && frames.some((x) => x.time > f.time && x.time < best.time && situation(x) === 'both'))
        continue;
      const flags = [];
      if (hidden) flags.push('hidden_end');
      if (first - start > 2000) flags.push('late_view');
      if (!values.some((x) => x != null)) flags.push('no_score');
      if (values.some((x) => x == null)) flags.push('unreadable');
      if (window.length < 3) flags.push('short_tail');
      return {
        outcome,
        end: hidden ? null : f.time,
        end_range_ms: [prev.time, panelGap ? best.time : f.time],
        duration_ms: hidden ? null : f.time - start,
        score_time: best?.time ?? null,
        score_keys: panel.find((x) => x.time === best?.time)?.score_keys,
        damage: values,
        support,
        flags,
      };
    }
    return {
      outcome: null,
      end: null,
      end_range_ms: null,
      duration_ms: null,
      score_time: null,
      damage: [],
      support: [],
      flags: ['incomplete'],
    };
  }
  // A player can close the score pane in under a quarter of a second.
  // Re-read a small interval only when a combat result lacks a reliable score.
  // Equal timestamps and seeks near the first pass never get a second vote.
  async function refineScores(frames, results, read) {
    let sampled = 0;
    for (const r of results) {
      const center = r.score_time ?? r.end;
      if (!r.outcome || center == null || (r.damage.length && !r.damage.includes(null))) continue;
      const from = r.score_time != null ? -240 : -360;
      const to = r.score_time != null ? 240 : 780;
      const nearby = frames.filter((f) => f.time >= center + from - 45 && f.time <= center + to + 45);
      const panel = nearby.filter((f) => f.damage?.length);
      for (let dt = from; dt <= to; dt += 60) {
        const time = center + dt;
        if (
          time < frames[0].time ||
          time > frames.at(-1).time ||
          nearby.some((f) => Math.abs(f.time - time) < 45)
        )
          continue;
        const frame = await read(time);
        sampled++;
        if (frame?.damage?.length) panel.push(frame);
      }
      if (panel.length < 2) continue;
      const { values, support } = consensus(panel);
      if (!values.some((v) => v != null)) continue;
      const merged = Array.from(
        { length: Math.max(r.damage.length, values.length) },
        (_, i) => r.damage[i] ?? values[i] ?? null
      );
      let prev = Infinity;
      for (const v of merged)
        if (v != null) {
          if (v > prev) {
            prev = -1;
            break;
          }
          prev = v;
        }
      if (prev < 0 || merged.filter((v) => v != null).length <= r.damage.filter((v) => v != null).length)
        continue;
      const best = panel
        .map((f) => ({ f, count: f.damage.filter((v, i) => v != null && v === merged[i]).length }))
        .sort((a, b) => b.count - a.count)[0].f;
      r.score_time = best.time;
      r.score_keys = best.score_keys;
      r.support = merged.map((_, i) => (r.damage[i] != null ? r.support[i] : support[i] || 0));
      r.damage = merged;
      r.flags = r.flags.filter((k) => k !== 'no_score' && k !== 'unreadable');
      if (merged.includes(null)) r.flags.push('unreadable');
    }
    return sampled;
  }
  function rounds(frames) {
    if (frames.length < 3) return [];
    const gaps = frames
      .slice(1)
      .map((f, i) => f.time - frames[i].time)
      .sort((a, b) => a - b);
    if (gaps[0] <= 0) throw Error('采样时间必须递增');
    const step = gaps[gaps.length >> 1];
    const rises = [];
    let previous = null;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      if (!f.clock) continue;
      if (
        f.clock.fill >= 0.88 &&
        ((previous && previous.clock.fill < 0.45 && f.time - previous.time < 3000) ||
          (!previous && i <= 1 && f.clock.fill > 0.98))
      )
        rises.push(i);
      previous = f;
    }
    // A short shop overlay can hide the reset at battle start. Only
    // extrapolate from a visible 6 s deployment clock, then verify the
    // falling battle clock and contact independently. Do not time such fights.
    const estimates = new Set();
    for (const i of rises) {
      const start = frames[i].time;
      const deploy = frames
        .slice(i, i + Math.ceil(5900 / step))
        .filter((f) => f.clock && f.time >= start + 1900 && f.time < start + 5700);
      if (
        deploy.length < 2 ||
        deploy.filter((f) => Math.abs(1 - (f.time - start) / 6000 - f.clock.fill) < 0.13).length <
          deploy.length * 0.65
      )
        continue;
      let j = i;
      while (j < frames.length && frames[j].time < start + 6000 - step * 0.5) j++;
      if (
        j === frames.length ||
        Math.abs(frames[j].time - start - 6000) > step ||
        rises.some((k) => Math.abs(frames[k].time - frames[j].time) < 1800)
      )
        continue;
      estimates.add(j);
    }
    const out = [];
    for (const i of [...rises, ...estimates].sort((a, b) => a - b)) {
      const start = frames[i].time;
      if (out.length && start - out.at(-1).start < 17000) continue;
      let stop = i;
      while (stop < frames.length && frames[stop].time <= start + 44000) stop++;
      const block = frames.slice(i, stop);
      const at = block.filter((f) => f.clock && f.time >= start + 2200 && f.time <= start + 5200);
      // A 6 s deployment clock, 30 s planning clock and 30 s battle clock
      // can all reset to full. Require sustained contact in addition to rate.
      const steady = at.filter((f) => Math.abs(1 - (f.time - start) / 30000 - f.clock.fill) < 0.067);
      if (!steady.length || steady.length < at.length * 0.52) continue;
      const stage = vote(block.slice(0, Math.ceil(6000 / step)).map((f) => f.stage))[0];
      if (stage && !/^[2-8]-[12356]$/.test(stage)) continue;
      const before = frames.slice(Math.max(0, i - Math.ceil(1700 / step)), i + 1);
      const { opening, reason } = deployment(before, start);
      const both = block.filter(
        (f) =>
          f.time - start < 22500 &&
          ['board', 'opponent'].every((side) => f.bars.some((b) => b.side === side && b.fill > 0.3))
      );
      if (both.length < Math.max(2, Math.floor(1150 / step))) continue;
      const wasDeployment = rises.some((v) => v < i && Math.abs(start - frames[v].time - 6000) < 1500);
      if (!wasDeployment && !opening && !both.some((f) => f.time - start < 3000)) continue;
      const result = finish(block, start, step);
      if (!wasDeployment && !stage && result.outcome == null && !opening) continue;
      if (reason) result.flags.unshift(reason);
      if (!stage) result.flags.push('no_stage');
      if (!wasDeployment) result.flags.push('check_start');
      if (estimates.has(i)) {
        result.flags.push('hidden_start');
        result.duration_ms = null;
      }
      out.push({ stage, start, opening: estimates.has(i) ? null : opening, ...result });
    }
    return out;
  }
  return {
    analyze,
    atOrBefore,
    rounds,
    refineScores,
    findClock,
    insideArena,
    findBars,
    trackedFill,
    scorePanel,
    digitsIn,
    project,
    projectFormation,
    boardPoint,
    barOffset,
    combatCell,
    consensus,
    gauge,
    manaFill,
    identity,
    spatial,
    regions,
    unitSimilarity,
    iconKey,
    iconSimilarity,
    sameSlot,
    iconMatches,
    alignments,
    scoreActors,
    suggest,
    signatures,
    fingerprint,
  };
})();
