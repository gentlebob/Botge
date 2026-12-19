/** @format */

import type { DeepReadonly } from 'ts-essentials';

import { clip } from '../chat/chat-entry.ts';
import type { LinkRead } from './link-reader.ts';
import { fetchJson, firstOf, safeFetch } from './safe-url.ts';

const VIDEO_ID = /^[\w-]{11}$/;
const WATCH_PLAYER = /ytInitialPlayerResponse\s*=\s*(\{.+?\});\s*(?:var\s|<\/script>)/s;
const NEXT_TOKEN =
  /"continuationCommand":\{"token":"([^"]+)","request":"CONTINUATION_REQUEST_TYPE_WATCH_NEXT"/;
const CLIENT_VERSION = /"(?:INNERTUBE_CLIENT_VERSION|clientVersion)":"([\d.]+)"/;
const CHAPTER = /^(?:\d+:)?\d{1,2}:\d{2}\s+\S/;
const MAX_CHAPTERS = 12;
const MAX_COMMENTS = 5;
const URL_TEXT = /https?:\/\/\S+/g;
const PROMO_LABEL = /[►▶]?\s*[\w .&+@/]{1,30}:\s*(?=[►▶]|$)/g;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36';

type Player = DeepReadonly<{
  videoDetails?: { title?: string; author?: string; shortDescription?: string };
  storyboards?: { playerStoryboardSpecRenderer?: { spec?: string } };
}>;
type Watched = { readonly lines: string[]; readonly storyboard?: string };
type Comment = DeepReadonly<{
  properties?: { content?: { content?: string }; replyLevel?: number };
  author?: { displayName?: string };
}>;

/** The video ID of a youtube.com watch, shorts, live or embed link, or a youtu.be link. */
export function youtubeVideoId(link: string): string | undefined {
  const { hostname, pathname, searchParams } = new URL(link);
  const host = hostname.toLowerCase().replace(/^(?:www|m|music)\./, '');
  const id =
    host === 'youtu.be' ? pathname.split('/')[1]
    : host === 'youtube.com' ?
      pathname === '/watch' ? searchParams.get('v')
      : /^\/(?:shorts|live|embed)\//.test(pathname) ? pathname.split('/')[2]
      : undefined
    : undefined;

  return id !== undefined && id !== null && VIDEO_ID.test(id) ? id : undefined;
}

async function topComments(html: string, timeoutMs: number): Promise<string[]> {
  const token = NEXT_TOKEN.exec(html)?.[1];
  if (token === undefined) return [];

  const { text } = await safeFetch('https://www.youtube.com/youtubei/v1/next', {
    timeoutMs,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: CLIENT_VERSION.exec(html)?.[1] ?? '2.20240101.00.00',
          hl: 'en'
        }
      },
      continuation: token
    })
  });

  const { frameworkUpdates } = JSON.parse(text) as DeepReadonly<{
    frameworkUpdates?: {
      entityBatchUpdate?: { mutations?: { payload?: { commentEntityPayload?: Comment } }[] };
    };
  }>;
  return (frameworkUpdates?.entityBatchUpdate?.mutations ?? [])
    .flatMap(({ payload }) => payload?.commentEntityPayload ?? [])
    .filter(
      ({ properties }) => properties?.replyLevel === 0 && properties.content?.content !== undefined
    )
    .slice(0, MAX_COMMENTS)
    .map(
      ({ properties, author }) =>
        `[youtube comment] ${author?.displayName ?? 'unknown'}: ${clip(properties?.content?.content ?? '', 200)}`
    );
}

async function fromWatchPage(id: string, timeoutMs: number): Promise<Watched | undefined> {
  const { text: html } = await safeFetch(`https://www.youtube.com/watch?v=${id}`, {
    timeoutMs,
    // SOCS skips the EU consent redirect, which would replace the watch page.
    headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9', 'Cookie': 'SOCS=CAI' }
  });
  const player = WATCH_PLAYER.exec(html)?.[1];
  const parsed = player === undefined ? undefined : (JSON.parse(player) as Player);
  const details = parsed?.videoDetails;
  const storyboard = parsed?.storyboards?.playerStoryboardSpecRenderer?.spec;
  if (details?.title === undefined) return undefined;

  const description = (details.shortDescription ?? '').split('\n').map((line) => line.trim());
  const chapters = description.filter((line) => CHAPTER.test(line)).slice(0, MAX_CHAPTERS);
  const about = clip(
    description
      .filter((line) => !CHAPTER.test(line))
      .flatMap((line) => {
        const text = line.replaceAll(URL_TEXT, '').replaceAll(PROMO_LABEL, '').trim();
        return text === '' || /^[^\w]*$/.test(text) ? [] : [text];
      })
      .join(' '),
    500
  );
  const comments = await firstOf('youtube comments', async () => topComments(html, timeoutMs));

  const lines = [
    `[youtube] ${details.title} — ${details.author ?? 'unknown'}${about === '' ? '' : ` | ${about}`}`,
    ...(chapters.length === 0 ? [] : [`[youtube chapters] ${chapters.join('; ')}`]),
    ...(comments ?? [])
  ];
  return { lines, ...(storyboard === undefined ? {} : { storyboard }) };
}

async function fromOembed(id: string, timeoutMs: number): Promise<Watched | undefined> {
  const watch = encodeURIComponent(`https://www.youtube.com/watch?v=${id}`);
  const { title, author_name: author } = await fetchJson<{ title?: string; author_name?: string }>(
    `https://www.youtube.com/oembed?url=${watch}&format=json`,
    timeoutMs
  );
  return title === undefined ? undefined : (
      { lines: [`[youtube] ${title} — ${author ?? 'unknown'}`] }
    );
}

/**
 * Title, channel, description, chapters and top comments from the watch page; only title and
 * channel from oEmbed if the page is unreadable. The thumbnail comes with it, to be captioned, and the storyboard spec to watch the video by.
 */
export async function readYoutube(id: string, timeoutMs: number): Promise<LinkRead | undefined> {
  const found = await firstOf(
    `youtube ${id}`,
    async () => fromWatchPage(id, timeoutMs),
    async () => fromOembed(id, timeoutMs)
  );
  const thumbnail = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  return found === undefined ? undefined : (
      {
        lines: found.lines,
        media: [
          {
            label: found.storyboard === undefined ? 'youtube thumbnail' : 'youtube video',
            url: thumbnail,
            ...(found.storyboard === undefined ? {} : { storyboard: found.storyboard })
          }
        ]
      }
    );
}
