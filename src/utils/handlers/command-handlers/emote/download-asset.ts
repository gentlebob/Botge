/** @format */

import { join, basename } from 'node:path';
import fetch from 'node-fetch';
import { writeFile } from 'node:fs/promises';

import type { CachedUrl } from '../../../../api/cached-url.ts';
import type { AssetInfo, DownloadedAsset } from '../../../../types.ts';
import { safeFetchBytes } from '../../../../modules/link-reader/safe-url.ts';
import { DEFAULT_FRAME_COUNT, probe } from './ffprobe-utils.ts';

const MAX_ASSET_BYTES = 100 * 1024 * 1024;

export async function downloadAsset(
  outdir: string,
  asset: AssetInfo | string,
  i: number,
  cachedUrl: Readonly<CachedUrl>
): Promise<DownloadedAsset | undefined> {
  if (typeof asset === 'object') {
    const { animated, url } = asset;

    const [localUrl, ok] = cachedUrl.get(url);
    let filename = localUrl;
    if (!ok) {
      console.log('url not cached: ' + url);
      const response = await fetch(url);
      const buffer: Readonly<Buffer> = Buffer.from(await response.arrayBuffer());
      filename = join(outdir, `${i}_${basename(url)}`);
      await writeFile(filename, buffer);
    }

    let { width, height } = asset;
    let frameCount = animated ? asset.frameCount : DEFAULT_FRAME_COUNT;

    if (width === undefined || height === undefined || frameCount === undefined) {
      const probed = await probe(filename, frameCount === undefined);
      if (probed === undefined) return undefined;

      if (width === undefined || height === undefined) [width, height] = probed;
      frameCount ??= probed[2];
    }

    return {
      filename: filename,
      width: width,
      height: height,
      frameCount: frameCount,
      animated: frameCount !== DEFAULT_FRAME_COUNT
    };
  }

  const { bytes } = await safeFetchBytes(asset, {
    timeoutMs: 60_000,
    maxBytes: MAX_ASSET_BYTES + 1
  });
  if (bytes.length > MAX_ASSET_BYTES) throw new Error(`Asset over ${MAX_ASSET_BYTES} bytes`);
  const format = asset.includes('png') ? 'png' : 'gif'; // ? webp?
  const filename = join(outdir, `${i}_${i}.${format}`);
  await writeFile(filename, bytes);

  const probed = await probe(filename, true);
  if (probed === undefined) return undefined;
  const [width, height, frameCount] = probed;

  return {
    filename: filename,
    width: width,
    height: height,
    frameCount: frameCount,
    animated: frameCount !== DEFAULT_FRAME_COUNT
  };
}
