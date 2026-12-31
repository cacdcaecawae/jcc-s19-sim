// Retain keyframe preroll. After seeking, zero is the requested instant.
// Discard positive PTS before fps can pad a delayed track with its first
// future image. Microseconds avoid losing the boundary on high-rate tracks.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { Vision } from '../web/vision.mjs';

export const readJson = (name) => JSON.parse(readFileSync(new URL('../' + name, import.meta.url)));

export function pixelsAt(file, time, width = 1440, height = -2) {
  if (!Number.isSafeInteger(time) || time < 0) throw Error('需要非负整数毫秒');
  const path = realpathSync(file);
  if (!statSync(path).isFile()) throw Error('需要本地文件');
  const data = execFileSync(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-protocol_whitelist',
      'file,pipe',
      '-ss',
      String(time / 1000),
      '-noaccurate_seek',
      '-noautorotate',
      '-i',
      path,
      '-map',
      '0:v:0',
      '-an',
      '-sn',
      '-dn',
      '-frames:v',
      '1',
      '-vf',
      'settb=AVTB,trim=end_pts=1,fps=1000:start_time=0:round=up,scale=' +
        width +
        ':' +
        height +
        ':flags=fast_bilinear',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ],
    { maxBuffer: 32 << 20 }
  );
  return data.length ? { width, height: data.length / (4 * width), data } : null;
}
export function openingAt(file, time) {
  const pixels = pixelsAt(file, time);
  return pixels && Vision.analyze(pixels, time, { labels: true, openingOnly: true });
}

// Fail closed for a missing, conflicting or ambiguous match/clip association.
export function groupsOf(clips, splits) {
  const groups = new Map(),
    sources = new Set(),
    ids = new Set(),
    files = new Set(),
    urls = new Set();
  for (const m of splits.matches) {
    if (
      !m.match_id ||
      ids.has(m.match_id) ||
      !m.source_id ||
      sources.has(m.source_id) ||
      (m.url && urls.has(m.url))
    )
      throw Error('原始对局重复或无来源');
    ids.add(m.match_id);
    sources.add(m.source_id);
    if (m.url) urls.add(m.url);
    if (new Set(m.rounds.map((r) => r.stage)).size !== m.rounds.length)
      throw Error('重复的原始对局回合 ' + m.match_id);
    for (const { clip, file, purpose } of m.clips) {
      const src = clips[clip];
      const offset = src?.offset_s * 1000;
      const end = src?.exclude_tail_ms ?? src?.seconds * 1000;
      if (
        !src ||
        src.source !== m.source_id ||
        src.file !== file ||
        !file ||
        /[/\\]/.test(file) ||
        files.has(file) ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(end) ||
        end <= 0 ||
        end > src.seconds * 1000 ||
        groups.has(clip) ||
        (src.negative_control && purpose === 'debug') ||
        (src.holdout && m.prediction_split === 'debug')
      )
        throw Error('切片来源冲突 ' + clip);
      files.add(file);
      groups.set(clip, {
        match: m.match_id,
        group: m.prediction_split,
        purpose,
        rounds: m.rounds,
        offset,
        end,
      });
    }
  }
  for (const clip of Object.keys(clips)) if (!groups.has(clip)) throw Error('无原始对局 ' + clip);
  return groups;
}

// An old, locally modified or incomplete reference table must not be
// reported as a clean benchmark just because the current generator is safe.
export function auditReferences(palette, groups, rounds) {
  if (!palette.sources?.length) throw Error('默认参考表缺少来源');
  const seen = new Set();
  for (const { match, clip, stage, time } of palette.sources) {
    const source = groups.get(clip);
    const samples = rounds.filter((r) => r.clip === clip && r.stage === stage);
    const rows = source?.rounds.filter((r) => r.clip === clip && r.stage === stage);
    if (
      source?.group !== 'debug' ||
      source.match !== match ||
      source.purpose !== 'debug' ||
      !/^[2-8]-[1-7]$/.test(stage) ||
      rows.length !== 1 ||
      rows[0].purpose !== 'debug' ||
      rows[0].has_post_match_info !== false ||
      samples.length !== 1 ||
      !Number.isSafeInteger(samples[0].start_ms) ||
      samples[0].start_ms >= source.end ||
      !Number.isSafeInteger(time) ||
      time < 0 ||
      time > samples[0].start_ms ||
      time < samples[0].start_ms - 1000 ||
      seen.has(clip + '/' + time)
    )
      throw Error('默认参考来源或时刻不合规 ' + clip + '/' + stage);
    seen.add(clip + '/' + time);
  }
  for (const row of [...palette.unit, ...palette.gear])
    if (!Number.isInteger(row.ref) || !palette.sources[row.ref]) throw Error('评测需要可追溯的默认调试特征');
}

// Known-source benchmarks only. Never select a lineup by filename. Even
// the in-library diagnostic discards future references from the same game.
// Compare on the original timeline across overlapping or adjacent clips.
export function referencesAt(palette, groups, clip, time, mode = 'library', stage) {
  const current = groups.get(clip);
  if (!current || !Number.isSafeInteger(time) || time < 0 || !['library', 'past', 'other'].includes(mode))
    throw Error('无效的参考评测范围');
  const accept = ({ ref }) => {
    const s = palette.sources[ref];
    if (s.match !== current.match) return true;
    if (mode === 'other') return false;
    const age = current.offset + time - (groups.get(s.clip).offset + s.time);
    if (mode === 'past') return age > 1000 && /^[2-8]-[1-7]$/.test(stage) && s.stage < stage;
    return age >= 0;
  };
  return { ...palette, unit: palette.unit.filter(accept), gear: palette.gear.filter(accept) };
}
