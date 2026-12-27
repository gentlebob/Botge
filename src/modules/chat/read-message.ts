/** @format */

import { EmbedType, type Message } from 'discord.js';

import { readLink, type LinkMedia } from '../link-reader/link-reader.ts';
import { watch } from '../link-reader/video.ts';
import { contentSource, draftFromMessage, embeddableUrls } from './message-to-entry.ts';

const MAX_LINKS = 2;
const MAX_PICTURES = 6;
const READ_TIMEOUT_MS = 6000;
const WATCH_TIMEOUT_MS = 15_000;

type Media = Partial<Pick<LinkMedia, 'url' | 'video' | 'storyboard'>>;

/** Everything a message shows: its text, what its links say, and pictures, with videos as frames. */
export async function readMessage(
  message: Readonly<Message>
): Promise<{ readonly text: string; readonly pictures: readonly string[] }> {
  const source = contentSource(message);
  const { text, links, images, files } = draftFromMessage(message, Infinity);
  const embeds = source.embeds.map(({ data }) => data);
  const gifs = embeds.filter(({ type }) => type === EmbedType.GIFV);

  const urls = embeddableUrls(source.content).filter((url) => !gifs.some((gif) => gif.url === url));
  const read = await Promise.all(
    urls.slice(0, MAX_LINKS).map(async (url) => readLink(url, { timeoutMs: READ_TIMEOUT_MS }))
  );
  const linked = read.flatMap((link) => link?.media ?? []);
  const attached = [...source.attachments.values()];

  const media: readonly Media[] = [
    ...attached
      .filter(({ contentType }) => /^(?:video\/|image\/gif)/.test(contentType ?? ''))
      .map(({ url, contentType }) => ({
        video: url,
        ...(contentType === 'image/gif' ? { url } : {})
      })),
    ...gifs.map(({ thumbnail, video }) => ({
      ...(thumbnail === undefined ? {} : { url: thumbnail.proxy_url ?? thumbnail.url }),
      ...(video?.url === undefined ? {} : { video: video.url })
    })),
    ...linked,
    // A link's own pictures replace the ones in its preview.
    ...images.filter(
      ({ animated, url }) =>
        !animated && (linked.length === 0 || attached.some((file) => file.url === url))
    )
  ];
  const pictures = await Promise.all(
    media
      .slice(0, MAX_PICTURES)
      .map(async (item) => (await watch(item, WATCH_TIMEOUT_MS)) ?? item.url)
  );

  return {
    text: [
      text,
      ...links.flatMap(({ author, title, description }) => [author, title, description]),
      ...read.flatMap((link) =>
        link?.unavailable === true ? ['[this link could not be opened]'] : (link?.lines ?? [])
      ),
      ...files.map(({ kind, name }) => `[${kind}: ${name}]`)
    ]
      .filter(Boolean)
      .join('\n'),
    pictures: pictures.filter((picture) => picture !== undefined)
  };
}
