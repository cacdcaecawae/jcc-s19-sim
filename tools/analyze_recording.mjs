#!/usr/bin/env node
// Run the same measurements as the browser on decoded, local video frames.
// Only explicitly supplied local regular files are read. Never decodes audio.
import { spawn, execFileSync } from 'node:child_process';
import { statSync, realpathSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { Vision } from '../web/vision.mjs';
import { pixelsAt } from './opening_frames.mjs';

const usage =
  'node tools/analyze_recording.mjs VIDEO [--start 0] [--seconds 180] [--fps 3] [--width 1440] [--frames | --trajectories]\n' +
  '[--dump-crops out/DIR] [--candidates FILE.json] [--item-templates FILE.json]\n' +
  '这三个可选参数会启用轨迹模式。裁图清单和本地模型回复使用 opening-candidates/1。\n' +
  '--trajectories 导出逐回合轨迹和血量百分比。默认每秒 2 帧，最多读取 1 小时，支持每秒 1 到 4 帧。';
async function main() {
  const { positionals, values: args } = parseArgs({
    allowPositionals: true,
    options: {
      start: { type: 'string' },
      seconds: { type: 'string' },
      fps: { type: 'string' },
      width: { type: 'string' },
      frames: { type: 'boolean' },
      trajectories: { type: 'boolean' },
      'dump-crops': { type: 'string' },
      candidates: { type: 'string' },
      'item-templates': { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (args.help) {
    console.log(usage);
    return;
  }
  const dump = args['dump-crops'],
    candidates = args.candidates,
    templates = args['item-templates'];
  if ([dump, candidates, templates].some((v) => v === '')) throw Error(usage);
  if (dump || candidates || templates) args.trajectories = true;
  if (positionals.length !== 1 || (args.trajectories && args.frames)) throw Error(usage);
  const path = realpathSync(positionals[0]);
  if (!statSync(path).isFile()) throw Error('需要本地文件');
  const start = Number(args.start ?? 0),
    fps = Number(args.fps ?? (args.trajectories ? 2 : 3)),
    seconds = Number(args.seconds ?? (args.trajectories ? 3600 : 180)),
    width = Number(args.width ?? 1440);
  if (args.trajectories && !(fps >= 1 && fps <= 4)) throw Error('轨迹采样率只支持每秒 1 到 4 次');
  if (
    !Number.isFinite(start) ||
    start < 0 ||
    !(fps >= 1 && fps <= 12) ||
    !(seconds > 0 && seconds <= 3600) ||
    !Number.isInteger(width) ||
    width < 480 ||
    width > 2560
  )
    throw Error('请检查起点、时长 (0–3600 秒)、采样率 (1–12) 和宽度 (480–2560)');
  const source = ['-v', 'error', '-protocol_whitelist', 'file,pipe'];
  // Keep decoded preroll so the FPS filter has the last frame at or before
  // the requested time. Accurate -ss alone discards it and returns the next
  // frame, shifting both detected boundaries early by up to a source frame.
  const seek = (seconds) => ['-ss', String(seconds), '-noaccurate_seek'];
  const probe = JSON.parse(
    execFileSync(
      'ffprobe',
      [...source, '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', path],
      { encoding: 'utf8' }
    )
  );
  const stream = probe.streams[0];
  if (!stream || !stream.width || !stream.height) throw Error('未找到可读视频画面');
  const height = Math.round((width * stream.height) / stream.width / 2) * 2;
  if (height > 2560 || height < 120) throw Error('请使用横屏录像或截图');
  const pixels = (time) => pixelsAt(path, time, width, height);
  const exchange =
    dump || candidates
      ? (await import('./opening_candidates.mjs')).openingExchange({ dump, candidates, pixels })
      : null;
  const gear = templates
    ? (await import('./item_templates.mjs')).validateItems(JSON.parse(readFileSync(templates, 'utf8')))
    : [];
  const child = spawn(
    'ffmpeg',
    [
      ...source,
      '-nostdin',
      ...seek(start),
      '-noautorotate',
      '-i',
      path,
      '-t',
      String(seconds),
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
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code));
  });
  const data = Buffer.alloc(width * height * 4),
    frames = [];
  let filled = 0;
  for await (const chunk of child.stdout) {
    let pos = 0;
    while (pos < chunk.length) {
      const n = chunk.copy(data, filled, pos, Math.min(chunk.length, pos + data.length - filled));
      pos += n;
      filled += n;
      if (filled === data.length) {
        const time = Math.round(1000 * (start + frames.length / fps));
        frames.push(Vision.analyze({ width, height, data }, time));
        filled = 0;
      }
    }
  }
  if ((await done) || filled || !frames.length) throw Error('没有读到完整视频帧，请检查起点和 FFmpeg');
  const rounds = Vision.rounds(frames);
  const read = (time, hints = []) => {
    const image = pixels(time);
    if (!image) return null;
    const frame = Vision.analyze(image, time);
    if (hints.length) frame.fills = hints.map((hint) => Vision.trackedFill(image, hint));
    return frame;
  };
  const extra_samples = await Vision.refineScores(frames, rounds, read);
  if (args.trajectories) {
    const { extractRecording } = await import('./round_extraction.mjs');
    const readOpening = (time) => {
      if (time < Math.round(start * 1000)) return null;
      const image = pixels(time);
      return image && Vision.analyze(image, time, { labels: true, openingOnly: true });
    };
    const recording = await extractRecording(frames, rounds, fps, read, {
      readOpening,
      gear,
      onOpening: exchange?.onOpening,
      includeCandidates: !!exchange,
    });
    exchange?.finish();
    console.log(JSON.stringify(recording));
    return;
  }
  const result = {
    schema: 'jcc-vision/1',
    file: basename(path),
    width,
    height,
    start_ms: Math.round(start * 1000),
    fps,
    samples: frames.length,
    extra_samples,
    rounds,
  };
  if (args.frames) result.frames = frames;
  console.log(JSON.stringify(result));
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
