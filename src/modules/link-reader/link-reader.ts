/** @format */

import { clip } from '../chat/chat-entry.ts';
import { igRef, readInstagram } from './instagram.ts';
import { readReddit, redditRef } from './reddit.ts';
import { isSafeUrl } from './safe-url.ts';
import { readWeb, webRef } from './web.ts';
import { readX, xStatusId } from './x.ts';
import { readYoutube, youtubeVideoId } from './youtube.ts';

export type LinkSite = 'x' | 'youtube' | 'reddit' | 'instagram' | 'web';

/**
 * An image a link shows. It renders under the link's lines once it has a caption. A video's
 * `url` is its poster, and `video` an mp4, or `storyboard` a YouTube storyboard
 * spec, to watch in its place when that works.
 */
export type LinkMedia = {
  readonly label: string;
  readonly url: string;
  readonly video?: string;
  readonly storyboard?: string;
  readonly before?: string;
  readonly after?: string;
  readonly caption?: string;
};

/** What a reader found: lines to show under a chat message (untrusted text) and images to caption. */
export type LinkRead = { readonly lines: readonly string[]; readonly media?: readonly LinkMedia[] };

export type LinkContent = LinkRead & {
  readonly kind: LinkSite;
  readonly url: string;
  // The site was recognised but none of its sources answered.
  readonly unavailable?: true;
};

const READERS = [
  { kind: 'x', ref: xStatusId, read: readX },
  { kind: 'youtube', ref: youtubeVideoId, read: readYoutube },
  { kind: 'reddit', ref: redditRef, read: readReddit },
  { kind: 'instagram', ref: igRef, read: readInstagram },
  { kind: 'web', ref: webRef, read: readWeb }
] as const;

const DEFAULT_TIMEOUT_MS = 6000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHED = 200;
const MAX_CHARS = 1200;

// Holds the promise, so a second read of a link in flight joins the first.
const cache = new Map<
  string,
  { readonly at: number; readonly result: Promise<LinkRead | undefined> }
>();

/** Drop the cache. For tests. */
export function clearLinkCache(): void {
  cache.clear();
}

async function cached(
  key: string,
  read: () => Promise<LinkRead | undefined>
): Promise<LinkRead | undefined> {
  const hit = cache.get(key);
  if (hit !== undefined && Date.now() - hit.at < CACHE_TTL_MS) return hit.result;

  const result = read();
  cache.set(key, { at: Date.now(), result });
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value ?? key);
  void result.then((found) => {
    if (found === undefined && cache.get(key)?.result === result) cache.delete(key);
  });
  return result;
}

function capLines(lines: readonly string[]): string[] {
  let left = MAX_CHARS;
  return lines.flatMap((line) => {
    if (left <= 0) return [];
    const cut = clip(line, left);
    left -= cut.length;
    return [cut];
  });
}

/**
 * Read an X post, YouTube video, Reddit post, Instagram post or web page. Never throws.
 *
 * @param sites - The kinds of link to read; default all.
 * @param timeoutMs - For each request, not the whole read.
 * @returns Undefined when the link is not one to read (site not allowed, unsafe, a file);
 *   `unavailable` when it is but could not be read. Cached for 10 minutes; failures are not.
 */
export async function readLink(
  url: string,
  {
    sites = READERS.map(({ kind }) => kind),
    timeoutMs = DEFAULT_TIMEOUT_MS
  }: { readonly sites?: readonly LinkSite[]; readonly timeoutMs?: number } = {}
): Promise<LinkContent | undefined> {
  if (!isSafeUrl(url)) return undefined;

  for (const { kind, ref, read } of READERS) {
    // The same post, video or page under any spelling of its URL has the same ref.
    const id = ref(url);
    if (id === undefined) continue;
    if (!sites.includes(kind)) return undefined;

    const result = await cached(`${kind}:${id}`, async () => read(id, timeoutMs));
    if (result === undefined) return { kind, url, lines: [], unavailable: true };
    if (result.lines.length === 0) return undefined;

    const { media = [] } = result;
    return { kind, url, lines: capLines(result.lines), ...(media.length > 0 ? { media } : {}) };
  }
  return undefined;
}
