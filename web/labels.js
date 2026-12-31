// Only post-match portraits may use persistent visual memory. Opening
// confirmations stay in a per-video timeline and never reach browser storage.
function localFeatures() {
  const saved = readLocal('recognition', null);
  const list = (type, lookup) =>
    (Array.isArray(saved?.[type]) ? saved[type] : [])
      .filter(
        (l) =>
          lookup.has(l?.id) &&
          Array.isArray(l.key) &&
          (l.key.length === 40 || (type === 'score' && l.key.length === 256)) &&
          l.key.every((n) => Number.isInteger(n) && Math.abs(n) <= 120)
      )
      .slice(-300);
  return { unit: list('unit', heroes), gear: list('gear', items), score: list('score', heroes) };
}
function memoryCheck(show) {
  return show
    ? '<label class="row gap8 feature-opt"><input id="remember-read" type="checkbox">仅在本机记住已核对的结算头像特征</label>'
    : '';
}
actions.localLabels = () => {
  const saved = localFeatures();
  const size = Object.values(saved).reduce((n, l) => n + l.length, 0);
  dialog(
    '本机识别记录',
    `<p>开局校对只传给本段录像中较晚的回合。换录像后清除。结算头像仅用于赛后核对，最多记住 300 条数值特征。</p>
    <p>本机已有 ${saved.score.length} 条结算头像特征，另有旧版棋子与装备记录 ${saved.unit.length + saved.gear.length} 条。旧版记录不参与开局识别。导出的测量文件不包含这些特征。</p>`,
    (size ? btn('clearLabels', '清空识别记录', 'trash') : '') + btn('close', '知道了', 'check', 'btn primary')
  );
};
actions.clearLabels = () =>
  ask('清空识别记录', '本机记住的外观特征将被删除。已保存的阵容和实战对照会保留。', '清空', () => {
    writeLocal('recognition', null);
    notify('已清空本机识别记录');
  });

function openingOptions(profile = state.request.profile, memory = []) {
  return {
    catalog: data.catalog.heroes,
    stats: data.stats[profile],
    memory,
    bonuses: profile === 'tft-19.1c' ? openingColors.tftBonuses : openingColors.bonuses,
    gear: artLibrary.features(Vision).gear,
  };
}
function detectedPoint(bar, source, point = { ...bar, hero: null, items: [] }) {
  const direct = source.direct && !source.example;
  const memory = direct ? duel?.memory : [];
  const profile = direct ? currentDuel()?.profile : state.request.profile;
  return RoundGrid.suggestOpening(bar, point, Vision, openingColors, heroes, items, {
    ...openingOptions(profile, memory),
    stage: source.opening?.stage ?? source.stage,
    time: source.opening?.time,
  });
}
function hintLine(p, i) {
  return OpeningChoices.cards(p, i, artLibrary);
}
function refreshCandidates(i, rerank = true) {
  let p = scan.points[i];
  if (rerank && !scan.selected.example) {
    p = scan.points[i] = detectedPoint(p, scan.selected, p);
  }
  const row = $('#detection-' + i);
  $('select[data-key=hero]', row).value = p.hero ?? '';
  p.items.forEach((id, slot) => {
    $('select[data-key=item' + slot + ']', row).value = id ?? '';
  });
  $('[data-hints]', row).innerHTML = hintLine(p, i);
  const suggestion = $('[data-suggestion]', row);
  suggestion.textContent = p.suggestion || '';
  suggestion.hidden = !p.suggestion;
}
actions.useCandidate = (value) => {
  const [i, slot, id] = value.split('/').map(Number);
  const p = scan.points[i];
  if (slot < 0) {
    if (!p.candidates.some((v) => v.heroId === id)) return;
    Object.assign(p, { hero: id, confirmed: true, autoHero: false, suggestion: '' });
  } else {
    if (!p.itemCandidates[slot]?.some((v) => v.itemId === id)) return;
    p.items[slot] = id;
    (p.confirmedItems ??= [])[slot] = true;
  }
  refreshCandidates(i, slot >= 0);
  $('[data-value="' + value + '"]', $('#detection-' + i))?.focus({ preventScroll: true });
};
function learnScores(r) {
  if (!$('#remember-read')?.checked) return;
  const model = localFeatures(),
    members = allUnits(state.metrics.batch.opening);
  for (const [i, keys] of (r.score_keys || []).entries()) {
    const actor = $('#assign-' + i).value;
    const id = actor === '' ? null : members.find((m) => m.actor === +actor && m.side === 'board')?.id;
    const key = keys?.[0];
    if (!id || key?.length !== 256) continue;
    model.score = model.score.filter((e) => JSON.stringify(e.key) !== JSON.stringify(key));
    model.score.push({ id, key });
  }
  model.score = model.score.slice(-300);
  writeLocal('recognition', model);
}
function matchScores(r, members) {
  const templates = [...artLibrary.features(Vision).score, ...localFeatures().score];
  return Vision.scoreActors(
    r.score_keys,
    members.filter((m) => m.side === 'board'),
    templates
  );
}
