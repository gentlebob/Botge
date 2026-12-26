/** @format */

import type { Platform } from '../../../../types.ts';

export function maxPlatformSize(platform: Platform): number {
  if (platform === 'bttv' || platform === 'twitch') return 3;

  return 4;
}

export function emoteSizeChange(url: string, size: number, platform: Platform): string {
  if (size >= 1 && size <= 4) {
    if (platform === 'sevenInSet' || platform === 'sevenNotInSet') {
      return url.replace('/2x', `/${size}x`);
    } else if (platform === 'bttv') {
      if (size < 4) return url.replace('/2x', `/${size}x`);
    } else if (platform === 'ffz') {
      if (size !== 3) return url.slice(0, -1) + `${size}`;
    } else {
      if (size < 4) return url.replace('/2.0', `/${size}.0`);
    }
  }

  return url;
}
