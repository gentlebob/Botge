/** @format */

import type { LinkRead } from './link-reader.ts';
import { JSON_HEADERS, safeFetch } from './safe-url.ts';
import { metaTags } from './web.ts';

const IG_HOST = /^(?:www\.)?(?:instagram|oginstagram|kkinstagram|ddinstagram)\.com$/;
const POST_PATH = /^\/(?:[\w.]+\/)?(reels?|p|tv)\/([\w-]+)/;
const MIRROR = 'https://www.oginstagram.com';

/** The kind and code of an Instagram reel, photo post or IGTV link ("reel/DhFzCfHzr3e"). */
export function igRef(link: string): string | undefined {
  const { hostname, pathname } = new URL(link);
  const match = IG_HOST.test(hostname.toLowerCase()) ? POST_PATH.exec(pathname) : null;
  return match === null ? undefined : `${match[1] === 'reels' ? 'reel' : match[1]}/${match[2]}`;
}

/**
 * The author and the video or photo, from the og tags of the oginstagram mirror. Instagram
 * itself needs a login, and the mirror has no caption text.
 */
export async function readInstagram(ref: string, timeoutMs: number): Promise<LinkRead | undefined> {
  const { text } = await safeFetch(`${MIRROR}/${ref}/`, {
    timeoutMs,
    headers: { ...JSON_HEADERS, Accept: 'text/html' }
  });
  const tags = metaTags(text);
  const author = tags.get('og:title');
  const image = tags.get('og:image');
  const video = tags.get('og:video');
  if (author === undefined || (image === undefined && video === undefined)) return undefined;

  const label = ref.startsWith('p/') ? 'instagram image' : 'instagram video';
  return {
    lines: [`[instagram post] ${author}`],
    media:
      image === undefined ? [] : [{ label, url: image, ...(video === undefined ? {} : { video }) }]
  };
}
