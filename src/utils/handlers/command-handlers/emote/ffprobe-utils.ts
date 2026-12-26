/** @format */

import { execFile, type ExecException } from 'node:child_process';

export const DEFAULT_FRAME_COUNT = 1 as const;

export async function probe(
  filename: string,
  countFrames: boolean
): Promise<readonly [number, number, number] | undefined> {
  const input =
    filename.startsWith('http://') || filename.startsWith('https://') ?
      `cache:${filename}`
    : filename;

  return new Promise((resolve) => {
    execFile(
      'ffprobe',
      [
        ...['-v', 'error', '-select_streams', 'v:0', ...(countFrames ? ['-count_frames'] : [])],
        ...['-show_entries', 'stream=width,height,nb_read_frames', '-of', 'default=nw=1', input]
      ],
      (error: ExecException | null, stdout) => {
        const values = new Map(
          stdout.split('\n').map((line) => line.trim().split('=') as [string, string])
        );
        const width = Number(values.get('width'));
        const height = Number(values.get('height'));
        const frameCount = parseFloat(values.get('nb_read_frames') ?? '') || DEFAULT_FRAME_COUNT;

        resolve(error || !width || !height ? undefined : [width, height, frameCount]);
      }
    );
  });
}
