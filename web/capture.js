// All video decoding and frame measurements happen inside this browser.
// The simulator gets a clean formation, never raw images or video.
const scan = { job: null, report: null, frame: null, selected: null, source: null, points: [], deployed: null };
let mediaSequence = 0;
const scanWarnings = {
  scouting: '正在看其他棋盘',
  occluded: '开局被遮挡',
  late_view: '切回画面较晚',
  no_score: '未见稳定结算',
  unreadable: '部分数字模糊',
  short_tail: '片尾过短',
  incomplete: '战斗片段不完整',
  no_stage: '未读到回合号',
  hidden_end: '结算被遮挡，时长留空',
  hidden_start: '开战时钟被遮挡，已估算起点，时长留空',
  check_start: '请核对开战时间',
  placement: '位置待核对',
};
const atTime = (ms) =>
  ms == null
    ? '—'
    : Math.floor(ms / 60000) +
      ':' +
      (Math.floor(ms / 1000) % 60).toString().padStart(2, '0') +
      '.' +
      Math.floor((ms % 1000) / 100);
const videoSource = () => evidence.node?.tagName === 'VIDEO';
function cancelScan() {
  scan.job?.controller.abort();
  scan.job = null;
}
function resetScan(keepFile = false) {
  if (!keepFile) mediaSequence++;
  cancelScan();
  resetRoundView();
  Object.assign(scan, { report: null, frame: null, selected: null, source: null, points: [], deployed: null });
}
const mediaReady = (node, evt, signal) =>
  new Promise((resolve, reject) => {
    let timer;
    const done = (err) => {
      clearTimeout(timer);
      node.removeEventListener(evt, ready);
      node.removeEventListener('error', bad);
      signal?.removeEventListener('abort', abort);
      if (err) reject(err);
      else resolve();
    };
    const ready = () => done(),
      bad = () => done(Error('此视频不能定位到指定帧，请尝试本地 MP4 文件'));
    const abort = () => done(new DOMException('已停止扫描', 'AbortError'));
    if (signal?.aborted) {
      abort();
      return;
    }
    node.addEventListener(evt, ready);
    node.addEventListener('error', bad);
    signal?.addEventListener('abort', abort);
    timer = setTimeout(bad, 15000);
  });
async function seekRecording(node, ms, signal) {
  if (!Number.isFinite(node.duration)) throw Error('视频还未加载，请稍后重试');
  node.pause();
  const target = limit(ms / 1000, 0, Math.max(0, node.duration - 0.04));
  if (node.currentTime <= target && target - node.currentTime < 0.001 && node.readyState >= 2 && !node.seeking) return;
  const ready = mediaReady(node, 'seeked', signal);
  node.currentTime = target;
  await ready;
}
function decoder(node) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const w = node.videoWidth || node.naturalWidth,
    h = node.videoHeight || node.naturalHeight;
  if (!w || !h || !context) throw Error('等待画面加载后再识别');
  if (h / w > 1.25) throw Error('当前识别需要横屏对局画面，请先选取横屏素材');
  canvas.width = 1440;
  canvas.height = Math.round((720 * h) / w) * 2;
  return () => {
    context.drawImage(node, 0, 0, canvas.width, canvas.height);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  };
}
function scanActions() {
  if (!evidence.node) return '';
  if (scan.job)
    return `<div class="row gap8 reading"><progress id="scan-progress" value="${scan.job.done}" max="${scan.job.total}"></progress><span id="scan-label">正在分析</span>${btn('cancelScan', '停止', 'close')}</div>`;
  return `<div class="row gap8 wrap">${btn('inspectImage', videoSource() ? '识别当前帧' : '识别截图', 'target', 'btn soft')}
    ${videoSource() ? btn('scanOptions', '扫描录像', 'film', 'btn soft') : ''}
    ${scan.report ? btn('exportScan', '导出识别', 'download', 'btn plain') : ''}</div>`;
}
const barsSummary = (bars) =>
  sides.map((side) => team[side] + bars.filter((b) => b.side === side).length + ' 枚').join(' · ');
function drawMeasurements() {
  const host = $('#measurements');
  if (!host) return;
  const r = scan.report;
  const f = scan.frame;
  if (!r && !evidence.node) {
    host.innerHTML = '';
    return;
  }
  host.innerHTML =
    scanActions() +
    (scan.job
      ? ''
      : `
    ${
      f
        ? `<div class="measure-result">
    <div class="row spread gap8 wrap"><b>${esc(f.stage || '当前画面')} · ${atTime(f.time)}</b>
      <div class="row gap8">${f.bars.length && stillOpening(f) ? btn('reviewFrame', '校对开局', 'grid', 'btn soft', 'still') : ''}${f.damage.length && state.metrics ? btn('reviewScore', '核对伤害', 'compare', 'btn', 'still') : ''}</div></div>
    <small>${f.bars.length ? barsSummary(f.bars) : '未找到清晰的棋子血条'}${f.damage.length ? ' · 读到 ' + f.damage.length + ' 行结算' : ''}</small>
    <div class="scan-bars">${f.bars.map((b) => `<span class="side ${b.side}">${esc(b.at || '待定')}${b.uncertain ? '?' : ''} · ${b.star}星</span>`).join('')}</div>
    <p class="hint">${stillOpening(f) ? '格子只适用于开战前的静止画面。星级和装备槽位需校对。' : '此帧仅供复盘。请先扫描录像或标记开战，再选择开战时刻或此前一秒内的画面。'}</p></div>`
        : ''
    }
    ${
      r
        ? `<div class="scan-summary row spread gap8"><b>找到 ${r.rounds.length} 个对战回合</b><small>${r.fps} 帧/秒 · ${fmt(r.samples)} 帧${r.extra_samples ? ' + 复核 ' + fmt(r.extra_samples) + ' 帧' : ''}</small></div>
    ${scan.source === 'file' ? `<p class="hint">导入的测量记录 · ${esc(r.file)}。${evidence.name !== r.file ? '打开同名录像可定位画面。' : ''}</p>` : ''}
    ${
      r.rounds
        .map(
          (m, i) => `<div class="scan-round">
    <div class="row gap8 spread wrap"><div><b>${esc(m.stage || '片段 ' + (i + 1))}　${atTime(m.start)} – ${m.end == null && m.end_range_ms ? '约 ' + m.end_range_ms.map(atTime).join(' 至 ') : atTime(m.end)}</b>
    <small>${m.opening ? barsSummary(m.opening.bars) : '无可靠开局'} · ${m.damage.length ? m.damage.length + ' 行伤害' : '未读到结算'}</small></div>
    <div class="row gap8">${canLocate() ? btn('goToStart', '定位', 'play', 'btn plain', i) : ''}${m.opening ? btn('reviewFrame', '校对开局', 'grid', 'btn soft', i) : ''}
      ${state.metrics && m.outcome ? btn('reviewScore', '填入实测', 'compare', 'btn', i) : ''}</div></div>
    ${
      m.flags.length
        ? `<small class="review-note">${m.flags
            .map((k) => scanWarnings[k])
            .filter(Boolean)
            .join(' · ')}</small>`
        : ''
    }</div>`
        )
        .join('') ||
      '<p class="hint">请选取覆盖开战前 8 秒到结算的连续画面。遮挡、裁切或其他界面布局可能无法识别。</p>'
    }
    ${!state.metrics && r.rounds.length ? '<p class="hint">固定战前预测后，可核对本局的胜负、时长和伤害。</p>' : ''}`
        : ''
    }`);
}
function canLocate() {
  return videoSource() && (scan.source !== 'file' || evidence.name === scan.report?.file);
}
// A single movie can contain many rounds. A still inside a scanned round
// belongs to that round, including its brief scoreboard after combat.
function measurementSource(t, still = false) {
  if (still && canLocate()) {
    const r = scan.report?.rounds.find(
      (m) => m.start <= t && t <= Math.max(m.end ?? m.start, m.score_time ?? m.start) + 2000
    );
    if (r) return [mediaSequence, 'round', r.start].join('/');
    if (
      evidence.start != null &&
      t >= evidence.start &&
      t - evidence.start < data.max_ticks * data.tick_ms + 2000
    )
      return [mediaSequence, 'round', evidence.start].join('/');
  }
  return [mediaSequence, still ? 'frame' : 'round', t].join('/');
}
actions.goToStart = async (value) => {
  const m = scan.report.rounds[+value];
  await seekRecording(evidence.node, m.opening?.time ?? m.start);
  evidence.start = m.flags.includes('hidden_start') ? null : m.start;
  drawMarks();
  drawAssessment();
  $('#media-host').scrollIntoView({ block: 'nearest' });
};
// A manually paused video frame needs a real cutoff too. A separately
// supplied screenshot is explicitly selected by the user as a single still.
function stillOpening(f) {
  if (!videoSource()) return true;
  if (!f?.openingAllowed) return false;
  return stillCutoff(f.time) != null;
}
function stillCutoff(time) {
  const rounds = canLocate() ? (scan.report?.rounds ?? []) : [];
  if (rounds.length) {
    const r = rounds.find(({ opening }) => opening && time <= opening.time && opening.time - time <= 1000);
    return r?.opening?.time ?? null;
  }
  const start = evidence.start;
  return start != null && time <= start && start - time <= 1000 ? start : null;
}
actions.inspectImage = async () => {
  const t = videoSource() ? offset() : 0;
  const node = evidence.node;
  if (videoSource() && node.readyState < 2) await mediaReady(node, 'loadeddata');
  if (node !== evidence.node) return;
  const cutoff = videoSource() ? stillCutoff(t) : t;
  if (videoSource() && cutoff != null) await seekRecording(node, t);
  if (node !== evidence.node) return;
  const openingAllowed = !videoSource() || (cutoff != null && Vision.atOrBefore(node, t));
  const image = decoder(node)();
  scan.frame = Vision.analyze(image, t, { labels: true, scanOnly: !openingAllowed });
  scan.frame.openingAllowed = openingAllowed;
  drawMeasurements();
};
actions.scanOptions = () => {
  const t = offset(),
    duration = evidence.node.duration;
  if (!Number.isFinite(duration)) throw Error('请等视频加载完毕');
  const a = Math.max(0, Math.floor(t / 1000) - 8);
  dialog(
    '扫描录像',
    `<p>选用包含战斗前后几秒的连续片段。适配横屏、顶部倒计时、绿色与橙色血条的画面。</p>
    <div class="layout-inputs">
    <label class="stack">起点（秒）<input id="scan-start" type="number" min="0" max="${Math.floor(duration)}" value="${a}"></label>
    <label class="stack">扫描时长（秒）<input id="scan-seconds" type="number" min="1" max="3600" value="${limit(Math.ceil(duration - a), 1, 180)}"></label>
    </div><label class="stack">采样频率<select id="scan-fps">${options({ 1: '快速 · 每秒 1 帧', 2: '标准 · 每秒 2 帧', 3: '精细 · 每秒 3 帧', 4: '精细 · 每秒 4 帧' }, 2)}</select></label>
    <p class="hint">总时长 ${atTime(duration * 1000)}。本机逐帧分析，文件不会上传。读数只作建议，校对后才能用于复测。</p>`,
    btn('close', '取消') + btn('startScan', '开始扫描', 'target', 'btn primary')
  );
};
actions.cancelScan = () => {
  cancelScan();
  drawMeasurements();
  renderRoundView();
  notify('已停止扫描');
};
actions.startScan = () => {
  const start = numberField('scan-start', 0, evidence.node.duration, '扫描起点');
  const end = Math.min(start + numberField('scan-seconds', 1, 3600, '扫描时长'), evidence.node.duration);
  const fps = +$('#scan-fps').value;
  return scanVideo(start, end, fps);
};
async function scanVideo(start, end, fps) {
  if (end - start < 4) throw Error('片段过短，请向前调整起点');
  const job = { done: 0, total: Math.ceil((end - start) * fps), controller: new AbortController() };
  const signal = job.controller.signal;
  const file = evidence.name;
  const node = document.createElement('video');
  node.preload = 'auto';
  node.playsInline = true;
  node.muted = true;
  cancelScan();
  scan.job = job;
  if (modal.open) modal.close();
  drawMeasurements();
  renderRoundView();
  try {
    const ready = mediaReady(node, 'loadeddata', signal);
    node.src = evidence.url;
    await ready;
    // A fresh, paused decoder may start after zero. Never assign its first
    // image to an earlier instant, even during coarse clock detection.
    const firstMs = Math.max(Math.round(start * 1000), Math.ceil(node.currentTime * 1000));
    if (firstMs >= end * 1000) throw Error('扫描时段内没有可读取的画面');
    const read = decoder(node),
      frames = [];
    for (let i = 0; i < job.total; i++) {
      const t = Math.max(firstMs, Math.round((start + i / fps) * 1000));
      if (frames.at(-1)?.time === t) continue;
      await seekRecording(node, t, signal);
      if (scan.job !== job) return;
      frames.push(Vision.analyze(read(), t, { labels: true, scanOnly: true }));
      job.done = i + 1;
      drawScanProgress(job);
      if ($('#scan-progress')) {
        $('#scan-progress').value = job.done;
        $('#scan-label').textContent = job.done + ' / ' + job.total;
      }
    }
    const rounds = Vision.rounds(frames);
    const sampleAt = async (t) => {
      await seekRecording(node, t, signal);
      return Vision.analyze(read(), t, { labels: true, scanOnly: true });
    };
    const readOpening = async (t) => {
      if (t < firstMs) return null;
      await seekRecording(node, t, signal);
      signal.throwIfAborted();
      return Vision.atOrBefore(node, t) ? Vision.analyze(read(), t, { labels: true, openingOnly: true }) : null;
    };
    if ($('#scan-label')) $('#scan-label').textContent = '核对短暂结算';
    const extra = await Vision.refineScores(frames, rounds, sampleAt);
    const refined = [];
    for (const [i, round] of rounds.entries()) {
      if (scan.job !== job) return;
      if ($('#round-progress-label')) $('#round-progress-label').textContent = '定位开战首帧 · ' + (i + 1) + ' / ' + rounds.length;
      const bounds = await RoundGrid.refineBounds(frames, round, sampleAt);
      if (bounds) {
        const readMotion = async (t, hints = []) => {
          await seekRecording(node, t, signal);
          signal.throwIfAborted();
          if (Math.abs(node.currentTime * 1000 - t) > 1) return null;
          const pixels = read();
          const frame = Vision.analyze(pixels, t);
          if (hints.length) frame.fills = hints.map((hint) => Vision.trackedFill(pixels, hint));
          return frame;
        };
        bounds.motion = await RoundGrid.alignedMotion(
          frames, bounds, rounds[i + 1]?.start, fps, readMotion, (done, count) => {
            const label = $('#round-progress-label');
            if (label && scan.job === job)
              label.textContent = '正在对齐 ' + (round.stage || '第 ' + (i + 1) + ' 回合') + ' 的棋盘 · ' + done + ' / ' + count;
          }
        );
        if (bounds.motion?.first) {
          const t = bounds.round.start;
          const frame = await readOpening(t);
          const first = frame && RoundGrid.firstFrame(t, [frame]);
          if (first) bounds.motion.first = await RoundGrid.poolOpening(first, readOpening, Vision);
          else bounds.motion = null;
        }
        if (bounds.motion) bounds.motion = await RoundGrid.refineMotion(bounds.motion, tiles, Vision, readMotion, {
          signal,
          progress(done, count) {
            const label = $('#round-progress-label');
            if (label && scan.job === job)
              label.textContent = '正在复核遮挡处的血条 · ' + done + ' / ' + count;
          },
        });
      }
      // The legacy manual editor must not use a later, clearer sample either.
      round.opening = bounds?.motion?.first ?? null;
      refined.push(bounds);
    }
    if (scan.job !== job) return;
    resetRoundView();
    Object.assign(scan, {
      source: 'video',
      deployed: null,
      frame: null,
      report: {
        schema: 'jcc-vision/1',
        file,
        width: frames[0].width,
        height: frames[0].height,
        start_ms: firstMs,
        fps,
        samples: frames.length,
        extra_samples: extra + refined.reduce((sum, r) => sum + (r?.motion?.review?.requested || 0), 0),
        rounds,
        frames: savedTraceFrames(frames, rounds, frames[0].width, frames[0].height),
      },
    });
    prepareRoundView(refined);
  } catch (err) {
    if (err.name !== 'AbortError') throw err;
  } finally {
    node.removeAttribute('src');
    node.load();
    if (scan.job === job) {
      scan.job = null;
      drawMeasurements();
      renderRoundView();
    }
  }
}
actions.exportScan = () => download('录像测量-' + scan.report.file, vettedReport(scan.report));

// Import only the measurement schema. Never trust a file's flags, markup,
// references to local paths or any stored prediction.
function vettedReport(input) {
  const require = (ok) => {
    if (!ok) throw Error('录像测量文件格式有误，请重新扫描或导出');
  };
  const within = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
  const timestamp = (v) => Number.isSafeInteger(v) && within(v, 0, 1e10);
  require(
    input.schema === 'jcc-vision/1' &&
      typeof input.file === 'string' &&
      input.file.length <= 300 &&
      within(input.fps, 0.1, 30) &&
      timestamp(input.samples) &&
      timestamp(input.start_ms)
  );
  require(within(input.width, 80, 8192) && within(input.height, 60, 8192));
  require(Array.isArray(input.rounds) && input.rounds.length <= 300);
  const rounds = input.rounds.map((r) => {
    require(r && timestamp(r.start) && (r.end === null || (timestamp(r.end) && r.end > r.start)));
    require(r.stage == null || (typeof r.stage === 'string' && /^[2-8]-[12356]$/.test(r.stage)));
    const range = r.end_range_ms;
    require(
      range == null ||
        (Array.isArray(range) &&
          range.length === 2 &&
          range.every(timestamp) &&
          range[0] >= r.start &&
          range[1] > range[0])
    );
    require(
      r.outcome === null ||
        (typeof r.outcome === 'string' &&
          Object.hasOwn(outcomes, r.outcome) &&
          (r.end != null || range != null))
    );
    require(r.score_time == null || timestamp(r.score_time));
    require(
      Array.isArray(r.damage) &&
        r.damage.length <= 40 &&
        r.damage.every((n) => n === null || (Number.isSafeInteger(n) && within(n, 0, 4294967295)))
    );
    require(
      Array.isArray(r.flags) && r.flags.every((k) => typeof k === 'string' && Object.hasOwn(scanWarnings, k))
    );
    let opening = null;
    if (r.opening && r.opening.time <= r.start) {
      require(timestamp(r.opening.time) && Array.isArray(r.opening.bars) && r.opening.bars.length <= 56);
      const bars = r.opening.bars.map((b) => {
        require(b && sides.includes(b.side) && [1, 2, 3].includes(b.star) && [0, 1, 2, 3].includes(b.slots));
        require(b.at === null || (typeof b.at === 'string' && /^[A-D][1-7]$/.test(b.at)));
        require(
          within(b.x, 0, input.width) &&
            within(b.y, 0, input.height) &&
            within(b.width, 1, input.width) &&
            within(b.fill, 0, 1)
        );
        return {
          side: b.side,
          x: b.x,
          y: b.y,
          width: b.width,
          fill: b.fill,
          at: b.at,
          star: b.star,
          slots: b.slots,
          hp_estimate: within(b.hp_estimate, 0, 6800) ? b.hp_estimate : null,
          mana_fill: within(b.mana_fill, 0, 1) ? b.mana_fill : null,
          uncertain: !!b.uncertain,
        };
      });
      opening = { time: r.opening.time, bars, stage: RoundGrid.activeStage(r.opening.stage) ? r.opening.stage : null };
    }
    return {
      start: r.start,
      end: r.end,
      end_range_ms: range ?? null,
      duration_ms: r.end == null || r.flags.includes('hidden_start') ? null : r.end - r.start,
      stage: r.stage ?? null,
      score_time: r.score_time ?? null,
      outcome: r.outcome,
      opening,
      damage: r.damage,
      flags: r.flags,
    };
  });
  const { file, fps, width, height, samples, start_ms } = input;
  return {
    schema: 'jcc-vision/1',
    file,
    fps,
    width,
    height,
    samples,
    start_ms,
    rounds,
    frames: savedTraceFrames(input.frames, rounds, width, height),
    extra_samples: timestamp(input.extra_samples) ? input.extra_samples : 0,
  };
}
async function importMeasurements(input) {
  const report = vettedReport(input);
  if (evidence.name && evidence.name !== report.file) release();
  else resetScan(evidence.name === report.file);
  Object.assign(scan, { report, source: 'file' });
  if (modal.open) modal.close();
  await go('actual');
}
function reviewSource(key) {
  if (key === 'still') {
    const f = scan.frame;
    return {
      stage: f.stage,
      start: f.time,
      end: null,
      opening: { time: f.time, bars: f.bars },
      damage: f.damage,
      score_time: f.time,
      score_keys: f.score_keys,
      flags: [],
      width: f.width,
      height: f.height,
    };
  }
  const r = scan.report.rounds[+key];
  return { ...r, index: +key, width: scan.report.width, height: scan.report.height };
}
function showCapturePreview(source, t, points = [], action = 'focusDetection') {
  const host = $('#review-media');
  if (host && source.example) {
    drawExampleOpening(host, source.opening, points);
    return;
  }
  if (!host || !evidence.node || (!canLocate() && !source.still)) return;
  const el = document.createElement(videoSource() ? 'video' : 'img');
  el.muted = true;
  el.playsInline = true;
  el.setAttribute('aria-label', '校对所选的原始画面');
  if (videoSource()) {
    el.addEventListener(
      'loadedmetadata',
      () => {
        if (!host.isConnected) return;
        el.currentTime = limit(t / 1000, 0, Math.max(0, el.duration - 0.04));
      },
      { once: true }
    );
  }
  el.src = evidence.url;
  host.append(el);
  for (let i = 0; i < points.length; i++) {
    const b = points[i];
    if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
    if (!action) {
      const box = document.createElement('span');
      box.className = 'trace-outline';
      box.style.left = (b.x * 100) / source.width + '%';
      box.style.top = (b.y * 100) / source.height + '%';
      box.style.width = (b.width * 100) / source.width + '%';
      host.append(box);
      continue;
    }
    const marker = document.createElement('button');
    marker.className = 'detect-id ' + b.side;
    marker.dataset.act = action;
    marker.dataset.value = String(i);
    marker.style.left = ((b.x + b.width / 2) * 100) / source.width + '%';
    marker.style.top = (b.y * 100) / source.height + '%';
    marker.textContent = String(i + 1);
    marker.title = (action === 'selectHpBar' ? '读取血条 ' : '定位到棋子 ') + (i + 1);
    host.append(marker);
  }
}
const reviewOptions = (v, catalog) =>
  catalog.map((h) => opt(h.id, h.name + (h.name === '阿卡丽' ? ' · ' + h.id : ''), v)).join('');
function renderDetections() {
  $('#read-bars').innerHTML = scan.points
    .map((p, i) => {
      const field = (key) => `data-change="readBar" data-i="${i}" data-key="${key}"`;
      const header = p.slots ? '约 ' + p.slots + ' 件' : '装备';
      return `<div class="detection" id="detection-${i}">
      <div class="detect-fields">
      <b class="side ${p.side}">${i + 1}</b>
      <select ${field('side')} aria-label="阵营 ${i + 1}">${options(team, p.side)}</select>
      <select ${field('at')} aria-label="格子 ${i + 1}">${
        opt('', '待定', p.at) +
        tiles
          .filter((t) => t.side === 'board')
          .map((t) => opt(t.at, t.at, p.at))
          .join('')
      }</select>
      <select ${field('hero')} aria-label="棋子 ${i + 1}">${opt('', '选择棋子', p.hero) + reviewOptions(p.hero, data.catalog.heroes)}</select>
      <select ${field('star')} aria-label="星级 ${i + 1}">${[1, 2, 3].map((n) => opt(n, n + '星', p.star)).join('')}</select>
      ${tool('ignoreBar', '移除此检测', 'close', i)}</div>
      ${p.uncertain ? '<small class="review-note">格子为估计值，请对照棋子脚下的位置。</small>' : ''}
      <div data-hints>${hintLine(p, i)}</div>
      <details ${p.items.some(Boolean) || p.slots ? 'open' : ''}><summary>${esc(header)} · 选择实际装备</summary>
      <div class="detect-items">${[0, 1, 2].map((k) => `<select ${field('item' + k)} aria-label="棋子 ${i + 1} 装备 ${k + 1}">${opt('', '无', p.items[k]) + reviewOptions(p.items[k], data.catalog.items)}</select>`).join('')}</div></details>
      ${scan.selected.direct && p.slots ? `<label class="row gap8 feature-opt"><input type="checkbox" ${field('gearChecked')} ${p.gearChecked ? 'checked' : ''}>已核对装备，忽略多识别的槽位</label>` : ''}
      <small class="review-note" data-suggestion ${p.suggestion ? '' : 'hidden'}>${esc(p.suggestion || '')}</small>
    </div>`;
    })
    .join('');
}
function repaintMarkers() {
  $$('.detect-id').forEach((e) => e.remove());
  const host = $('#review-media');
  if (!host) return;
  host.replaceChildren();
  showCapturePreview(scan.selected, scan.selected.opening.time, scan.points);
}
actions.focusDetection = (v) => {
  const row = $('#detection-' + v);
  const field = (scan.selected.direct && RoundGrid.reviewField(scan.points[+v], scan.points)) || 'hero';
  if (field.startsWith('item')) $('details', row).open = true;
  row.scrollIntoView({ block: 'nearest' });
  $('select[data-key=' + field + ']', row).focus({ preventScroll: true });
};
actions.ignoreBar = (v) => {
  scan.points.splice(+v, 1);
  renderDetections();
  repaintMarkers();
};
changes.readBar = (el) => {
  const p = scan.points[+el.dataset.i],
    k = el.dataset.key;
  if (k === 'gearChecked') p.gearChecked = el.checked;
  else if (k.startsWith('item')) {
    const slot = +k.slice(-1);
    p.items[slot] = el.value ? +el.value : null;
    (p.confirmedItems ??= [])[slot] = true;
  }
  else if (k === 'side' || k === 'at') p[k] = el.value;
  else p[k] = el.value ? +el.value : null;
  if (k === 'hero') Object.assign(p, { confirmed: true, autoHero: false, suggestion: '' });
  refreshCandidates(+el.dataset.i, k !== 'hero');
  if (k === 'side') {
    $('.side', el.closest('.detection')).className = 'side ' + p.side;
    const marker = $('.detect-id[data-value="' + el.dataset.i + '"]');
    if (marker) marker.className = 'detect-id ' + p.side;
  }
};
actions.bindCells = () => {
  let count = 0;
  for (const p of scan.points) {
    const unit = state.request[p.side].find((u) => u.at === p.at);
    if (unit && !p.hero) {
      p.hero = unit.hero;
      p.items = unit.items.slice();
      p.suggestion = '来自编辑器的同格棋子，请核对';
      count++;
    }
  }
  if (!count) throw Error('编辑器里没有对应的同格棋子，或该格已填写');
  renderDetections();
};
actions.reviewFrame = async (key) => {
  if (state.metrics) throw Error('已固定预测。请先点「重新选取」解锁，避免用结果修改预测');
  if (key === 'still' && !stillOpening(scan.frame)) throw Error('请选择已定位的战前画面');
  const source = reviewSource(key);
  source.still = key === 'still';
  if (!source.opening || source.opening.time > source.start) throw Error('没有可靠的战前画面');
  if (!source.still) source.stage = source.opening.stage || '';
  showOpeningReview(
    source,
    source.opening.bars.map((b) => detectedPoint(b, source))
  );
};
function showOpeningReview(source, points, direct = false) {
  scan.selected = source;
  scan.points = points;
  const stage = source.stage || '';
  dialog(
    direct ? '核对开战首帧' : '校对战前阵容',
    `<div class="read-grid">
    <aside><div id="review-media"></div>
      <div class="row spread gap8 wrap"><label class="stack">回合<input id="review-stage" placeholder="例如 2-1" value="${esc(stage)}"></label>
      ${direct ? btn('addOpeningUnit', '补漏掉的棋子', 'plus', 'btn soft') : btn('bindCells', '沿用同格棋子', 'board', 'btn soft')}</div>
      ${
        direct && source.opening.gaps?.length
          ? `<p class="hint">战前有血条在首帧消失。请对照原片，确认仍在场再补入。</p>
        <div class="row gap8 wrap">${source.opening.gaps
          .map((b, i) =>
            btn('addOpeningUnit', '补入' + team[b.side] + ' ' + b.at, 'plus', 'btn soft', 'prior-' + i)
          )
          .join('')}</div>`
          : ''
      }
      <p class="hint">点画面编号找到对应的棋子。A 是前排，D 是后排。对方从左到右是 7 到 1，我方是 1 到 7。</p>
      <p class="hint">${source.example ? '示例保留录像首帧测到的站位。改动阵容后可重新预测，实战结算保持不变。' : '点候选即可填入，匹配分用于排序。只选开战时已穿戴的装备。'}</p>
      <p class="hint">${direct ? '确认后会辅助同一录像较晚回合的识别。战中穿装和结算不会进入预测。' : '载入会重置强化与特殊选项。可在编辑页补齐漏检和战前条件，也可撤销。'}</p>
    </aside>
    <div id="read-bars"></div></div>`,
    btn('close', '取消') +
      (source.canSave ? btn('saveOpeningProgress', '暂存已校对项', 'check', 'btn soft') : '') +
      (direct
        ? btn('predictOpening', '用首帧预测', 'play', 'btn primary')
        : btn('deployDetections', '载入编辑器', 'board', 'btn primary')),
    'detect-dialog'
  );
  renderDetections();
  showCapturePreview(source, source.opening.time, scan.points);
}
actions.deployDetections = () =>
  task(async () => {
    const round = $('#review-stage').value.trim();
    if (!/^[2-8]-[12356]$/.test(round)) throw Error('请填写玩家对战回合，例如 2-1');
    const next = {
      profile: state.request.profile,
      seed: state.request.seed,
      round,
      star: 1,
      board: [],
      opponent: [],
    };
    if (!scan.points.length) throw Error('没有可载入的棋子');
    for (const [i, p] of scan.points.entries()) {
      if (!p.hero || !p.at) {
        actions.focusDetection(String(i));
        throw Error('请补全第 ' + (i + 1) + ' 枚棋子或移除误识别');
      }
      next[p.side].push({ hero: p.hero, at: p.at, star: p.star, items: p.items.filter(Boolean) });
    }
    const preview = await api('preview', next);
    const valid = normalized({ ...clone(data.presets[0].request), ...next }, preview);
    await commit(valid, { name: '录像 · ' + round, cell: preferredCell(valid), reset: true });
    scan.deployed = scan.selected.still ? null : { request: state.request, report: scan.report, index: scan.selected.index };
    evidence.start = scan.selected.flags.includes('hidden_start') ? null : scan.selected.start;
    notify('已载入。开始推演后可在回放页点「对比预测与实战」');
  });

// Damage rows are sorted by output. Never guess an actor from the
// simulation's damage ranking. The observed side can be changed explicitly.
actions.reviewScore = (key) => {
  if (!state.metrics) throw Error('请先固定当前阵容并推演');
  const r = reviewSource(key),
    wasShot = key === 'still';
  r.still = wasShot;
  r.source = measurementSource(r.start, wasShot);
  r.replace = evidence.source != null && evidence.source !== r.source;
  const observedOutcome = r.outcome || (r.replace ? '' : evidence.outcome);
  scan.selected = r;
  const members = allUnits(state.metrics.batch.opening);
  const mismatch = r.stage && r.stage !== state.metrics.request.round;
  const assigned = matchScores(r, members);
  const damage = r.damage
    .map(
      (value, i) => `<div class="score-entry">
    <b>${i + 1}</b>
    <select id="assign-${i}" aria-label="伤害第 ${i + 1} 名">${opt('', '忽略这一行', assigned[i] ?? '') + members.map((m) => opt(m.actor, actorLabel(m), assigned[i] ?? '')).join('')}</select>
    <input id="read-value-${i}" aria-label="第 ${i + 1} 名伤害" type="number" min="0" placeholder="未读清" value="${value ?? ''}">
  </div>`
    )
    .join('');
  dialog(
    '确认实测记录',
    `<div class="read-grid"><aside><div id="review-media"></div>
    <b>已固定 · ${esc(state.metrics.label)} · ${state.metrics.request.round}</b>
    <p class="hint">请核对录像中的对手、阵容和结算面板。时长从倒计时重置至只剩一方血条，可能受遮挡、复活或不可选取影响。</p>
    ${memoryCheck(r.score_keys?.length)}
    ${assigned.some((id) => id != null) ? '<p class="review-note">已按本机头像特征预填，确认前请核对。</p>' : ''}
    ${r.replace ? '<p class="review-note">当前已有其他回合的记录。确认后将替换本次实测输入，已保存的记录不受影响。</p>' : ''}
    ${mismatch ? `<p class="alert">识别到 ${esc(r.stage)}，与当前预测回合不同。请确认阵容和回合。</p>` : ''}
    ${r.flags.length ? `<p class="review-note">${r.flags.map((k) => scanWarnings[k]).join(' · ')}</p>` : ''}
    </aside><div>
    <div class="form-grid"><label>实测胜负<select id="score-truth">${opt('', '待确认', observedOutcome) + options(outcomes, observedOutcome)}</select></label>
    <label>实际时长（秒）<input id="score-length" type="number" min="0.001" step="0.001" value="${r.duration_ms ? r.duration_ms / 1000 : wasShot && !r.replace ? esc(evidence.duration) : ''}"></label></div>
    <h3>伤害归属</h3><p class="hint">对照头像选择棋子。未选择的行不会写入，已填的同名实例伤害将被更新。</p>
    ${damage || '<p>无可读的伤害面板，可稍后手动填入。</p>'}
    </div></div>`,
    btn('close', '取消') + btn('acceptScore', '确认填入', 'check') +
      btn('acceptScore', '确认并对比', 'compare', 'btn primary', 'evaluate'),
    'detect-dialog'
  );
  showCapturePreview(r, r.score_time ?? r.end ?? r.start);
};
actions.acceptScore = (mode) => {
  if (!state.metrics) throw Error('请先固定预测');
  const r = scan.selected;
  const outcome = $('#score-truth').value;
  if (mode === 'evaluate' && !outcome) throw Error('请核对实测胜负，或只填入已有读数');
  const duration = numberField('score-length', 0.001, 4294967, '时长', true, false);
  const rows = r.replace ? [] : clone(evidence.rows);
  const chosen = new Set();
  for (let i = 0; i < r.damage.length; i++) {
    const id = $('#assign-' + i).value;
    if (id === '') continue;
    const actor = +id;
    if (chosen.has(actor)) throw Error('请勿把两行伤害分给同一枚棋子');
    chosen.add(actor);
    const damage = String(numberField('read-value-' + i, 0, 4294967295, '第 ' + (i + 1) + ' 行伤害'));
    const previous = rows.find((row) => row.actor === actor);
    if (previous) previous.damage = damage;
    else rows.push({ actor, damage, cast: '', target: '' });
  }
  Object.assign(evidence, {
    dirty: true,
    source: r.source,
    health: r.replace ? [] : evidence.health,
    outcome,
    duration: duration == null ? '' : String(duration),
    rows,
    report: null,
  });
  learnScores(r);
  if (r.replace) {
    evidence.start = null;
    state.metrics.recording = null;
  }
  if (!r.still && !r.flags.includes('hidden_start')) evidence.start = r.start;
  modal.close();
  renderActual();
  if (mode === 'evaluate') return actions.evaluate();
  $('#truth').focus();
  notify('已填入实测，可修改后再对比');
};
