// Read-only projection of the pinned HUD fields for the offline page and CLI.
// Never runs a battle. Preserve TFT item bonuses for the alternative UI profile.
import assert from 'node:assert/strict';
import { readJson } from './opening_frames.mjs';

export function openingPanels({ heroes, items }) {
  const core = (name) => readJson('crates/s19-core/src/' + name);
  const { units } = core('client.data');
  const { patches, item_patches } = core('jcc-19.4.json');
  const gear = { ...core('study/gear.data'), ...core('study/extended.data') };
  const bonuses = () =>
    Object.fromEntries(
      items
        .map(({ id, tag }) => {
          const { hp = 0, start = 0 } = gear[tag];
          return [id, { hp, start }];
        })
        .filter(([, v]) => v.hp || v.start)
    );
  const tftBonuses = bonuses();
  for (const { tag, field, old, value } of item_patches) {
    if (!['hp', 'start'].includes(field)) continue;
    assert.equal(gear[tag][field] ?? 0, old);
    gear[tag][field] = value;
  }
  for (const { key, field, index, old, value, apply } of patches) {
    if (!apply || !['hp', 'start', 'cap'].includes(field)) continue;
    const obj = field === 'hp' ? units[key].hp : units[key];
    const prop = field === 'hp' ? index : field;
    assert.equal(obj[prop], old);
    obj[prop] = value;
  }
  const stats = heroes
    .map(({ id, key }) => {
      const { hp, cost, start, cap, reach } = units[key];
      return { id, key, hp: hp.slice(0, 3), cost, start, cap, reach };
    })
    .sort((a, b) => a.key - b.key);
  assert(stats.every((v, i) => v.key === i));
  return { stats, bonuses: bonuses(), tftBonuses };
}
