/** @format */

import type { DeepReadonly } from 'ts-essentials';

import { clip } from '../chat/chat-entry.ts';
import type { LinkMedia, LinkRead } from './link-reader.ts';
import { fetchJson, firstOf, safeFetch } from './safe-url.ts';

const X_HOSTS: ReadonlySet<string> = new Set([
  'x.com',
  'twitter.com',
  'mobile.twitter.com',
  'fxtwitter.com',
  'vxtwitter.com',
  'fixupx.com',
  'fixvx.com'
]);
const STATUS_PATH = /^\/(?:i\/(?:web\/)?|\w+\/)status(?:es)?\/(\d+)/;
const MAX_REPLIES = 5;
const MAX_MEDIA = 2;
const MAX_VIDEO_CAPTIONS = 300;

// FxTwitter's shape; VxTwitter's is converted to it.
type Media = DeepReadonly<{
  type?: string | undefined;
  altText?: string | undefined;
  url?: string | undefined;
  thumbnail_url?: string | undefined;
  duration?: number | undefined;
  captions?: { language?: string; url?: string }[] | undefined;
  formats?: { url?: string; container?: string; bitrate?: number }[] | undefined;
}>;

// The grid frames are 320px wide, so the smallest mp4 is enough; the top-level url can be 4K.
function smallestMp4(item: Media): string | undefined {
  let best: { readonly url?: string; readonly bitrate?: number } | undefined = undefined;
  for (const format of item.formats ?? [])
    if (format.container === 'mp4' && (format.bitrate ?? 0) < (best?.bitrate ?? Infinity))
      best = format;
  return best?.url ?? item.url;
}
type Post = DeepReadonly<{
  text?: string | undefined;
  likes?: number | undefined;
  author?: { screen_name?: string | undefined; name?: string | undefined };
  media?: { all?: Media[] | undefined };
  quote?: Post | undefined;
}>;
type VxPost = DeepReadonly<{
  text?: string;
  user_name?: string;
  user_screen_name?: string;
  media_extended?: Media[];
  qrt?: VxPost | null;
}>;

/** The tweet ID of an X/Twitter status link (also on the fx/vx/fixup mirrors). */
export function xStatusId(link: string): string | undefined {
  const { hostname, pathname } = new URL(link);
  return X_HOSTS.has(hostname.toLowerCase().replace(/^www\./, '')) ?
      STATUS_PATH.exec(pathname)?.[1]
    : undefined;
}

function describe(post: Post, max: number): string {
  const media = (post.media?.all ?? []).map(
    ({ type = 'media', altText }) => `${type}${altText === undefined ? '' : `: ${altText}`}`
  );
  return clip(`${post.text ?? ''}${media.length > 0 ? ` [${media.join(', ')}]` : ''}`, max);
}

const clock = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

// The speech of a WebVTT file, without cue timings, IDs, markup and repeated lines.
function spokenText(vtt: string): string {
  const spoken = vtt
    .split(/\r?\n/)
    .filter((line) => line !== '' && !line.includes('-->') && !/^(?:WEBVTT|\d+$)/.test(line))
    .map((line) => line.replace(/<[^>]+>/g, '').trim());
  return clip(spoken.filter((line, i) => line !== spoken[i - 1]).join(' '), MAX_VIDEO_CAPTIONS);
}

/** Up to two photos or video thumbnails, with a video's length and its caption track as text. */
async function mediaOf(posts: readonly Post[], timeoutMs: number): Promise<LinkMedia[]> {
  const items = posts
    .flatMap((post) => post.media?.all ?? [])
    .filter((item) => (item.type === 'photo' ? item.url : item.thumbnail_url) !== undefined)
    .slice(0, MAX_MEDIA);

  return Promise.all(
    items.map(async (item) => {
      if (item.type === 'photo') {
        // The original of a photo can be 8000 px wide; "large" is plenty to describe.
        const photo = new URL(item.url ?? '');
        if (photo.hostname === 'pbs.twimg.com') photo.searchParams.set('name', 'large');
        return { label: 'x image', url: photo.href };
      }

      const track = item.captions?.find(({ language }) => language?.startsWith('en') === true);
      const url = track?.url ?? item.captions?.[0]?.url;
      const spoken =
        url === undefined ? undefined : (
          await firstOf(
            `x captions ${url}`,
            async () => spokenText((await safeFetch(url, { timeoutMs })).text) || undefined
          )
        );
      const video = smallestMp4(item);
      return {
        label: 'x video',
        url: item.thumbnail_url ?? '',
        ...(video === undefined ? {} : { video }),
        before: item.type === 'gif' ? 'gif' : clock(item.duration ?? 0),
        ...(spoken === undefined ? {} : { after: `captions: ${spoken}` })
      };
    })
  );
}

const handle = (post: Post): string => post.author?.screen_name ?? 'unknown';

function fromVx(post: VxPost): Post {
  return {
    text: post.text,
    author: { screen_name: post.user_screen_name, name: post.user_name },
    media: {
      all: post.media_extended?.map((item) =>
        item.type === 'image' ? { ...item, type: 'photo' } : item
      )
    },
    quote: post.qrt === null || post.qrt === undefined ? undefined : fromVx(post.qrt)
  };
}

/**
 * The post, its quoted post and its top replies, with photos, video thumbnails and the start of
 * a video's captions. FxTwitter's conversation endpoint first, then its status endpoint (post
 * only), then VxTwitter.
 */
export async function readX(id: string, timeoutMs: number): Promise<LinkRead | undefined> {
  const read = async (
    post?: Post,
    replies: readonly Post[] = []
  ): Promise<LinkRead | undefined> => {
    if (typeof post?.text !== 'string') return undefined;

    const { quote, author } = post;
    const top = replies
      .filter((reply) => typeof reply.text === 'string')
      .toSorted((a, b) => (b.likes ?? 0) - (a.likes ?? 0))
      .slice(0, MAX_REPLIES);
    return {
      lines: [
        `[x post] @${handle(post)}${author?.name === undefined ? '' : ` (${author.name})`}: ${describe(post, 600)}`,
        ...(quote === undefined ? [] : [`[x quote] @${handle(quote)}: ${describe(quote, 300)}`]),
        ...top.map((reply) => `[x reply] @${handle(reply)}: ${describe(reply, 200)}`)
      ],
      media: await mediaOf(quote === undefined ? [post] : [post, quote], timeoutMs)
    };
  };
  const fx = async (path: string): Promise<LinkRead | undefined> => {
    const { status, replies } = await fetchJson<DeepReadonly<{ status?: Post; replies?: Post[] }>>(
      `https://api.fxtwitter.com/2/${path}/${id}?captions=true`,
      timeoutMs
    );
    return read(status, replies);
  };

  return firstOf(
    `x ${id}`,
    async () => fx('conversation'),
    async () => fx('status'),
    async () =>
      read(fromVx(await fetchJson<VxPost>(`https://api.vxtwitter.com/i/status/${id}`, timeoutMs)))
  );
}
