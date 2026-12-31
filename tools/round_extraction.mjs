// Offline adapter for the same first frame, tracking, local rereads and
// serialized observations as the workbench. No editor, storage or replay API.
import { readFileSync } from 'node:fs';
import { Vision } from '../web/vision.mjs';
import { RoundGrid } from '../web/round-grid.mjs';
import { RoundData } from '../web/round-data.mjs';
import { openingColors } from '../web/opening-labels.mjs';
import { GridVideo } from '../web/grid-video.mjs';

const catalog = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'));
const heroes = new Set(catalog.heroes.map((h) => h.id));
const items = new Set(catalog.items.map((p) => p.id));
const reader = GridVideo.create({ Vision, RoundGrid, RoundData, openingColors, heroes, items });

export async function extractRecording(frames, rounds, fps, read, options = {}) {
  if (!(fps >= 1 && fps <= 4)) throw Error('轨迹采样率只支持每秒 1 到 4 次');
  const games = [],
    memory = [];
  for (const [i, coarse] of rounds.entries()) {
    games.push(
      await reader.readRound(frames, coarse, rounds[i + 1]?.start, fps, read, { ...options, memory })
    );
  }
  const recording = RoundData.recording(games, GridVideo.tiles);
  if (options.includeCandidates) {
    for (const [i, game] of games.entries()) {
      if (!game.points) continue;
      recording.rounds[i].opening_candidates = game.points.map((p, k) => ({
        instance: k + 1,
        candidates: p.candidates,
        itemCandidates: p.itemCandidates,
      }));
    }
  }
  return recording;
}
