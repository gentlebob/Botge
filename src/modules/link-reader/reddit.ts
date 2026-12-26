/** @format */

import type { DeepReadonly } from 'ts-essentials';

import { clip } from '../chat/chat-entry.ts';
import type { LinkMedia, LinkRead } from './link-reader.ts';
import { fetchJson, firstOf, JSON_HEADERS } from './safe-url.ts';

const REDDIT_HOST = /^(?:(?:www|old|new|np|m)\.)?reddit\.com$/;
const POST_PATH = /^\/(?:(?:r|u|user)\/[\w-]+\/)?comments\/(\w+)/;
const SHARE_PATH = /^\/(?:r|u|user)\/[\w-]+\/s\/\w+\/?$/;
const MAX_COMMENTS = 3;
const IMAGE_URL = /^https?:\/\/i\.redd\.it\/|\.(?:jpe?g|png|webp|gif)(?:\?|$)/i;
const GIF_URL = /\.gif(?:\?|$)/i;
const ARCHIVE = 'https://arctic-shift.photon-reddit.com/api';

type Post = {
  title?: string;
  author?: string;
  subreddit?: string;
  selftext?: string;
  url?: string;
  secure_media?: { reddit_video?: { fallback_url?: string } };
  preview?: { images?: { source?: { url?: string } }[] };
};
type Comments = DeepReadonly<{
  data?: { data?: { author?: string; body?: string; score?: number } }[];
}>;

/**
 * What names a Reddit post in a link: its ID, or for a /s/ share link (whose ID only Reddit
 * knows) the share path, which starts with "/".
 */
export function redditRef(link: string): string | undefined {
  const { hostname, pathname } = new URL(link);
  const host = hostname.toLowerCase();
  if (host === 'redd.it') return /^\/(\w+)/.exec(pathname)?.[1];
  if (!REDDIT_HOST.test(host)) return undefined;
  return POST_PATH.exec(pathname)?.[1] ?? (SHARE_PATH.test(pathname) ? pathname : undefined);
}

const line = (subreddit: string | undefined, author: string | undefined, title: string): string =>
  `[reddit post] r/${subreddit ?? 'unknown'} u/${author ?? 'unknown'}: ${title}`;

// Reddit answers a share link with a redirect to the post; the archive knows older ones.
async function resolveShare(path: string, timeoutMs: number): Promise<string | undefined> {
  const idOf = (location: string): string | undefined =>
    POST_PATH.exec(new URL(location, 'https://www.reddit.com').pathname)?.[1];

  return firstOf(
    `reddit ${path}`,
    async () => {
      const response = await fetch(`https://www.reddit.com${path}`, {
        method: 'HEAD',
        redirect: 'manual',
        headers: JSON_HEADERS,
        signal: AbortSignal.timeout(timeoutMs)
      });
      return idOf(response.headers.get('location') ?? '');
    },
    async () => {
      const { data } = await fetchJson<{ data?: { resolved_path?: string }[] }>(
        `${ARCHIVE}/short_links?paths=${encodeURIComponent(path)}`,
        timeoutMs
      );
      return idOf(data?.[0]?.resolved_path ?? '');
    }
  );
}

async function topComments(id: string, timeoutMs: number): Promise<string[]> {
  const url = `${ARCHIVE}/comments/tree?link_id=t3_${id}&limit=50`;
  // The archive answers 422 "Timeout" on a cold query and succeeds on a retry.
  const { data = [] } = await fetchJson<Comments>(url, timeoutMs).catch(async (error: unknown) => {
    if (!(error instanceof Error) || !error.message.startsWith('HTTP 422')) throw error;
    return fetchJson<Comments>(url, timeoutMs);
  });

  return data
    .map((comment) => comment.data)
    .filter((c) => typeof c?.body === 'string' && !/^\[(?:removed|deleted)\]$/.test(c.body))
    .toSorted((a, b) => (b?.score ?? 0) - (a?.score ?? 0))
    .slice(0, MAX_COMMENTS)
    .map((c) => `[reddit comment] u/${c?.author ?? 'unknown'}: ${clip(c?.body ?? '', 300)}`);
}

// The archive's fields cannot be listed for these, so the request takes whole posts.
function mediaOf({ url, secure_media: hosted, preview }: Post): LinkMedia[] {
  if (url !== undefined && IMAGE_URL.test(url)) {
    return [{ label: 'reddit image', url, ...(GIF_URL.test(url) ? { video: url } : {}) }];
  }

  // fallback_url is a plain mp4 without sound; the audio and the adaptive streams are separate.
  const video = hosted?.reddit_video?.fallback_url;
  const poster = preview?.images?.[0]?.source?.url;
  return video === undefined || poster === undefined ?
      []
    : [{ label: 'reddit video', url: poster.replaceAll('&amp;', '&'), video }];
}

async function fromArchive(id: string, timeoutMs: number): Promise<LinkRead | undefined> {
  const posts = fetchJson<{ data?: Post[] }>(`${ARCHIVE}/posts/ids?ids=${id}`, timeoutMs);
  const comments = firstOf(`reddit comments ${id}`, async () => topComments(id, timeoutMs));
  const { data } = await posts;
  const post = data?.[0];
  if (post?.title === undefined) return undefined;

  const text = clip(post.selftext ?? '', 500);
  return {
    lines: [
      `${line(post.subreddit, post.author, post.title)}${text === '' ? '' : ` — ${text}`}`,
      ...((await comments) ?? [])
    ],
    media: mediaOf(post)
  };
}

// The archive runs days behind, so a fresh post is often missing: oEmbed has only the title.
async function fromOembed(id: string, timeoutMs: number): Promise<LinkRead | undefined> {
  const post = encodeURIComponent(`https://www.reddit.com/r/all/comments/${id}/`);
  const {
    title,
    author_name: author,
    html
  } = await fetchJson<{ title?: string; author_name?: string; html?: string }>(
    `https://www.reddit.com/oembed?url=${post}`,
    timeoutMs
  );
  if (title === undefined) return undefined;

  const subreddit = /reddit\.com\/r\/(\w+)\/"/.exec(html ?? '')?.[1];
  return { lines: [`${line(subreddit, author, title)} (comments unavailable)`] };
}

/**
 * The post and its top comments, from the Arctic Shift archive (Reddit blocks anonymous
 * reads); only title and author from oEmbed if the archive lacks the post.
 */
export async function readReddit(ref: string, timeoutMs: number): Promise<LinkRead | undefined> {
  const id = ref.startsWith('/') ? await resolveShare(ref, timeoutMs) : ref;
  if (id === undefined) return undefined;

  return firstOf(
    `reddit ${id}`,
    async () => fromArchive(id, timeoutMs),
    async () => fromOembed(id, timeoutMs)
  );
}
