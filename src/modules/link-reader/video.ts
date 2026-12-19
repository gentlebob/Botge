/** @format */

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { LinkMedia } from './link-reader.ts';
import { safeFetchBytes } from './safe-url.ts';

const run = promisify(execFile);
const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
const FFMPEG_TIMEOUT_MS = 15_000;
const MAX_WATCHES = 2;
const FRAMES = 6;
const MIN_FRAME_WIDTH = 160;

export const VIDEO_PROMPT =
  'This image is a contact sheet of one video, read left to right, top to bottom. Describe the video itself in one or two plain sentences, for a chat member who cannot watch it: what happens, and any on-screen text exactly. Never mention frames, grids, panels or numbering, and use no lists.';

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
  const [width = 0, height = 0, total = 0, columns = 0, rows = 0, , name = '', sigh] = (sizes[index] ?? []).map(
    (field, i) => (i < 5 ? Number(field) : field)
  ) as [number?, number?, number?, number?, number?, unknown?, string?, string?];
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

    dir = await mkdtemp(join(tmpdir(), 'botge-video-'));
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

/**
 * Six frames spread over an mp4, tiled 3x2 into one JPEG data URL for a vision model. Undefined
 * when ffmpeg is missing or fails, the video is over 30 MB, or the download runs out of time.
 *
 * @param timeoutMs - Bounds the download, the probe and ffmpeg together.
 */
export async function watchVideo(url: string, timeoutMs: number): Promise<string | undefined> {
  return grid(url, timeoutMs, async (dir, left) => {
    const { bytes } = await safeFetchBytes(url, { timeoutMs: left(), maxBytes: MAX_VIDEO_BYTES + 1 });
    if (bytes.length > MAX_VIDEO_BYTES) throw new Error(`Video over ${MAX_VIDEO_BYTES} bytes`);

    const video = join(dir, 'video.mp4');
    await writeFile(video, bytes);
    const probe = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video], {
      timeout: Math.min(left(), FFMPEG_TIMEOUT_MS)
    });
    const seconds = Number(probe.stdout);
    if (!(seconds > 0)) throw new Error(`No duration: ${probe.stdout.trim()}`);

    return ['-i', video, '-vf', `fps=${FRAMES}/${seconds},scale=320:-2,tile=3x2`];
  });
}

/** The same grid from a YouTube storyboard spec, which needs no video download. */
export async function watchStoryboard(spec: string, timeoutMs: number): Promise<string | undefined> {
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
    const cropped = frames.map(({ crop }, i) => `[${i}:v]${crop},scale=320:-2[f${i}]`);
    const joined = frames.map((_, i) => `[f${i}]`).join('');
    return [...inputs, '-filter_complex', `${cropped.join(';')};${joined}concat=n=${FRAMES}:v=1:a=0,tile=3x2`];
  });
}

/** The grid of a media item's video or storyboard; undefined when it has neither or it fails. */
export async function watch(
  { video, storyboard }: Readonly<LinkMedia>,
  timeoutMs: number
): Promise<string | undefined> {
  if (video !== undefined) return watchVideo(video, timeoutMs);
  return storyboard === undefined ? undefined : watchStoryboard(storyboard, timeoutMs);
}
