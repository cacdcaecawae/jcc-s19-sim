// Only trusted templates produce markup. File data, titles and notes are escaped.
const tabs = [
  ['edit', '阵容编辑', 'board'],
  ['replay', '战斗回放', 'film'],
  ['lab', '方案对比', 'compare'],
  ['actual', '实战对照', 'target'],
];
const iconPicker = IconPicker.attach(artLibrary, () => {
  if (!modal.open) for (const img of modal.querySelectorAll('img.local-art')) img.remove();
  if (!state.request) return;
  // Only update views with art. Keep unsubmitted measurements and video nodes intact.
  if (state.page === 'edit') updateEditor();
  else if (state.page === 'replay') drawFrame();
  else if (state.page === 'actual' && currentDuel() && $('#observed-grid .tokens')) {
    refreshLaterOpenings();
    if (!currentDuel().prediction) {
      renderRoundView();
      return;
    }
    delete $('#observed-grid .tokens').dataset.snapshot;
    delete $('.round-roster').dataset.focus;
    drawRound();
  }
});
function showIconLibrary(files) {
  if (state.page === 'replay') pause();
  if (state.page === 'actual') {
    pauseDuel();
    evidence.node?.pause?.();
  }
  iconPicker.open(files);
}
actions.openIcons = () => showIconLibrary();
function renderPage() {
  if (state.page !== 'actual') pauseDuel();
  $('#nav').innerHTML = tabs
    .map(([id, label, symbol]) =>
      btn(
        'nav',
        label,
        symbol,
        'nav-item ' + (state.page === id ? 'current' : ''),
        id,
        state.page === id ? 'aria-current="page"' : ''
      )
    )
    .join('');
  const artCount = artLibrary.total();
  $('#tools').innerHTML =
    `<button type="button" class="btn plain art-tool" data-act="openIcons" aria-label="图标库" title="已内置 94 个棋子头像；可导入本地头像覆盖或装备、羁绊与强化图标">${icon('art')}<span data-art-status>${artCount ? '图标库 · ' + artCount : '图标库'}</span></button>` +
    btn('files', '方案库', 'folder', 'btn plain') +
    tool('about', '推演说明', 'info');
  const active =
    state.page === 'replay'
      ? state.report.opening.request
      : state.page === 'actual'
        ? state.metrics?.request
        : null;
  const shown = active || state.request;
  $('#version').textContent =
    '· ' +
    (Object.hasOwn(profiles, shown.profile) ? profiles[shown.profile] : shown.profile) +
    (shown.kennen_block ? ' · 减伤实验' : '');
  document.title = tabs.find((t) => t[0] === state.page)[1] + ' · AlphaJCC';
  if (state.page === 'edit') {
    main.innerHTML = editorPage();
    updateEditor();
  } else if (state.page === 'replay') renderReplay();
  else if (state.page === 'lab') renderLab();
  else renderActual();
}
async function go(page) {
  pauseDuel();
  if (page !== 'actual') cancelScan();
  if (state.page === 'replay') pause();
  if (state.page === 'actual') evidence.node?.pause?.();
  if (page === 'replay' && !state.report) return simulate(false);
  state.page = page;
  if (page === 'lab' && !state.experiment) return startLab();
  renderPage();
}
actions.nav = go;
function ensureReady() {
  if (sides.some((s) => !state.request[s].length)) throw Error('双方都需要至少一枚棋子');
}
actions.pin = () => {
  ensureReady();
  state.baseline = current();
  state.experiment = null;
  if (player.context) state.report = null;
  writeLocal('base', state.baseline);
  notify('已固定基准，可以调整当前阵容后进入方案对比');
  updateEditor();
};
actions.save = () =>
  dialog(
    '保存到本机',
    `<label class="stack">方案名称<input id="save-name" maxlength="40" value="${esc(state.name)}" autofocus></label>
  <p class="hint">方案保存在当前浏览器，跨设备使用时可导出 JSON。</p>`,
    btn('close', '取消') + btn('saveConfirmed', '保存', 'save', 'btn primary'),
    'narrow'
  );
actions.saveConfirmed = () => {
  ensureReady();
  const name = $('#save-name').value.trim();
  if (!name) throw Error('请输入方案名称');
  state.name = name;
  const entry = { ...current(), time: new Date().toLocaleString('zh-CN') };
  state.saved.unshift(entry);
  const saved = writeLocal('plans', state.saved);
  persist();
  modal.close();
  updateEditor();
  if (saved) notify('已保存到方案库');
};
actions.files = () =>
  dialog(
    '方案库',
    `<div class="row gap8 wrap">${btn('import', '导入 JSON', 'upload')}${btn('export', '导出当前阵容', 'download')}${btn('json', '编辑 JSON', 'pencil')}</div>
   <p class="hint">可导入阵容、战报中的初始阵容或实战对照记录。导入后可撤销。</p>
   <h3>本机方案 <span class="muted">${state.saved.length}</span></h3>
   <div class="saved-list">${
     state.saved
       .map(
         (p, i) => `<div class="row saved-row">
     <button ${act('loadSaved', i)}><b>${esc(p.name)}</b><small>${esc(describe(p.request))} · ${esc(p.time)}</small></button>
     ${tool('exportSaved', '导出该方案', 'download', i)}${tool('dropSaved', '删除该方案', 'trash', i)}</div>`
       )
       .join('') || empty('保存的方案会显示在这里')
   }</div>`
  );
actions.dropSaved = (value) =>
  ask('删除方案', `仅移除浏览器里保存的「${state.saved[+value].name}」，当前棋盘保留。`, '删除', () => {
    state.saved.splice(+value, 1);
    writeLocal('plans', state.saved);
    actions.files();
  });
actions.loadSaved = (value) => {
  const p = state.saved[+value];
  return loadFormation(p.request, p.name);
};
actions.exportSaved = (value) => download('jcc-' + state.saved[+value].name, state.saved[+value].request);
actions.export = () => {
  ensureReady();
  download('jcc-' + state.name, state.request);
};
actions.import = () => {
  $('#json-file').value = '';
  $('#json-file').click();
};
actions.json = () =>
  dialog(
    '编辑阵容 JSON',
    `<textarea id="json-input" spellcheck="false" aria-label="阵容 JSON">${esc(JSON.stringify(state.request, null, 2))}</textarea>`,
    btn('close', '取消') + btn('applyJson', '校验并载入', 'check', 'btn primary'),
    'wide'
  );
actions.applyJson = () => importJson($('#json-input').value, '自定义阵容');
function importJson(text, name) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw Error('无法解析 JSON，请检查逗号和引号');
  }
  if (!parsed || typeof parsed !== 'object') throw Error('请选择有效的阵容 JSON');
  if (ReplayFile.looksLike(parsed)) return offerReplayFile(parsed, name.slice(0, 40));
  if (parsed.schema === 'jcc-vision/1') return importMeasurements(parsed);
  if (Array.isArray(parsed.cases)) return runCaseSet(parsed);
  if (parsed.actual && parsed.request) return importCase(parsed, name);
  const request = parsed.opening?.request ?? parsed.request ?? parsed;
  return loadFormation(request, name.slice(0, 40));
}
async function readJsonFile(f) {
  if (!f) return;
  if (f.size > 24 * 1024 * 1024) throw Error('文件超出 24 MiB，请单独导入阵容');
  return importJson(await f.text(), f.name.replace(/\.json$/i, ''));
}
$('#json-file').addEventListener('change', (e) => invoke(readJsonFile, e.target.files[0]));
actions.about = () => {
  const active =
    state.page === 'actual'
      ? state.metrics?.batch.opening
      : state.page === 'replay'
        ? state.report?.opening
        : null;
  const assumptions = active?.assumptions || [
    '当前是离线数值模型。国服实验参数调整部分基础面板和技能系数，索敌、技能时序等仍待手游录像校准。',
    '羁绊按开局棋子和纹章预览。未输入的强化历史及特殊场外状态按内核默认值计算。',
  ];
  dialog(
    'AlphaJCC · 推演说明',
    `<p>双方各 4 排 7 列，A 排靠前。对方坐标以对方视角标注。点击空格再选棋子，或直接拖动上阵。选中棋子可调整星级和装备。</p>
    <p>固定种子可重复一场战斗。设为基准后改动当前方案，可在相同种子下对比胜负变化。输出含护盾吸收，不含过量伤害。</p>
    <p>回放快捷键使用空格暂停，方向键逐帧。编辑时可用 ⌘ / Ctrl + Z 撤销，Esc 退出选格。</p>
    <h3>计算范围</h3>${assumptions.map((s) => `<p class="hint">${esc(s)}</p>`).join('')}
    <p class="hint">v${esc(active?.version ?? data.version)} · 每步 ${active?.tick_ms ?? data.tick_ms} ms · 本地离线运行。媒体文件仅在浏览器内打开。</p>`,
    btn('observations', '实战样本', 'film') + btn('audit', '数值校准', 'target', 'btn primary')
  );
};
async function invoke(fn, ...args) {
  if (!fn || state.busy) return;
  try {
    await fn(...args);
  } catch (err) {
    fail(err);
  }
}
// A single local clip can be opened from the editor, replay or a sample list.
// Other dialogs may contain unsubmitted edits and must stay open.
const dropHint = document.createElement('div');
dropHint.className = 'media-drop-hint';
function mediaDropBlocker() {
  if (iconPicker.isOpen()) return '请将图标拖入图标库窗口';
  if (state.busy || !state.request) return '工作台正忙，请稍后再拖入';
  if (scan.job) return '正在扫描，请先停止扫描或等待结束';
  if (modal.open && !$('#archive-input', modal)) return '请先关闭当前弹窗，再拖入录像或截图';
  return '';
}
function showMediaDrop(active) {
  if (!active || iconPicker.isOpen()) return dropHint.remove();
  const parent = modal.open ? modal : document.body;
  if (dropHint.parentNode === parent) return;
  const blocked = mediaDropBlocker();
  dropHint.innerHTML = `${icon('upload', 28)}<b>${blocked || '松开以打开录像、截图或战报'}</b>
    <span>${blocked ? '当前内容会保留' : modal.open ? '多段同名样本可一起关联' : '支持战斗记录 JSON · 仅在本机读取'}</span>`;
  parent.append(dropHint);
}
bindMediaDrop(window, showMediaDrop, (files) => {
  if (iconPicker.isOpen()) return;
  const blocked = mediaDropBlocker();
  if (blocked) return fail(Error(blocked));
  if (!files.length) return fail(Error('请直接拖入文件，不能拖入文件夹'));
  if (!modal.open && files.length === 1 && /\.json$/i.test(files[0].name))
    return invoke(readJsonFile, files[0]);
  if (
    !modal.open &&
    ((files.length === 1 && /\.zip$/i.test(files[0].name)) ||
      (files.length > 1 &&
        files.every((f) => /\.(png|jpg|webp|jpeg)$/i.test(f.name) && artLibrary.lookup(f.name).length)))
  ) {
    return showIconLibrary(files);
  }
  if (files.length > 1) {
    if (modal.open) return invoke(associateClips, files);
    return fail(Error('一次打开一个文件。批量关联请先打开「实战样本」'));
  }
  return invoke(selectLocalMedia, files[0]);
});
document.addEventListener('click', (e) => {
  if (ignoreClick) return;
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled) invoke(actions[el.dataset.act], el.dataset.value, el, e);
});
for (const [event, registry] of [
  ['change', changes],
  ['input', inputs],
]) {
  document.addEventListener(event, (e) => invoke(registry[e.target.dataset[event]], e.target, e));
}
document.addEventListener('keydown', (e) => {
  if (state.busy) return;
  if (e.key === 'Enter' && modal.open && e.target.id === 'save-name') {
    e.preventDefault();
    return invoke(actions.saveConfirmed);
  }
  if (e.target.closest('input,textarea,select,video') || modal.open) return;
  const g = e.target.closest('g[data-act]');
  if (g && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    return invoke(actions[g.dataset.act], g.dataset.value, g, e);
  }
  if (state.page === 'actual' && $('#round-seek') && !e.target.closest('button')) {
    if (e.key === ' ') {
      e.preventDefault();
      invoke(actions.toggleRound);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      invoke(actions.stepRound, e.key === 'ArrowLeft' ? '-1' : '1');
    }
  } else if (state.page === 'edit') {
    if (e.key === 'Escape') {
      state.arm = state.move = null;
      stopDrag();
      updateEditor();
    }
    if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      invoke(e.shiftKey ? actions.redo : actions.undo);
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      invoke(actions.remove);
    }
  } else if (state.page === 'replay') {
    if (e.key === ' ') {
      e.preventDefault();
      invoke(actions.play);
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      invoke(actions.frame, e.key === 'ArrowLeft' ? '-1' : '1');
    }
  }
});
async function init() {
  data = await api('bootstrap');
  if (data.schema !== 'jcc-studio/1') throw Error('工作台版本不匹配，请重新启动服务');
  heroes = new Map(data.catalog.heroes.map((h) => [h.id, h]));
  items = new Map(data.catalog.items.map((x) => [x.id, x]));
  traits = new Map(data.catalog.traits.map((x) => [x.id, x]));
  tiles = data.grid.cells;
  byPos = new Map(tiles.map((t) => [t.side + t.at, t]));
  state.saved = readLocal('plans', []);
  state.baseline = readLocal('base', null);
  state.cases = readLocal('cases', []);
  const draft = readLocal('draft', null);
  if (draft && tiles[draft.cell]) {
    try {
      await commit(draft.request, { ...draft, reset: true, record: false });
      return;
    } catch {
      notify('上次草稿与当前规则不兼容，已载入示例', true);
    }
  }
  const p = data.presets[0];
  await commit(p.request, { name: p.name, cell: preferredCell(p.request), record: false, reset: true });
}
async function openLanding() {
  if (location.hash === '#actual') {
    await go('actual');
  } else if (location.hash === '#duel') {
    await actions.roundExample();
  } else if (location.hash === '#samples') {
    await go('actual');
    actions.observations();
  } else if (location.hash === '#calibration') {
    actions.audit();
  } else if (location.hash === '#case-h') {
    await actions.openTimed();
  }
}
init()
  .then(async () => {
    window.addEventListener('hashchange', () => invoke(openLanding));
    await openLanding();
  })
  .catch((err) => {
    main.innerHTML = empty(readable(err));
    console.error(err);
  })
  .finally(() => main.setAttribute('aria-busy', 'false'));
