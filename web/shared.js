// Shared formatting, local persistence and render primitives. No combat rules live here.
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const clone = (value) => structuredClone(value);
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const fmt = (n) => Math.round(n).toLocaleString('zh-CN');
const pct = (n) => (n * 100).toFixed(1).replace(/\.0$/, '') + '%';
const secs = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(2) + ' s');
const sign = (n) => (n > 0 ? '+' : '');
const deltaTime = (n) => (n == null ? '—' : sign(n) + secs(n));
const limit = (v, min, max) => Math.max(min, Math.min(v, max));
const sides = ['board', 'opponent'];
const team = { board: '我方', opponent: '对方' };
const outcomes = { board: '我方胜', opponent: '对方胜', double_ko: '双方同灭', timeout: '超时' };
const roles = { 坦克: 'shield', 战士: 'sword', 刺客: 'bolt', 术师: 'magic', 射手: 'bow', 专家: 'gem' };
const profiles = { 'jcc-19.4': '国服 19.4', 'tft-19.1c': 'TFT 19.1C' };
const itemClasses = ['全部', '成装', '光明', '纹章', '基础', '特殊'];
const category = (item) =>
  item.trait_id
    ? '纹章'
    : item.id < 2000
      ? '基础'
      : item.id >= 6000
        ? '特殊'
        : item.id >= 2059
          ? '光明'
          : '成装';
const actions = {},
  changes = {},
  inputs = {};
const main = $('#main'),
  modal = $('#modal');
const state = {
  page: 'edit',
  name: '',
  request: null,
  draft: null,
  cell: null,
  undo: [],
  redo: [],
  library: 'hero',
  search: '',
  trait: '',
  cost: '',
  kind: '全部',
  arm: null,
  move: null,
  synergySide: 'board',
  report: null,
  baseline: null,
  runs: 100,
  experiment: null,
  metrics: null,
  busy: false,
  saved: [],
  cases: [],
};
let data, heroes, items, traits, tiles, byPos;
const heroAt = (side, at) => byPos.get(side + at);
const unitAt = (cell) => {
  const t = tiles[cell];
  const index = state.request[t.side].findIndex((u) => u.at === t.at);
  return { t, index, side: t.side, unit: state.request[t.side][index] };
};
const allUnits = (opening) =>
  [...opening.board, ...opening.opponent].map((m) => ({ ...m, name: memberDisplayName(m) }));
const stats = (hero, profile = state.request.profile) => data.stats[profile][hero.key];
const readable = (e) =>
  (e?.message || String(e)).replace(/^board – /, '我方 · ').replace(/^opponent – /, '对方 · ');
const iconPaths = {
  grid: 'M12 2 20 6.5v10L12 21l-8-4.5v-10zM4 6.5l8 4.5 8-4.5M12 11v10',
  board: 'M12 2 22 7.5 12 13 2 7.5 12 2ZM2 12l10 5.5L22 12M2 16.5 12 22l10-5.5',
  film: 'M4 3h16v18H4zM4 8h3m10 0h3M4 16h3m10 0h3M7 3v18m10-18v18M7 12h10',
  compare: 'M4 20V9m5 11V4m6 16v-7m5 7V6M2 20h20',
  target: 'M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
  art: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM4 18l6-5 3 2 4-5 4 5M11 9a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  folder: 'M2.5 7V4h7l2 2h10v14h-19V7Zm0 2h19',
  save: 'M5 3h12l4 4v14H3V3zM8 3v6h8V3m-9 18v-8h10v8',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 14v6h16v-6',
  download: 'M12 3v13m5-5-5 5-5-5M4 15v5h16v-5',
  close: 'M6 6l12 12M6 18 18 6',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  down: 'm6 9 6 6 6-6',
  next: 'm9 6 6 6-6 6',
  back: 'm15 6-6 6 6 6',
  play: 'M6 4v16l13-8z',
  pause: 'M7 5v14M17 5v14',
  replay: 'M4 10A8 8 0 1 1 5 17M4 4v6h6',
  step: 'M5 5v14l10-7zM19 5v14',
  prev: 'M19 5v14L9 12zM5 5v14',
  search: 'M16 10a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0Zm-2 5 7 6',
  sliders: 'M3 6h7m4 0h7M3 12h13m4 0h1M3 18h3m4 0h11M10 4v4m6 2v4m-6 2v4',
  undo: 'M4 10h10a6 6 0 0 1 0 12M4 10l6-6M4 10l6 6',
  redo: 'M20 10H10a6 6 0 0 0 0 12m6-12-6-6m6 6-6 6',
  swap: 'M7 20V4l-4 4m4-4 4 4m6-4v16l4-4m-4 4-4-4',
  mirror: 'M12 3v18M8 6l-6 12h6zm8 0 6 12h-6z',
  trash: 'M3 6h18M9 3h6M6 6l1 15h10l1-15M10 10v7m4-7v7',
  move: 'M12 2v20M2 12h20M9 5l3-3 3 3m-6 14 3 3 3-3M5 9l-3 3 3 3m14-6 3 3-3 3',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',
  check: 'm4 12 5 5L20 6',
  pin: 'M14 3 21 10 17 11l-4 5 1 4L4 10l4 1 5-4zM9 15l-6 6',
  shield: 'M12 2c2 2 6 3 9 3 0 7-1 13-9 17C4 18 3 12 3 5c3 0 7-1 9-3ZM12 7v10',
  sword: 'm7 13 10-10h4v4L11 17M5 11l8 8M3 21l6-6M2 18l4 4',
  bolt: 'M13 2 4 14h6l-1 8 11-13h-7z',
  magic: 'M6 14 3 21l7-3L21 7l-4-4zM13 7l4 4M5 2v6M2 5h6m11 10v6m-3-3h6',
  bow: 'M5 5c8-3 17 6 14 14L5 5Zm0 0 2 15 12-1M4 20 21 3m-6 0h6v6',
  gem: 'M3 9 7 4h10l4 5-9 12L3 9ZM3 9h18M9 9l3 12 3-12-3-5z',
  crown: 'm3 6 5 4 4-6 4 6 5-4-2 11H5zM6 21h12',
  focus: 'M5 12a7 7 0 1 1 14 0 7 7 0 1 1-14 0ZM12 2v5m0 10v5M2 12h5m10 0h5',
  note: 'M9 17V5l11-2v12M9 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm11-2a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 11v6M12 7v.2',
  flag: 'M5 21V3m0 1c6-4 8 4 15 0v10c-7 4-9-4-15 0',
  copy: 'M8 8h13v13H8zM16 8V3H3v13h5',
  star: 'm12 2 3.1 6.3L22 9.4l-5 4.8 1.2 7L12 18l-6.2 3.2 1.2-7-5-4.8 6.9-1.1z',
  pencil: 'm4 16 13-13 4 4L8 20l-5 1zM14 6l4 4',
};
const icon = (key, size = 17) =>
  `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${['play', 'star'].includes(key) ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="${key === 'pause' ? 4 : 1.75}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${iconPaths[key] || iconPaths.grid}"/></svg>`;
const act = (id, value = '') => `data-act="${id}" data-value="${esc(value)}"`;
const btn = (id, text, symbol = '', style = 'btn', value = '', attr = '') =>
  `<button class="${style}" ${act(id, value)} ${attr}>${symbol ? icon(symbol) : ''}${esc(text)}</button>`;
const tool = (id, label, symbol, value = '', disabled = false) =>
  btn(
    id,
    '',
    symbol,
    'tool',
    value,
    `aria-label="${esc(label)}" title="${esc(label)}" ${disabled ? 'disabled' : ''}`
  );
const opt = (v, label, current) =>
  `<option value="${esc(v)}" ${String(v) === String(current) ? 'selected' : ''}>${esc(label)}</option>`;
const options = (obj, current) =>
  Object.entries(obj)
    .map(([id, name]) => opt(id, name, current))
    .join('');
const tag = (side) => `<span class="side ${side}">${team[side]}</span>`;
function notify(message, bad = false) {
  const el = $('#toast');
  clearTimeout(notify.timer);
  el.textContent = message;
  el.hidden = false;
  el.classList.toggle('bad', bad);
  notify.timer = setTimeout(() => (el.hidden = true), bad ? 5500 : 2750);
}
function fail(error) {
  const msg = readable(error);
  if (modal.open && $('#dialog-error')) {
    $('#dialog-error').textContent = msg;
    $('#dialog-error').hidden = false;
  } else notify(msg, true);
}
function dialog(title, body, footer = '', size = '') {
  if (state.page === 'replay') pause();
  if (state.page === 'actual') evidence.node?.pause?.();
  modal.className = size;
  modal.innerHTML = `<header class="row spread"><h2 id="dialog-title">${esc(title)}</h2>${tool('close', '关闭', 'close')}</header>
    <div class="dialog-content">${body}</div><p class="alert" id="dialog-error" role="alert" hidden></p>
    ${footer ? `<footer class="row gap8">${footer}</footer>` : ''}`;
  if (!modal.open) modal.showModal();
  labelMetrics(modal);
}
function labelMetrics(host) {
  for (const table of $$('.mobile-facts', host)) {
    const labels = $$('thead th', table).map((cell) => cell.textContent);
    for (const row of $$('tbody tr', table)) {
      if (row.cells.length !== labels.length) continue;
      [...row.cells].forEach((cell, i) => (cell.dataset.label = labels[i]));
    }
  }
}
actions.close = () => modal.close();
function ask(title, description, confirmLabel, fn) {
  dialog(
    title,
    `<p>${esc(description)}</p>`,
    btn('close', '取消') + btn('confirm', confirmLabel, '', 'btn primary'),
    'narrow'
  );
  actions.confirm = () => {
    modal.close();
    return fn();
  };
}
async function api(method, body) {
  const response = await fetch(
    '/api/v1/' + method,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
  ).catch(() => {
    throw Error('无法连接本地引擎，请检查工作台服务。');
  });
  const json = await response.json();
  if (!response.ok) throw Error(json.error || '计算失败');
  return json;
}
async function task(fn) {
  if (state.busy) return;
  state.busy = true;
  document.body.classList.add('busy');
  main.setAttribute('aria-busy', 'true');
  try {
    return await fn();
  } finally {
    state.busy = false;
    document.body.classList.remove('busy');
    main.setAttribute('aria-busy', 'false');
  }
}
const storageKey = 'alphajcc:studio:1:';
function readLocal(id, fallback) {
  try {
    return JSON.parse(localStorage.getItem(storageKey + id) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
}
function writeLocal(id, value) {
  try {
    localStorage.setItem(storageKey + id, JSON.stringify(value));
    return true;
  } catch {
    notify('浏览器无法保存，请导出 JSON 留存', true);
    return false;
  }
}
function download(name, content) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' }));
  link.download = name + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}
function numberField(id, min, max, label, optional = false, integer = true) {
  const value = document.getElementById(id).value.trim();
  if (value === '' && optional) return null;
  const v = Number(value);
  if (!value || !Number.isFinite(v) || (integer && !Number.isInteger(v)) || v < min || v > max)
    throw Error(`${label}请输入 ${min} 至 ${max} ${integer ? '的整数' : '的数值'}`);
  return v;
}
function memberDisplayName(member) {
  return formatMemberLabel(member, heroes, traits);
}
function memberLabel(member) {
  return `${memberDisplayName(member)} · ${member.at}`;
}
function actorLabel(m) {
  return `${team[m.side]} ${memberLabel(m)}`;
}
function describe(request) {
  return `${request.board.length}v${request.opponent.length} · ${profiles[request.profile] ?? request.profile} · ${request.round}`;
}
function nameWithSide(m) {
  return `<span class="${m.side}">${esc(memberDisplayName(m))}</span>`;
}
function empty(text) {
  return `<div class="empty">${esc(text)}</div>`;
}
const artLibrary = LocalIcons.create(IconCatalog);
if (typeof bundledPortraits !== 'undefined' && Array.isArray(bundledPortraits)) {
  artLibrary.loadBundled(bundledPortraits);
}
function artTag(kind, id, fallback = '') {
  const uri = artLibrary.uri(kind, id);
  return uri ? `<img class="local-art" src="${uri}" alt="" draggable="false">` : fallback;
}
function boardPortrait(id) {
  const uri = artLibrary.uri('hero', id);
  return uri
    ? `<g clip-path="url(#portrait-clip)"><image href="${uri}" x="-35" y="-35" width="70" height="70"/>
    <path class="portrait-foot" d="M-36 6h72v34h-72Z"/></g>`
    : '';
}
function badge(hero, profile) {
  const s = stats(hero, profile);
  return `<span class="badge cost-${s.cost}" title="${s.cost} 费 · ${s.role}">${artTag('hero', hero.id, icon(roles[s.role], 20))}</span>`;
}
function costLabel(id) {
  return formatHeroLabel(id, heroes, traits);
}
