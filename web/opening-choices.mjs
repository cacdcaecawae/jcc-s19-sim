// Shared, local-only candidate cards. Scores compare the available evidence,
// they are not posterior probabilities. Only catalog ids are actionable.
export const OpeningChoices = (() => {
  const esc = (s) =>
    String(s)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  function cards(point, index, library) {
    const measure = [
      point.hp_estimate && '约 ' + point.hp_estimate + ' 血',
      point.mana_fill != null && '蓝条 ' + Math.round(point.mana_fill * 100) + '%',
      point.pooled > 1 && point.pooled + ' 帧',
    ]
      .filter(Boolean)
      .join(' · ');
    const row = (list, slot) => {
      const gear = slot >= 0,
        kind = gear ? 'item' : 'hero';
      const current = gear ? point.items[slot] : point.hero;
      const label = gear ? '装备 ' + (slot + 1) : '棋子';
      const buttons = (list ?? [])
        .slice(0, 3)
        .map((candidate) => {
          const id = gear ? candidate.itemId : candidate.heroId;
          const info = library.keys.get(kind + '/' + id);
          if (!info || !Number.isSafeInteger(id)) return '';
          const uri = library.uri(kind, id);
          const name = info.label,
            reason = esc(candidate.reason);
          const score = Math.round(100 * candidate.score);
          const title = label + ' · ' + esc(name) + ' · 匹配 ' + score + ' 分 · ' + reason;
          return `<button type="button" class="opening-pick" data-act="useCandidate"
          data-value="${index}/${slot}/${id}" title="${title}" aria-label="${title}"
          aria-pressed="${id === current}">
          ${uri ? '<img alt="" src="' + esc(uri) + '">' : ''}
          <b>${esc(name)}</b><span>${score} 分</span><small>${reason}</small></button>`;
        })
        .join('');
      return buttons
        ? `<div class="opening-tag">${label}候选${current ? ' · 已填' : ''}</div>
        <div class="opening-picks">${buttons}</div>`
        : '';
    };
    const picks = row(point.candidates, -1) + (point.itemCandidates ?? []).map(row).join('');
    return `<div class="opening-hints">${measure ? '<span>' + esc(measure) + '</span>' : ''}
      ${picks || '<small>可用线索不足，请手动校对</small>'}</div>`;
  }
  return { cards };
})();
