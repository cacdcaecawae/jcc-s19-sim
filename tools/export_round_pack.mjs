#!/usr/bin/env node
// Package a local recording into per-round 2D trace data and two review frames
// (opening.png strictly <= start_ms, plus scoreboard.png from post-battle scan).
// Only valid jcc-round-trace/1 rounds are packaged; unavailable rounds are recorded
// in manifest.skipped instead of writing broken trace stubs.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Vision } from '../web/vision.mjs';

const usage = `node tools/export_round_pack.mjs VIDEO --match-id ID --out DIR
  [--start 0] [--seconds 3600] [--fps 2] [--width 1440] [--stages 2-1,2-2]
  Runs analyze_recording.mjs --trajectories and writes valid rounds to
  DIR/ID/<stage>/{trace.json,opening.png,scoreboard.png,review.json}.
`;

function sha256File(file) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}

function runCommand(command, args, { encoding = 'utf8', maxBuffer = 512 << 20 } = {}) {
  const proc = spawnSync(command, args, { encoding, maxBuffer });
  if (proc.error) throw proc.error;
  if (proc.status !== 0) {
    const err = Buffer.isBuffer(proc.stderr) ? proc.stderr.toString('utf8') : proc.stderr;
    throw Error(`${command} 失败 (${proc.status}): ${err || proc.stdout}`);
  }
  return proc.stdout;
}

export function sanitizeMatchId(raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('..')) {
    throw Error(`无效的 match-id: ${raw}`);
  }
  return cleaned;
}

export function isPackableRound(round) {
  return !!(
    round &&
    round.schema === 'jcc-round-trace/1' &&
    !round.unavailable &&
    typeof round.stage === 'string' &&
    /^[1-9]-[0-9]$/.test(round.stage) &&
    Number.isSafeInteger(round.start_ms) &&
    round.start_ms >= 0 &&
    Array.isArray(round.roster) &&
    round.roster.length > 0 &&
    Array.isArray(round.frames) &&
    round.frames.length > 0
  );
}

export function chooseScoreboardFrame(samples, expectedDamage = []) {
  const expected = Array.isArray(expectedDamage)
    ? expectedDamage.filter((v) => Number.isSafeInteger(v))
    : [];
  let best = null;
  for (const sample of samples) {
    const nums = (sample.damage || []).filter((v) => Number.isSafeInteger(v));
    if (!nums.length) continue;
    let exactMatches = 0;
    for (let i = 0; i < Math.min(nums.length, expected.length); i++) {
      if (nums[i] === expected[i]) exactMatches++;
    }
    const score = exactMatches * 100 + nums.length * 10 - (sample.damage.length - nums.length) * 3;
    if (!best || score > best.score || (score === best.score && sample.time < best.time)) {
      best = { time: sample.time, score, readableRows: nums.length, exactMatches };
    }
  }
  return best;
}

function findScoreboardTime(video, width, height, round, nextStartMs) {
  const startMs = round.start_ms;
  const durMs = Number(round.result?.duration_ms ?? round.duration_ms ?? 0);
  if (!(durMs > 0)) return { time: startMs, found: false, reason: 'missing_duration' };
  const endMs = startMs + durMs;
  const scanStartMs = Math.max(startMs, endMs - 500);
  const maxEndMs = nextStartMs != null ? Math.min(endMs + 4500, nextStartMs - 500) : endMs + 4500;
  const spanMs = maxEndMs - scanStartMs;
  if (spanMs < 250) return { time: endMs, found: false, reason: 'narrow_post_window' };
  const fps = 2;
  const raw = runCommand(
    'ffmpeg',
    [
      '-v',
      'error',
      '-nostdin',
      '-protocol_whitelist',
      'file,pipe',
      '-ss',
      (scanStartMs / 1000).toFixed(3),
      '-noautorotate',
      '-i',
      video,
      '-t',
      (spanMs / 1000).toFixed(3),
      '-map',
      '0:v:0',
      '-an',
      '-sn',
      '-dn',
      '-vf',
      `fps=${fps}:start_time=0:round=up,scale=${width}:${height}:flags=fast_bilinear`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ],
    { encoding: null, maxBuffer: 256 << 20 }
  );
  const frameBytes = width * height * 4;
  const count = Math.floor(raw.length / frameBytes);
  const samples = [];
  for (let i = 0; i < count; i++) {
    const slice = raw.subarray(i * frameBytes, (i + 1) * frameBytes);
    const atMs = Math.round(scanStartMs + (i * 1000) / fps);
    const analyzed = Vision.analyze({ width, height, data: slice }, atMs);
    samples.push({ time: atMs, damage: analyzed.damage || [] });
  }
  const best = chooseScoreboardFrame(samples, round.result?.damage || []);
  if (best) {
    return {
      time: best.time,
      found: true,
      readable_rows: best.readableRows,
      exact_matches: best.exactMatches,
    };
  }
  const fallback = nextStartMs != null ? Math.min(endMs + 1000, nextStartMs - 500) : endMs + 1000;
  return { time: Math.max(endMs, fallback), found: false, reason: 'panel_not_detected' };
}

function extractFramePng(video, atMs, width, file) {
  const seek = Math.max(0, atMs / 1000).toFixed(3);
  runCommand('ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-protocol_whitelist',
    'file,pipe',
    '-y',
    '-ss',
    seek,
    '-noautorotate',
    '-i',
    video,
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-dn',
    '-frames:v',
    '1',
    '-vf',
    `scale=${width}:-2`,
    file,
  ]);
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      'match-id': { type: 'string' },
      out: { type: 'string' },
      start: { type: 'string' },
      seconds: { type: 'string' },
      fps: { type: 'string' },
      width: { type: 'string' },
      stages: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 1 || !values['match-id'] || !values.out) throw Error(usage);
  const video = resolve(positionals[0]);
  const out = resolve(values.out);
  const matchId = sanitizeMatchId(values['match-id']);
  const start = Number(values.start ?? 0);
  const seconds = Number(values.seconds ?? 3600);
  const fps = Number(values.fps ?? 2);
  const width = Number(values.width ?? 1440);
  if (!existsSync(video) || !statSync(video).isFile()) throw Error(`视频不存在或不是普通文件: ${video}`);
  if (
    !(
      Number.isFinite(start) &&
      start >= 0 &&
      Number.isFinite(seconds) &&
      seconds > 0 &&
      seconds <= 3600 &&
      Number.isFinite(fps) &&
      fps >= 1 &&
      fps <= 4 &&
      Number.isInteger(width) &&
      width >= 480 &&
      width <= 2560
    )
  ) {
    throw Error('请检查 start/seconds/fps/width');
  }

  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const analyzer = resolve(scriptDir, 'analyze_recording.mjs');
  const raw = runCommand(process.execPath, [
    analyzer,
    video,
    '--start',
    String(start),
    '--seconds',
    String(seconds),
    '--fps',
    String(fps),
    '--width',
    String(width),
    '--trajectories',
  ]);
  const trace = JSON.parse(raw);
  if (trace.schema !== 'jcc-recording/1' || !Array.isArray(trace.rounds)) {
    throw Error('analyze_recording 未返回 jcc-recording/1');
  }
  const wanted = values.stages
    ? new Set(
        values.stages
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean)
      )
    : null;

  const root = join(out, matchId);
  mkdirSync(root, { recursive: true });
  const manifest = {
    schema: 'jcc-round-pack/1',
    match_id: matchId,
    video: basename(video),
    source_video: video,
    source_sha256: await sha256File(video),
    start_s: start,
    seconds,
    fps,
    width,
    rounds: [],
    skipped: [],
  };

  const usedStageDirs = new Map();
  for (let i = 0; i < trace.rounds.length; i++) {
    const round = trace.rounds[i];
    if (wanted && round?.stage && !wanted.has(round.stage)) continue;
    if (!isPackableRound(round)) {
      manifest.skipped.push({
        stage: round?.stage ?? null,
        start_ms: round?.start_ms ?? null,
        reason: round?.unavailable || 'invalid_or_incomplete_trace',
      });
      continue;
    }
    const seenCount = (usedStageDirs.get(round.stage) || 0) + 1;
    usedStageDirs.set(round.stage, seenCount);
    const stageDirName = seenCount === 1 ? round.stage : `${round.stage}_${seenCount}`;
    const dir = join(root, stageDirName);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'trace.json'), JSON.stringify(round, null, 2) + '\n');

    const startMs = round.start_ms;
    const openingMs = Math.max(0, startMs - 300);
    const nextStartMs = trace.rounds.slice(i + 1).find((r) => Number.isSafeInteger(r?.start_ms))?.start_ms ?? null;
    const scoreProbe = findScoreboardTime(video, round.width, round.height, round, nextStartMs);
    const scoreMs = scoreProbe.time;

    extractFramePng(video, openingMs, width, join(dir, 'opening.png'));
    extractFramePng(video, scoreMs, width, join(dir, 'scoreboard.png'));

    writeFileSync(
      join(dir, 'review.json'),
      JSON.stringify(
        {
          schema: 'jcc-round-review/1',
          match_id: matchId,
          stage: round.stage,
          stage_dir: stageDirName,
          start_ms: startMs,
          opening_ms: openingMs,
          duration_ms: round.result?.duration_ms ?? round.duration_ms ?? null,
          score_time: scoreMs,
          scoreboard_found: scoreProbe.found,
          ...(scoreProbe.reason ? { scoreboard_note: scoreProbe.reason } : {}),
          opening_rule: 'opening_ms <= start_ms',
          labels_status: 'pending_manual_multimodal_review',
          unknown_notes: ['尚未进行人工多模态标注'],
        },
        null,
        2
      ) + '\n'
    );
    manifest.rounds.push({
      stage: round.stage,
      stage_dir: stageDirName,
      start_ms: startMs,
      opening_ms: openingMs,
      duration_ms: round.result?.duration_ms ?? round.duration_ms ?? null,
      score_time: scoreMs,
      scoreboard_found: scoreProbe.found,
      roster_count: round.roster.length,
      regular_frames: round.coverage?.regular_frames ?? null,
      dir: join(matchId, stageDirName),
      trace: join(matchId, stageDirName, 'trace.json'),
    });
  }
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.error(
    `已打包 ${manifest.rounds.length} 个有效回合（跳过 ${manifest.skipped.length} 个不可用回合）到 ${root}`
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
