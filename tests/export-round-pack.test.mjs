import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeMatchId,
  isPackableRound,
  chooseScoreboardFrame,
} from '../tools/export_round_pack.mjs';

test('sanitizeMatchId rejects empty or path-traversal values', () => {
  assert.equal(sanitizeMatchId('match-19.2e_01'), 'match-19.2e_01');
  assert.equal(sanitizeMatchId('  foo/bar  '), 'foo_bar');
  assert.throws(() => sanitizeMatchId(''));
  assert.throws(() => sanitizeMatchId('..'));
  assert.throws(() => sanitizeMatchId('a..b'));
});

test('isPackableRound rejects unavailable scouting stubs and accepts valid traces', () => {
  assert.equal(
    isPackableRound({ stage: '2-2', start_ms: 124500, unavailable: 'scouting' }),
    false
  );
  assert.equal(
    isPackableRound({ schema: 'jcc-round-trace/1', stage: '2-1', start_ms: 47725, roster: [], frames: [] }),
    false
  );
  assert.equal(
    isPackableRound({
      schema: 'jcc-round-trace/1',
      stage: '2-1',
      start_ms: 47725,
      roster: [{ instance: 1, side: 'board', opening_at: 'A4' }],
      frames: [{ at_ms: 0, kind: 'regular', units: [] }],
    }),
    true
  );
});

test('chooseScoreboardFrame prefers frames matching expected damage rows and readable count', () => {
  const best = chooseScoreboardFrame(
    [
      { time: 75000, damage: [] },
      { time: 75500, damage: [1085, null] },
      { time: 76000, damage: [1085, 767] },
      { time: 76500, damage: [1085, 767] },
    ],
    [1085, 767]
  );
  assert.equal(best.time, 76000);
  assert.equal(best.readableRows, 2);
  assert.equal(best.exactMatches, 2);
  assert.equal(chooseScoreboardFrame([{ time: 75000, damage: [null, null] }]), null);
});
