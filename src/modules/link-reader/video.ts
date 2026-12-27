/** @format */

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { TMP_DIR } from '../../directory-paths.ts';
import type { LinkMedia } from './link-reader.ts';
import { safeFetchBytes } from './safe-url.ts';

const run = promisify(execFile);
const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
const FFMPEG_TIMEOUT_MS = 15_000;
const MAX_WATCHES = 2;
const FRAMES = 6;
const MIN_FRAME_WIDTH = 160;
const SEEK_OVER_SECONDS = 40;

export type StoryboardFrame = { readonly sheetUrl: string; readonly crop: string };

/**
 * Where six evenly spread frames of a YouTube video sit in its storyboard sheets: the sheet's
 * URL and an ffmpeg crop. The spec is "base|level|level...", a level
 * "width#height#frames#columns#rows#intervalMs#name#sigh". Takes the first level at least
 * 160 px wide, or the largest.
 */
export function storyboardFrames(spec: string): StoryboardFrame[] | undefined {
  const [base, ...levels] = spec.split('|');
  const sizes = levels.map((level) => level.split('#'));
  const found = sizes.findIndex(([width]) => Number(width) >= MIN_FRAME_WIDTH);
  const index = found === -1 ? sizes.length - 1 : found;
  const [width = 0, height = 0, total = 0, columns = 0, rows = 0, , name = '', sigh] = (
    sizes[index] ?? []
  ).map((field, i) => (i < 5 ? Number(field) : field)) as [
    number?,
    number?,
    number?,
    number?,
    number?,
    unknown?,
    string?,
    string?
  ];
  if (!(total > 0) || !(columns > 0) || !(rows > 0) || sigh === undefined) return undefined;

  return Array.from({ length: FRAMES }, (_, i) => {
    const frame = Math.floor(((i + 0.5) * total) / FRAMES);
    const perSheet = columns * rows;
    const slot = frame % perSheet;
    const sheet = base
      .replace('$L', String(index))
      .replace('$N', name.replace('$M', String(Math.floor(frame / perSheet))));
    return {
      sheetUrl: `${sheet}&sigh=${encodeURIComponent(sigh)}`,
      crop: `crop=${width}:${height}:${(slot % columns) * width}:${Math.floor(slot / columns) * height}`
    };
  });
}

// One probe per process: without ffmpeg no video is worth downloading.
let ffmpegFound: Promise<boolean> | undefined = undefined;
const hasFfmpeg = async (): Promise<boolean> =>
  (ffmpegFound ??= run('ffmpeg', ['-version'], { timeout: FFMPEG_TIMEOUT_MS }).then(
    () => true,
    (error: unknown) => {
      console.log(`🎞️ ffmpeg missing: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  ));

let active = 0;
const waiting: (() => void)[] = [];
// Each watch holds up to 30 MB, a temp file and an ffmpeg process.
async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (active < MAX_WATCHES) active++;
  else
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
  try {
    return await task();
  } finally {
    // A waiter inherits this slot.
    const next = waiting.shift();
    if (next === undefined) active--;
    else next();
  }
}

// Runs ffmpeg in a temp folder that is always deleted. `prepare` writes the inputs there and
// returns the arguments up to the output file, given the milliseconds left of `timeoutMs`,
// which bounds the whole call. Never throws.
async function grid(
  label: string,
  timeoutMs: number,
  prepare: (dir: string, left: () => number) => Promise<readonly string[]>
): Promise<string | undefined> {
  const deadline = Date.now() + timeoutMs;
  // Never 0: execFile and fetch read that as "no timeout".
  const left = (): number => Math.max(1, deadline - Date.now());
  let dir: string | undefined = undefined;
  try {
    if (!(await hasFfmpeg())) return undefined;

    // The Node permission model (node.config.json) allows writes under data/ only.
    await mkdir(TMP_DIR, { recursive: true });
    dir = await mkdtemp(join(TMP_DIR, 'video-'));
    const tmp = dir;
    return await limited(async () => {
      const out = join(tmp, 'grid.jpg');
      const args = await prepare(tmp, left);
      await run('ffmpeg', ['-v', 'error', '-y', ...args, '-frames:v', '1', '-q:v', '4', out], {
        timeout: Math.min(left(), FFMPEG_TIMEOUT_MS)
      });
      return `data:image/jpeg;base64,${(await readFile(out)).toString('base64')}`;
    });
  } catch (error) {
    console.log(`🎞️ video ${label}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  } finally {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
}

const tiled = (inputs: readonly string[], filters: readonly string[]): readonly string[] => [
  ...inputs,
  '-filter_complex',
  `${filters.map((filter, i) => `[${i}:v]${filter},scale=320:-2[f${i}]`).join(';')};${filters.map((_, i) => `[f${i}]`).join('')}concat=n=${FRAMES}:v=1:a=0,tile=3x2`
];

/**
 * Six frames spread over an mp4, tiled 3x2 into one JPEG data URL for a vision model. Undefined
 * when ffmpeg is missing or fails, the video is over 30 MB, or the download runs out of time.
 *
 * @param timeoutMs - Bounds the download, the probe and ffmpeg together.
 */
export async function watchVideo(url: string, timeoutMs: number): Promise<string | undefined> {
  return grid(url, timeoutMs, async (dir, left) => {
    const { bytes } = await safeFetchBytes(url, {
      timeoutMs: left(),
      maxBytes: MAX_VIDEO_BYTES + 1
    });
    if (bytes.length > MAX_VIDEO_BYTES) throw new Error(`Video over ${MAX_VIDEO_BYTES} bytes`);

    const video = join(dir, 'video.mp4');
    await writeFile(video, bytes);
    const probe = await run(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'packet=pts_time:format=duration,start_time',
        '-of',
        'json',
        video
      ],
      { timeout: Math.min(left(), FFMPEG_TIMEOUT_MS), maxBuffer: 16 * 1024 * 1024 }
    );
    const { format, packets = [] } = JSON.parse(probe.stdout) as {
      readonly format?: { readonly duration?: string; readonly start_time?: string };
      readonly packets?: readonly { readonly pts_time?: string }[];
    };
    const seconds = Number(format?.duration);
    if (!(seconds > 0)) throw new Error(`No duration: ${format?.duration}`);

    const start = Number(format?.start_time ?? 0);
    const times = packets.map(({ pts_time: pts }) => Number(pts) - start).sort((a, b) => a - b);
    const slot = (time: number): number => (time * FRAMES) / seconds + 0.5;
    const picks = Array.from({ length: FRAMES }, (_, n) =>
      times.findLast((time) => Math.floor(slot(time) + 1e-6) <= n)
    ).filter((time) => time !== undefined);
    const tie =
      !Number.isInteger(seconds * 1000)
      && times.some((time) => Math.abs(slot(time) - Math.round(slot(time))) < 1e-5);
    if (
      seconds <= SEEK_OVER_SECONDS
      || tie
      || picks.length < FRAMES
      || picks.at(-1) === times.at(-1)
    )
      return ['-i', video, '-vf', `fps=${FRAMES}/${seconds},scale=320:-2,tile=3x2`];

    return tiled(
      picks.flatMap((time) => [
        '-threads',
        '1',
        '-ss',
        Math.max(0, time - 0.0005).toFixed(6),
        '-i',
        video
      ]),
      picks.map(() => 'trim=end_frame=1')
    );
  });
}

/** The same grid from a YouTube storyboard spec, which needs no video download. */
export async function watchStoryboard(
  spec: string,
  timeoutMs: number
): Promise<string | undefined> {
  return grid('storyboard', timeoutMs, async (dir, left) => {
    const frames = storyboardFrames(spec);
    if (frames === undefined) throw new Error(`Unreadable storyboard: ${spec.slice(0, 80)}`);

    const sheets = [...new Set(frames.map(({ sheetUrl }) => sheetUrl))];
    const files = await Promise.all(
      sheets.map(async (sheetUrl, i) => {
        const file = join(dir, `sheet${i}.jpg`);
        await writeFile(file, (await safeFetchBytes(sheetUrl, { timeoutMs: left() })).bytes);
        return file;
      })
    );
    const inputs = frames.flatMap(({ sheetUrl }) => ['-i', files[sheets.indexOf(sheetUrl)] ?? '']);
    return tiled(
      inputs,
      frames.map(({ crop }) => crop)
    );
  });
}

/** The grid of a media item's video or storyboard; undefined when it has neither or it fails. */
export async function watch(
  { video, storyboard }: Readonly<Partial<LinkMedia>>,
  timeoutMs: number
): Promise<string | undefined> {
  if (video !== undefined) return watchVideo(video, timeoutMs);
  return storyboard === undefined ? undefined : watchStoryboard(storyboard, timeoutMs);
}
