// The main recording route is independent of the editor and manual case form.
// Each segment owns its opening, its observations and a single immutable prediction.
let duel = null;
const currentDuel = () => duel?.rounds[duel.index];
function pauseDuel() {
  if (!duel) return;
  if (duel.handle != null) cancelAnimationFrame(duel.handle);
  duel.handle = null;
  duel.run?.abort();
  duel.run = null;
  duel.playing = false;
  $('#round-video')?.pause();
  updateRoundPlay();
}
function resetRoundView() {
  pauseDuel();
  duel = null;
}
function labelOpening(first, example = false, memory = [], profile = state.request.profile) {
  if (example) return RoundGrid.exampleOpening(first);
  return RoundGrid.labelFirst(first, Vision, openingColors, heroes, items, openingOptions(profile, memory));
}
function rerankOpening(game, memory) {
  const { first } = game.motion;
  const options = { ...openingOptions(game.profile, memory), stage: first.stage, time: first.time };
  return game.points.map((p) =>
    RoundGrid.suggestOpening(p, p, Vision, openingColors, heroes, items, options)
  );
}
function refreshLaterOpenings(after = -1) {
  if (!duel?.memory) return;
  const memory = [];
  for (const game of duel.rounds) {
    if (!game.motion?.first || game.example) continue;
    const { first } = game.motion;
    // A saved prediction keeps its input even when an earlier label changes.
    if (first.time > after && !game.checked && !game.pending && !game.prediction) {
      game.points = game.draft
        ? rerankOpening(game, memory)
        : labelOpening(first, false, memory, game.profile);
      game.projected = RoundGrid.track(game.motion, game.points, tiles, Vision);
      game.attempted = !!game.draft;
    }
    RoundGrid.rememberOpening(memory, first.time, game.points, game.checked);
  }
  duel.memory = memory;
}
function makeDuelRound(r, motion, example = false, memory = []) {
  const first = motion.first;
  const points = labelOpening(first, example, memory);
  if (!example) RoundGrid.rememberOpening(memory, first.time, points);
  return {
    r,
    motion,
    points,
    example,
    label: first.stage || '',
    projected: RoundGrid.track(motion, points, tiles, Vision),
    profile: example ? 'jcc-19.4' : state.request.profile,
    seed: example ? 0 : state.request.seed,
    elapsed: 0,
    checked: false,
    focus: Math.max(
      0,
      points.findIndex((p) => p.side === 'board')
    ),
  };
}
// This is a deliberate sample route, never selected based on the user's
// filename or detected stage. Keep it independent from personal annotations.
actions.roundExample = async () => {
  if (scan.job || scan.report || evidence.node || state.metrics) {
    notify('当前有录像或对照记录。请在新标签页打开示例，以保留当前进度。');
    return;
  }
  const { first, samples, step, result } = clone(roundExample);
  const motion = { first, samples, step, duration: samples.at(-1).ms };
  const game = makeDuelRound(result, motion, true);
  resetRoundView();
  duel = { report: null, index: 0, rounds: [game], raw: false, speed: 1, playing: false };
  await go('actual');
};
function prepareRoundView(refined) {
  const { rounds } = scan.report;
  const memory = [];
  const games = rounds.map((coarse, index) => {
    const r = refined[index]?.round || coarse;
    const unavailable = r.flags.includes('scouting')
      ? '开战时正在看其他棋盘'
      : r.flags.includes('hidden_start')
        ? '开战时钟被挡住了'
        : '';
    const motion = !unavailable && refined[index]?.motion;
    if (!motion?.first) return { r, reason: unavailable || '首帧没有同时看清双方棋子' };
    return makeDuelRound(r, motion, false, memory);
  });
  const index = Math.max(
    0,
    games.findIndex((g) => g.motion)
  );
  duel = { report: scan.report, index, rounds: games, memory, raw: false, speed: 1, playing: false };
  if (games.length && $('#manual-case')) $('#manual-case').open = false;
}
function roundEnd(game) {
  return Math.max(game.motion.duration, game.prediction?.duration_ms ?? 0);
}
async function predictRound(game, points, label, checked) {
  const request = RoundGrid.requestOf(points, { profile: game.profile, seed: game.seed, round: label });
  const pending = {};
  game.pending = pending;
  try {
    const prediction = await api('replay', request);
    if (!duel?.rounds.includes(game) || game.pending !== pending) return;
    const actorIds = RoundGrid.actorIds(points, prediction.opening);
    if (actorIds.some((id) => id == null)) throw Error('模拟开局与首帧的格子不一致，请核对');
    const projected = RoundGrid.track(game.motion, points, tiles, Vision);
    Object.assign(game, {
      request,
      prediction,
      label,
      checked,
      draft: false,
      points,
      actorIds,
      projected,
      elapsed: 0,
      damageActors: null,
      focus: Math.max(
        0,
        points.findIndex((p) => p.side === 'board')
      ),
      error: null,
    });
    game.divergence = RoundGrid.firstSeparation(projected, actorIds, prediction, game.motion.step);
  } finally {
    if (game.pending === pending) game.pending = null;
  }
}
function autoPredict(game) {
  if (game.attempted || game.motion.first.gaps?.length || !RoundGrid.activeStage(game.label) || RoundGrid.missing(game.points)) return;
  game.attempted = true;
  predictRound(game, game.points, game.label, false)
    .catch((e) => {
      game.error = readable(e);
    })
    .finally(() => {
      if (state.page === 'actual' && currentDuel() === game && !scan.job) renderRoundView();
    });
}
function drawScanProgress(job) {
  const progress = $('#round-progress');
  if (!progress || job !== scan.job) return;
  progress.value = job.done;
  $('#round-progress-label').textContent =
    job.done === job.total
      ? '正在核对结算画面…'
      : '正在识别回合和血条 · ' + Math.floor((100 * job.done) / job.total) + '%';
}
function roundIntro() {
  if (scan.job)
    return `<section class="panel round-wait">
    ${icon('film', 28)}<h2 id="round-progress-label">正在读取录像</h2>
    <progress id="round-progress" max="${scan.job.total}" value="${scan.job.done}"></progress>
    <small>${esc(evidence.name)} · 本机分析</small>${btn('cancelScan', '停止扫描', 'close', 'btn plain')}</section>`;
  if (state.metrics || (evidence.node && !videoSource()) || scan.source === 'file') return '';
  if (videoSource())
    return `<section class="panel round-wait">
    ${icon('film', 28)}<h2>${scan.report ? '没有找到完整对战回合' : '已打开 ' + esc(evidence.name)}</h2>
    <small>需要看清横屏画面顶部的倒计时，以及开战时双方的血条。</small>
    <div class="row wrap gap8">${btn('scanOptions', '选择扫描范围', 'film', 'btn soft')}
    ${btn('manualMedia', '查看原片', 'play')}${btn('releaseMedia', '移除', 'close', 'btn plain')}</div></section>`;
  return `<section class="panel round-empty">
    <div class="round-trial"><a class="btn primary" style="display:inline-flex;align-items:center;text-decoration:none" href="/grid" target="_blank" rel="noopener">${icon('film', 18)}录像转网格动图 · 下载 GIF</a></div>
    <button class="round-choose" ${act('media')}>
      <span>${icon('upload', 26)}</span><b>把对局录像拖到这里</b>
      <small>或点击选择文件，自动查找开战和结算</small>
    </button>
    <div class="round-explain"><div>${icon('film', 20)}<b>还原实战</b><small>从录像读取站位与血条</small></div>
    <div>${icon('board', 20)}<b>首帧预测</b><small>仅用开战时的双方阵容</small></div>
    <div>${icon('compare', 20)}<b>同步回看</b><small>对照走位、血量和胜负</small></div></div>
    <div class="round-trial">${btn('roundExample', '先看 2-1 双棋盘示例', 'play', 'btn soft')}</div></section>`;
}
function roundPicker() {
  if (currentDuel().example)
    return `<div class="round-picker">
    <b class="round-tag">示例 · 2-1</b><small>从录像提取的实战数据 · 不含原片</small>
    ${tool('releaseMedia', '关闭示例', 'close')}</div>`;
  return `<div class="round-picker">
    <div class="row gap8 round-file">${icon('film', 18)}<b title="${esc(evidence.name)}">${esc(evidence.name)}</b></div>
    <div class="round-tabs" aria-label="录像回合">${duel.rounds
      .map(
        (g, i) =>
          `<button class="round-tab ${duel.index === i ? 'current' : ''}" ${act('chooseRound', i)} aria-pressed="${duel.index === i}">
        ${esc(g.r.stage || '回合 ' + (i + 1))} <small>${g.reason ? '开局不全' : atTime(g.r.start)}</small></button>`
      )
      .join('')}</div>
    ${tool('releaseMedia', '移除录像', 'close')}</div>`;
}
function renderRoundView() {
  const host = $('#round-studio');
  if (!host) return;
  pauseDuel();
  const game = currentDuel();
  if (scan.job || !game || duel.report !== scan.report) {
    host.innerHTML = roundIntro();
    if (scan.job) drawScanProgress(scan.job);
    return;
  }
  const header = roundPicker();
  if (game.reason) {
    host.innerHTML =
      header +
      `<section class="panel round-wait">
      ${icon('target', 28)}<h2>${esc(game.reason)}</h2>
      <small>无法从这一帧建立预测。可以换一个回合，或回到录像核对。</small>
      ${btn('manualMedia', '查看开战画面', 'play', 'btn soft', duel.index)}</section>`;
    return;
  }
  autoPredict(game);
  const { r, points, prediction: sim, checked, pending, error, motion } = game;
  const missing = RoundGrid.missing(points);
  const firstMissing = points.findIndex((p) => RoundGrid.reviewField(p, points));
  const field = firstMissing === -1 ? '' : RoundGrid.reviewField(points[firstMissing], points);
  const what = { hero: '名字', at: '位置', star: '星级' }[field] || '装备';
  const issue =
    error ||
    (!checked && motion.first.gaps?.length && '战前多帧显示还有棋子，请核对疑似漏检') ||
    (!RoundGrid.activeStage(game.label)
      ? '请确认开战回合'
      : missing === 1
        ? '请核对 ' + (firstMissing + 1) + ' 号棋子的' + what
        : missing
          ? '还有 ' + missing + ' 枚棋子需要核对'
          : '');
  const match = sim && r.outcome ? (sim.outcome === r.outcome ? '胜负一致' : '胜负不同') : '';
  const timeDiff = sim && r.duration_ms != null ? sim.duration_ms - r.duration_ms : null;
  const timeText =
    timeDiff == null
      ? ''
      : timeDiff === 0
        ? '时长相同'
        : '模拟' + (timeDiff < 0 ? '短 ' : '长 ') + (Math.abs(timeDiff) / 1000).toFixed(2) + ' 秒';
  const note = checked ? '首帧已校对' : game.draft ? '已暂存校对' : '首帧建议 · 请核对';
  const uncertain = points.flatMap((p, i) => (p.uncertain && !checked ? [i + 1] : []));
  const hint = uncertain.length ? ' · ' + uncertain.join('、') + ' 号格子待核对' : '';
  const result = (
    outcome,
    duration
  ) => `<b class="round-winner ${outcome || ''}">${outcomes[outcome] || '胜负未读清'}</b>
    ${duration != null ? `<span>${secs(duration)}</span>` : ''}`;
  host.innerHTML =
    header +
    `<section class="panel round-comparison">
    <div class="round-summary row spread gap8 wrap">
      <div><b>${esc(issue || (pending ? '正在用首帧预测…' : [match, timeText].filter(Boolean).join(' · ') || '录像结算未读清'))}</b>
        <small>${esc(note + hint)} · ${esc(profiles[game.profile])} · 种子 ${game.seed}</small></div>
      <div class="row gap8 wrap">
        ${game.divergence ? btn('firstSplit', '看首次站位差异', 'target', 'btn plain', '', 'title="连续两次采样显示站位不同，点击定位到其中的第一次"') : ''}
        ${btn('editOpening', issue ? '补全首帧并预测' : game.example ? '查看首帧阵容' : '核对首帧', 'pencil', issue ? 'btn primary' : 'btn soft', '', pending ? 'disabled' : '')}
      </div>
    </div>
    <div class="duel-panes">
      <section class="duel-pane">
        <div class="pane-title"><div class="row gap8"><h3>实战还原</h3>
        ${game.example ? '' : `<div class="seg">${['网格', '原片'].map((text, i) => btn('roundSource', text, '', 'seg-item ' + (+duel.raw === i ? 'active' : ''), i)).join('')}</div>`}</div>
        <div class="row gap8">${result(r.outcome, r.duration_ms)}</div></div>
        <div class="duel-board" id="observed-grid" ${duel.raw ? 'hidden' : ''}>${roundBoard('录像还原棋盘')}</div>
        ${duel.raw ? '<div class="duel-board video"><video id="round-video" aria-label="原片对照" muted playsinline preload="auto"></video></div>' : ''}
        <div class="pane-caption"><b id="seen-actor"></b><span id="seen-note"></span></div>
      </section>
      <section class="duel-pane">
        <div class="pane-title"><h3>${sim ? '首帧预测' : '开战首帧'}</h3>
          <div class="row gap8">${sim ? result(sim.outcome, sim.duration_ms) : '<small>确认阵容后开始模拟</small>'}</div></div>
        <div class="duel-board" id="forecast-grid">${roundBoard('首帧推演棋盘')}</div>
        <div class="pane-caption"><b id="forecast-actor"></b><span id="forecast-note"></span></div>
      </section>
    </div>
    <div class="round-slider">
      ${tool('stepRound', '上一个采样时刻', 'back', -1)}
      <button id="round-play" ${act('toggleRound')}></button>
      ${tool('stepRound', '下一个采样时刻', 'next', 1)}
      <b id="round-elapsed"></b>
      <input id="round-seek" aria-label="同步时间轴" type="range" min="0" max="${roundEnd(game)}" step="1" data-input="roundSeek">
      <span>${secs(roundEnd(game))}</span>
      <select aria-label="同步播放速度" data-change="roundSpeed">${[0.5, 1, 2, 4].map((s) => opt(s, s + '×', duel.speed)).join('')}</select>
    </div>
  </section>
  <section class="panel round-stats">
    ${roundCollection(game)}
    <div class="row spread gap8 wrap"><div class="row gap8 wrap"><h3>棋子对照</h3><small>点击棋子查看同一时刻的位置和血量</small></div>
      ${sim ? btn('exportOpening', '导出首帧输入', 'download', 'text-link', '', 'title="导出本次提交给模拟器的阵容 JSON，可在方案库中载入"') : ''}</div>
    <div class="round-roster"></div>
    <div id="round-readout"></div>
    <div id="observation-history"></div>
    <small class="round-note">录像每秒常规采样 ${Math.round(1000 / motion.step)} 次，血量按血条长度估读。虚线表示位置或身份待核对。短时遮挡可由前后帧定位，未读到的血量留空。首帧预测不使用后续画面或结算。</small>
    ${roundDamage(game)}
  </section>`;
  if (duel.raw) mountRoundMovie(game);
  drawRound();
}

function roundCollection(game) {
  const data = RoundData.collect(game, tiles);
  game.observations = data;
  const c = data.coverage;
  const rate = (n, v) =>
    v == null ? '暂无读数' : v.toFixed(1) + '% <small>' + n + ' / ' + c.window + '</small>';
  const trouble = [];
  if (c.untracked) trouble.push(c.untracked + ' 枚未能跟踪');
  if (c.opening_only) trouble.push(c.opening_only + ' 枚只见首帧');
  if (c.blank_frames) trouble.push(c.blank_frames + ' 帧未见血条');
  if (c.unassigned_bars) trouble.push(c.unassigned_bars + ' 条血条未归属');
  if (c.movement_gaps) trouble.push(c.movement_gaps + ' 次换格期间位置未读清');
  if (c.failed_rereads || c.skipped_rereads)
    trouble.push(c.failed_rereads + c.skipped_rereads + ' 次复读未完成');
  return `<section class="observation-summary" aria-label="录像数据">
    <div class="row wrap spread gap8">
      <div class="row wrap gap8"><h3>录像数据</h3><small>${c.regular_frames} 帧${c.supplemental_frames ? ' · 补采 ' + c.supplemental_frames + ' 帧' : ''}</small></div>
      <div class="row gap8 wrap">
        ${c.hp_missing ? btn('roundNextGap', '定位血量缺口 · ' + c.hp_missing, 'target', 'btn soft') : ''}
        ${btn('exportObservations', '导出实战数据', 'download', 'btn', '', 'title="保存本回合逐帧站位、血量和结算 JSON"')}
        ${duel.rounds.length > 1 ? btn('exportRecording', '导出全部回合', 'download', 'text-link') : ''}
      </div>
    </div>
    <div class="observation-counts">
      <span>血条可读 <b>${rate(c.hp_read, c.hp_read_pct)}</b></span>
      <span>站位清晰 <b>${rate(c.clear_cells, c.clear_cell_pct)}</b></span>
      <span>前后帧推定 <b>${c.inferred} 次</b></span>
      ${c.lane_reads ? `<span>局部复读 <b>${c.lane_reads} 次</b></span>` : ''}
    </div>
    ${trouble.length ? `<small class="observation-warning">${trouble.join(' · ')}</small>` : ''}
    <small>按每枚棋子从开局到最后可见的常规采样统计。覆盖率仅反映读到了多少数据，识别准确率待核验。</small>
  </section>`;
}

// Discrete marks keep every gap visible. Never draw an interpolated HP curve.
function healthHistory(game) {
  const data = game.observations;
  const actor = data.roster[game.focus];
  if (!actor) return '';
  const name = roundName(game.points[game.focus], game.focus);
  const last = actor.last_seen_ms;
  const total = actor.coverage.window;
  const label =
    last == null
      ? '暂无可跟踪的血条'
      : `读到 ${actor.coverage.hp_read} / ${total} 次 · 最后可见 ${secs(last)}`;
  const heading = `<div class="row wrap gap8 spread"><b>${esc(name)} · 录像血量</b><small>${label}</small></div>`;
  if (last == null || !data.duration_ms) return heading;
  const duration = data.duration_ms;
  const x = (ms) => Math.round((ms / duration) * 10000) / 10;
  const bars = data.frames
    .map((f, i) => {
      const u = f.units[game.focus];
      if (f.at_ms > last && u.hp_pct == null) return '';
      const at = x(f.at_ms);
      const left = i ? (at + x(data.frames[i - 1].at_ms)) / 2 : 0;
      const right = i + 1 < data.frames.length ? (at + x(data.frames[i + 1].at_ms)) / 2 : 1000;
      const width = Math.max(0.4, right - left);
      const unresolved = u.hp_pct == null;
      const height = unresolved ? 76 : Math.max(1, 0.76 * u.hp_pct);
      const color = unresolved
        ? 'hole'
        : u.state === 'identity' || u.hp_source === 'lane'
          ? 'reviewed'
          : 'read';
      const value = unresolved ? '血量未知' : u.hp_pct + '%';
      const desc = secs(f.at_ms) + ' · ' + value + (f.kind === 'supplemental' ? ' · 补采' : '');
      return `<g ${act('seekObservation', f.at_ms)} class="reading-mark ${color}">
      <title>${esc(desc)}</title>
      <rect x="${left}" y="0" width="${width}" height="80" fill="transparent"/>
      <rect class="level" x="${left + 0.08 * width}" y="${78 - height}" width="${width * 0.84}" height="${height}" rx="1"/>
    </g>`;
    })
    .join('');
  const hasReview = data.frames.some(
    (f) => f.units[game.focus].state === 'identity' || f.units[game.focus].hp_source === 'lane'
  );
  const legend =
    (actor.coverage.hp_missing ? ' · 橙色为缺口' : '') + (hasReview ? ' · 浅色为推定身份或复读' : '');
  return (
    heading +
    `<div class="observation-plot">
    <div class="observation-axis"><span>100%</span><span>0%</span></div>
    <svg preserveAspectRatio="none" viewBox="0 0 1000 80" role="img" aria-label="${esc(name)}实战血量，按采样时刻排列">
      <defs><pattern id="unknown-hp" patternUnits="userSpaceOnUse" width="8" height="8">
        <rect width="8" height="8" fill="#f8ead5"/><path d="M0 8L8 0" stroke="#c67723" stroke-width="2"/>
      </pattern></defs>
      <path d="M0 40H1000" stroke="#d9e4df" stroke-dasharray="4 4" />
      ${bars}
      <line id="observation-cursor" x1="0" x2="0" y1="0" y2="80" vector-effect="non-scaling-stroke"/>
    </svg>
  </div><div class="row spread gap8"><small>0 s</small><small>点柱条定位${legend}</small><small>${secs(duration)}</small></div>`
  );
}

actions.exportObservations = () => {
  const game = currentDuel();
  if (!game?.motion) return;
  const data = RoundData.collect(game, tiles);
  download('实战观测-' + (data.stage || '未读回合') + '-' + data.start_ms, data);
};
actions.exportRecording = () => {
  if (!duel?.rounds.length) return;
  download('实战观测-全部回合', RoundData.recording(duel.rounds, tiles));
};
actions.roundNextGap = () => {
  const game = currentDuel();
  if (!game?.observations) return;
  const gaps = RoundData.holes(game.observations);
  const gap =
    gaps.find((p) => p.at_ms > game.elapsed || (p.at_ms === game.elapsed && p.instance > game.focus + 1)) ||
    gaps[0];
  if (!gap) return;
  game.focus = gap.instance - 1;
  seekDuel(gap.at_ms);
  $('.duel-panes')?.scrollIntoView({ block: 'nearest' });
};
actions.seekObservation = (ms) => seekDuel(+ms);

function roundBoard(label) {
  const width = Math.max(...tiles.map((t) => t.x)) + 2 * edge;
  const height = Math.ceil(Math.max(...tiles.map((t) => t.y)) + 2 * edge);
  return `<svg class="hexmap" viewBox="0 0 ${width} ${height}" aria-label="${label}">
    <g class="cells">${boardGrid(false)}</g><g class="tokens"></g></svg>`;
}
function roundName(p, i) {
  if (heroes.has(p.hero) && typeof costLabel === 'function') return costLabel(p.hero);
  return heroes.get(p.hero)?.name || (i == null ? '未认出' : i + 1 + ' 号');
}
function drawExampleOpening(host, first, points) {
  host.innerHTML = `<div class="duel-board example-preview">${roundBoard('示例的开战首帧')}</div>`;
  const game = { points, focus: null };
  $('.tokens', host).innerHTML = first.bars
    .map((bar) => {
      const id = points.findIndex((p) => p.x === bar.x && p.y === bar.y);
      const tile = tiles.find((t) => t.side === bar.side && t.at === bar.at);
      if (id < 0 || !tile) return '';
      return roundToken(
        game,
        {
          id,
          name: id + 1 + ' 号',
          cell: tile.cell,
          side: bar.side,
          fill: bar.fill,
          manaFill: bar.mana_fill,
          uncertain: bar.uncertain,
        },
        'focusDetection'
      );
    })
    .join('');
}
function roundToken(game, u, action = 'roundActor') {
  const p = game.points[u.id] || u;
  const [x, y] = point(u.cell);
  const name = u.name || roundName(p, u.id);
  const portrait = typeof boardPortrait === 'function' ? boardPortrait(p.hero) : '';
  const hidden = u.recovery === 'occlusion' && u.fill == null;
  const status = hidden ? '遮挡' : u.fill == null ? '' : pct(u.fill);
  const mana = Number.isFinite(u.manaFill) ? limit(u.manaFill, 0, 1) : null;
  const title = [
    team[u.side],
    name,
    tileText(u.cell),
    status,
    mana == null ? '' : '法力 ' + pct(mana),
    recoveryNote(u),
  ]
    .filter(Boolean)
    .join(' · ');
  const pick = u.id == null ? '' : act(action, u.id) + ' role="button" tabindex="0"';
  const focus = game.focus === u.id ? 'selected' : '';
  return `<g class="piece ${u.side} ${focus} ${portrait ? 'has-photo' : ''} ${u.uncertain ? 'estimated' : ''}" transform="translate(${x} ${y})" ${pick}
     aria-label="${esc(title)}"><title>${esc(title)}</title>
    <path d="${hex}" class="token"/>${portrait}<path d="${hex}" class="bevel" transform="scale(.89)"/>
    ${focus ? `<path class="pick-ring" d="${hex}" transform="scale(1.03)"/>` : ''}
    ${
      u.fill == null
        ? ''
        : `<rect x="-24" y="-23" width="48" height="6" rx="2" fill="#182927"/>
      <rect x="-23" y="-22" width="${46 * limit(u.fill, 0, 1)}" height="4" rx="1.5" fill="#83ee85"/>`
    }
    ${
      mana == null
        ? ''
        : `<rect x="-24" y="-17" width="48" height="5" rx="1" fill="#182927"/>
      <rect x="-23" y="-16" width="${46 * mana}" height="3" rx="1" fill="#49bdff"/>`
    }
    <text class="piece-name" style="font-size:${Math.min(portrait ? 14 : 21, (portrait ? 59 : 69) / name.length)}px" y="${portrait ? 15 : 5}">${esc(name)}</text>
    <text text-anchor="middle" y="${portrait ? 27 : 22}" fill="#fff6e8" font-size="${portrait ? 10 : 14}" font-weight="600">${u.uncertain && !hidden ? '≈ ' : ''}${status || '—'}</text>
  </g>`;
}
const tileText = (cell) => (tiles[cell] ? team[tiles[cell].side] + ' ' + tiles[cell].at : '未定位');
function recoveryNote(u) {
  if (!u.recovery) return '';
  const why =
    u.hpSource === 'lane'
      ? '遮挡，局部复读血条'
      : u.recovery === 'occlusion'
        ? '血量未知'
        : '星级读数不稳，身份推定';
  return why + ' · ' + u.between.map(secs).join(' 和 ') + ' 同格';
}
function locationCount(source, game) {
  if (!source?.units.length) return '未读到位置';
  if (source.supplemental) return '补采 · 可定位 ' + source.units.length + ' 枚';
  const n = source.units.filter((u) => u.recovery).length;
  const moving = source.transitions?.map(({ id }) => roundName(game.points[id], id)).join('、');
  return (
    '可定位 ' +
    source.units.length +
    ' 枚' +
    (n ? ' · 推定 ' + n + ' 枚' : '') +
    (moving ? ' · ' + moving + ' 换格待定位' : '')
  );
}
function roundSnapshot(game) {
  const ms = Math.max(0, Math.min(game.elapsed, game.motion.duration));
  const source = RoundGrid.readAt(game.projected, ms, game.motion.step);
  const sim = game.prediction;
  if (!sim) return { source, simulated: game.projected[0].units, tick: null };
  // Keep the two grids on the same observation. A continuous video and a
  // still-running prediction past the observed end advance on the full clock.
  const paired = !duel.raw && source && game.elapsed < Math.min(game.motion.duration, sim.duration_ms);
  const modelTime = paired ? source.ms : game.elapsed;
  const tick = Math.max(
    0,
    Math.min(Math.floor(modelTime / sim.opening.tick_ms), sim.replay.frames.length - 1)
  );
  const snapshot = sim.replay.frames[tick];
  const simulated = [];
  for (const [i, p] of game.points.entries()) {
    const a = snapshot.actors[game.actorIds[i]];
    if (a?.hp > 0)
      simulated.push({
        id: i,
        cell: a.cell,
        side: p.side,
        fill: a.hp / Math.max(1, a.max_hp),
        manaFill: a.mana_cap > 0 ? a.mana / a.mana_cap : null,
      });
  }
  for (const summon of sim.summons) {
    const a = snapshot.actors[summon.index];
    if (a?.hp > 0 && summon.born != null && summon.born <= tick)
      simulated.push({
        id: null,
        cell: a.cell,
        side: summon.side,
        name: summonNames[summon.kind] || '召唤物',
        fill: a.hp / Math.max(1, a.max_hp),
      });
  }
  return { source, simulated, tick };
}
function drawRoundReadout(game, source, simulated, tick) {
  const { focus, prediction } = game;
  const p = game.points[focus];
  if (!p) return;
  const observed = source?.units.find((u) => u.id === focus);
  const expected = simulated.find((u) => u.id === focus);
  const hp = (u, empty) => {
    if (!u) return empty;
    const cell = tileText(u.cell);
    if (u.hpSource === 'lane') return cell + ' · 局部复读 ' + pct(u.fill);
    if (u.recovery === 'occlusion') return cell + ' · 遮挡，血量未知';
    const detail = u.recovery === 'identity' ? '身份推定 · ' : u.uncertain ? '约 ' : '';
    return detail + cell + ' · ' + (u.fill == null ? '血量未知' : pct(u.fill));
  };
  const sameTick =
    prediction &&
    source &&
    source.ms <= prediction.duration_ms &&
    Math.floor(source.ms / prediction.opening.tick_ms) === tick;
  const difference =
    sameTick && observed?.fill != null && !observed.recovery && expected
      ? 100 * (expected.fill - observed.fill)
      : null;
  const gap =
    difference == null
      ? '—'
      : Math.abs(difference) < 0.05
        ? '相同'
        : (difference > 0 ? '多 ' : '少 ') + Math.abs(difference).toFixed(1) + ' 个百分点';
  const damage = prediction?.scores.find((s) => s.actor === game.actorIds[focus])?.damage;
  const name = roundName(p, focus);
  const last = game.observations?.roster[focus]?.last_seen_ms;
  const moved = source?.transitions?.find((p) => p.id === focus);
  const absent = moved
    ? tileText(moved.from) + ' → ' + tileText(moved.to) + ' · 本帧未定位'
    : last != null && source?.ms > last
      ? '最后可见 ' + secs(last) + '，后续未知'
      : '本帧未识别';
  const evidence = moved
    ? secs(moved.between[0]) +
      ' ' +
      tileText(moved.from) +
      ' → ' +
      secs(moved.between[1]) +
      ' ' +
      tileText(moved.to) +
      ' · 血量未知'
    : absent;
  $('#seen-actor').textContent = name + ' · ' + hp(observed, absent);
  $('#forecast-actor').textContent = name + ' · ' + (prediction ? hp(expected, '已阵亡') : '待预测');
  const metric = (label, value) => `<div><small>${label}</small><b>${esc(value)}</b></div>`;
  $('#round-readout').innerHTML =
    metric('实战位置与血量' + (source ? ' · ' + secs(source.ms) : ''), hp(observed, evidence)) +
    metric(
      '预测位置与血量' + (prediction ? ' · ' + secs(tick * prediction.opening.tick_ms) : ''),
      prediction ? hp(expected, '已阵亡') : '待预测'
    ) +
    metric('预测血量差', gap) +
    metric('模拟全局输出', damage == null ? '—' : fmt(damage));
}
function drawRound() {
  const game = currentDuel();
  if (!game?.motion || !$('#round-seek')) return;
  const { source, simulated, tick } = roundSnapshot(game);
  const id = [source?.ms, tick, game.focus].join('/');
  const svg = $('#observed-grid .tokens');
  if (svg.dataset.snapshot !== id) {
    svg.dataset.snapshot = id;
    const observed = game.observations?.frames?.find((f) => f.at_ms === source?.ms);
    svg.innerHTML = (source?.units || [])
      .map((u) => {
        const mana =
          u.id == null
            ? observed?.bars?.[u.barIndex]?.mana_pct
            : observed?.units?.find((v) => v.instance === u.id + 1)?.mana_pct;
        return roundToken(game, mana == null ? u : { ...u, manaFill: mana / 100 });
      })
      .join('');
    $('#forecast-grid .tokens').innerHTML = simulated.map((u) => roundToken(game, u)).join('');
    drawRoundReadout(game, source, simulated, tick);
  }
  const roster = $('.round-roster');
  if (roster.dataset.focus !== String(game.focus)) {
    roster.dataset.focus = game.focus;
    if (game.observations) $('#observation-history').innerHTML = healthHistory(game);
    roster.innerHTML = game.points
      .map(
        (p, i) => `<button ${act('roundActor', i)}
      class="${p.side}" aria-pressed="${game.focus === i}">
      <span>${i + 1}</span>${typeof artTag === 'function' ? artTag('hero', p.hero) : ''}${p.hero ? esc(roundName(p, i)) : '待确认'} <small>${esc(p.at || '?')} · ${p.star}星</small></button>`
      )
      .join('');
  }
  const { elapsed, motion, prediction, r } = game;
  const cursor = $('#observation-cursor');
  if (cursor) {
    const x = (1000 * (source?.ms ?? Math.min(elapsed, motion.duration))) / motion.duration;
    cursor.setAttribute('x1', x);
    cursor.setAttribute('x2', x);
  }
  const seenMs = duel.raw ? Math.min(elapsed, motion.duration) : source?.ms;
  $('#seen-note').textContent = [
    seenMs == null ? '该时刻无画面' : '原片 ' + atTime(r.start + seenMs),
    elapsed >= motion.duration
      ? r.duration_ms != null
        ? '实战结束'
        : '观测截止'
      : locationCount(source, game),
  ].join(' · ');
  $('#forecast-note').textContent = prediction
    ? elapsed >= prediction.duration_ms
      ? '模拟结束 · 保持终局'
      : '模拟 ' + secs(tick * prediction.opening.tick_ms) + ' · 存活 ' + simulated.length + ' 枚'
    : '仅显示开局，未开始预测';
  $('#round-elapsed').textContent = secs(elapsed);
  $('#round-seek').value = elapsed;
  updateRoundPlay();
}
function updateRoundPlay() {
  const button = $('#round-play');
  if (!button || !duel) return;
  const game = currentDuel();
  // Switching to an unreadable round can leave the previous controls mounted
  // until renderRoundView replaces them. Such a round has no timeline.
  if (!game?.motion) return;
  const end = game.elapsed >= roundEnd(game);
  const label = duel.playing ? '暂停同步播放' : end ? '重新同步播放' : '同步播放';
  if (button.getAttribute('aria-label') === label) return;
  button.innerHTML = icon(duel.playing ? 'pause' : end ? 'replay' : 'play', 18);
  button.setAttribute('aria-label', label);
}
function syncRawVideo(game) {
  const video = $('#round-video');
  if (!video || !video.readyState) return;
  const sourceSec = (game.r.start + Math.min(game.elapsed, game.motion.duration)) / 1000;
  if (Math.abs(video.currentTime - sourceSec) > 0.001) video.currentTime = sourceSec;
}
function mountRoundMovie(game) {
  const video = $('#round-video');
  video.addEventListener(
    'loadedmetadata',
    () => {
      if (video.isConnected && game === currentDuel()) syncRawVideo(game);
    },
    { once: true }
  );
  video.addEventListener(
    'error',
    () => {
      if (video.isConnected) fail(Error('未能读取原片，请切回网格'));
    },
    { once: true }
  );
  video.src = evidence.url;
}
function seekDuel(ms) {
  pauseDuel();
  const game = currentDuel();
  game.elapsed = limit(ms, 0, roundEnd(game));
  syncRawVideo(game);
  drawRound();
}
actions.exportOpening = () => {
  const game = currentDuel();
  if (!game?.request || !game.prediction) throw Error('请先用首帧预测');
  download('首帧阵容-' + game.label + '-种子' + game.request.seed, game.request);
};
function showDuelPanes() {
  if (window.matchMedia('(max-width: 740px)').matches) $('.duel-panes')?.scrollIntoView({ block: 'start' });
}
actions.toggleRound = async () => {
  const game = currentDuel();
  if (!game?.motion) return;
  if (duel.playing) return pauseDuel();
  showDuelPanes();
  const end = roundEnd(game);
  if (game.elapsed >= end) seekDuel(0);
  const movie = $('#round-video');
  const run = new AbortController();
  const active = () => duel?.run === run && currentDuel() === game && duel.playing;
  duel.run = run;
  duel.playing = true;
  updateRoundPlay();
  if (movie && game.elapsed < game.motion.duration) {
    try {
      if (!movie.readyState) await mediaReady(movie, 'loadedmetadata', run.signal);
      if (!active()) return;
      if (!movie.isConnected) return pauseDuel();
      syncRawVideo(game);
      movie.playbackRate = duel.speed;
      await movie.play();
    } catch (e) {
      if (!active()) return;
      pauseDuel();
      throw e;
    }
  }
  // RAF can report the start of a refresh that predates the click. Only
  // subtract RAF timestamps, with a new origin after every pause or seek.
  let stamp = null;
  const draw = (now) => {
    if (!active()) return;
    if (state.page !== 'actual' || !$('#round-seek') || (movie && !movie.isConnected)) return pauseDuel();
    try {
      const previous = stamp ?? now;
      stamp = Math.max(previous, now);
      const delta = (stamp - previous) * duel.speed;
      if (movie && game.elapsed < game.motion.duration && !movie.ended) {
        const time = Math.round(1000 * movie.currentTime) - game.r.start;
        game.elapsed = Math.max(game.elapsed, Math.min(game.motion.duration, time));
        if (game.elapsed >= game.motion.duration) {
          movie.pause();
          syncRawVideo(game);
        }
      } else game.elapsed = Math.min(end, game.elapsed + delta);
      drawRound();
      if (game.elapsed >= end) pauseDuel();
      else duel.handle = requestAnimationFrame(draw);
    } catch (error) {
      pauseDuel();
      fail(error);
    }
  };
  if (active()) duel.handle = requestAnimationFrame(draw);
};
inputs.roundSeek = (el) => seekDuel(+el.value);
actions.stepRound = (v) => {
  const game = currentDuel();
  const times = game.projected.map((f) => f.ms);
  const tick = game.prediction?.opening.tick_ms;
  if (tick)
    for (let t = Math.ceil(game.motion.duration / tick) * tick; t <= roundEnd(game); t += tick) times.push(t);
  seekDuel(
    +v > 0
      ? (times.find((t) => t > game.elapsed) ?? roundEnd(game))
      : (times.findLast((t) => t < game.elapsed) ?? 0)
  );
};
changes.roundSpeed = (el) => {
  duel.speed = +el.value;
  if ($('#round-video')) $('#round-video').playbackRate = duel.speed;
};
actions.firstSplit = () => {
  const g = currentDuel();
  if (!g.divergence) return;
  g.focus = g.divergence.id;
  seekDuel(g.divergence.ms);
  showDuelPanes();
};
actions.roundActor = (value) => {
  currentDuel().focus = +value;
  drawRound();
};
actions.roundSource = (value) => {
  duel.raw = !!+value;
  renderRoundView();
};
actions.chooseRound = (value) => {
  pauseDuel();
  duel.index = +value;
  duel.raw = false;
  renderRoundView();
};
actions.manualMedia = async (value) => {
  pauseDuel();
  $('#manual-case').open = true;
  if (value !== '') return actions.goToStart(value);
  $('#media-host').scrollIntoView({ block: 'nearest' });
};
actions.editOpening = () => {
  pauseDuel();
  const game = currentDuel();
  const { first } = game.motion;
  showOpeningReview(
    {
      stage: game.label,
      opening: first,
      width: first.width,
      height: first.height,
      direct: true,
      canSave: !game.example && !game.prediction,
      example: game.example,
    },
    clone(game.example || game.checked ? game.points : rerankOpening(game, duel.memory)),
    true
  );
  const index = scan.points.findIndex((p) => RoundGrid.reviewField(p, scan.points));
  if (!RoundGrid.activeStage(game.label)) $('#review-stage').focus();
  else if (index !== -1) actions.focusDetection(String(index));
};
// Save confirmed cells locally even if the rest of this opening is unknown.
// Never replace a successful prediction or silently predict a partial review.
actions.saveOpeningProgress = () => {
  const game = currentDuel();
  const first = game?.motion?.first;
  if (!first || scan.selected?.opening !== first || game.example || game.prediction || game.pending)
    throw Error('当前回合无法暂存，请重新选择');
  if (!scan.points.length) throw Error('请至少保留一枚棋子');
  const points = clone(scan.points);
  Object.assign(game, {
    points,
    draft: true,
    attempted: true,
    label: $('#review-stage').value.trim(),
    projected: RoundGrid.track(game.motion, points, tiles, Vision),
    focus: Math.max(
      0,
      points.findIndex((p) => p.side === 'board')
    ),
  });
  refreshLaterOpenings(first.time);
  modal.close();
  renderRoundView();
  notify('校对仅在本段录像中保留，已更新后续待确认回合');
};
actions.addOpeningUnit = (value) => {
  if (scan.points.length >= 56) throw Error('已经达到棋盘容量');
  const b = /^prior-\d+$/.test(value) && scan.selected.opening.gaps?.[+value.slice(6)];
  if (b) {
    if (scan.points.some((p) => p.side === b.side && p.at === b.at)) throw Error('这个格子已有棋子');
    // No automatic labels, HP observation or track are asserted at the cutoff.
    scan.points.push(detectedPoint(b, scan.selected, { ...b, hero: null, confirmed: true,
      items: Array(b.slots).fill(null), confirmedItems: Array(b.slots).fill(true) }));
  } else {
    scan.points.push({ side: 'board', at: '', star: 1, hero: null, slots: 0, items: [], uncertain: true });
  }
  renderDetections();
  actions.focusDetection(String(scan.points.length - 1));
};
actions.predictOpening = () =>
  task(async () => {
    const game = currentDuel();
    if (!game?.motion || scan.selected?.opening !== game.motion.first)
      throw Error('录像已变更，请重新选择回合');
    const points = clone(scan.points);
    const stage = $('#review-stage').value.trim();
    const index = scan.points.findIndex((p) => RoundGrid.reviewField(p, scan.points));
    if (!RoundGrid.activeStage(stage)) $('#review-stage').focus();
    else if (index !== -1) actions.focusDetection(String(index));
    await predictRound(game, points, stage, true);
    if (currentDuel() !== game) return;
    if (!game.example) refreshLaterOpenings(game.motion.first.time);
    modal.close();
    renderRoundView();
  });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pauseDuel();
});

// The score image is read only after prediction. Never infer portrait identity
// by sorting the simulation's damage, especially when units share a name.
function roundDamage(game) {
  const { r, prediction } = game;
  if (!r.damage.length) return '';
  if (!prediction)
    return `<div class="round-damage">录像结算 · ${r.damage.map((v) => (v == null ? '未读清' : fmt(v))).join('、')}</div>`;
  const units = allUnits(prediction.opening);
  if (!game.damageActors)
    game.damageActors = game.example
      ? RoundGrid.actorIds(r.scores, prediction.opening)
      : matchScores(r, units);
  return `<div class="round-damage">
    <div class="row wrap spread gap8"><h4>录像结算伤害</h4>
      <small>${game.example ? '示例按原始结算头像对应，改动的棋子需重新核对。' : '按录像榜单排列，选好对应棋子即可看误差。'}不会改变预测。</small>
      ${r.score_time != null ? btn('viewScore', '看结算原图', 'film', 'text-link') : ''}</div>
    <div class="round-totals">${r.damage
      .map((d, i) => {
        const actor = game.damageActors[i];
        const expected = prediction.scores.find((s) => s.actor === actor)?.damage;
        return `<div class="round-total"><b>第 ${i + 1} 名 · ${d == null ? '未读清' : fmt(d)}</b>
        <select aria-label="录像伤害第 ${i + 1} 名" data-index="${i}" data-change="roundDamageActor">
        ${opt('', '对应哪枚棋子', actor ?? '') + units.map((m) => opt(m.actor, actorLabel(m), actor)).join('')}</select>
        <span>${expected != null ? '模拟 ' + fmt(expected) + (d == null ? '' : ' · 相差 ' + sign(expected - d) + fmt(expected - d)) : '待对应'}</span></div>`;
      })
      .join('')}</div></div>`;
}
changes.roundDamageActor = (el) => {
  const game = currentDuel();
  const i = +el.dataset.index;
  const actor = el.value === '' ? null : +el.value;
  if (actor != null && game.damageActors.some((id, j) => j !== i && id === actor)) {
    el.value = game.damageActors[i] ?? '';
    throw Error('这枚棋子已对应另一行');
  }
  game.damageActors[i] = actor;
  $('.round-damage').outerHTML = roundDamage(game);
};
actions.viewScore = () => {
  pauseDuel();
  const { r } = currentDuel();
  dialog(
    '录像结算 · ' + atTime(r.score_time),
    '<div id="review-media"></div>',
    btn('close', '返回对照'),
    'wide'
  );
  showCapturePreview(r, r.score_time);
};
