/** @format */

import {
  EmbedType,
  MessageFlags,
  MessageReferenceType,
  type APIEmbed,
  type APIEmbedImage,
  type Message
} from 'discord.js';

import type {
  ChatEntryDraft,
  ChatFile,
  ChatImage,
  ChatLinkPreview,
  ChatUserRef
} from './chat-entry.ts';
import { withoutSource } from './source-line.ts';

// Hosts serving Discord attachments. The same file is reachable on both, and
// every URL carries a signature (ex/is/hm) that expires after about a day,
// plus resize options on the media host.
const DISCORD_CDN_HOSTS: ReadonlySet<string> = new Set([
  'cdn.discordapp.com',
  'media.discordapp.net'
]);

// Links to these never get an embed, so there's no point waiting for one.
const NO_EMBED_HOSTS: ReadonlySet<string> = new Set([
  'discord.com',
  'www.discord.com',
  'ptb.discord.com',
  'canary.discord.com',
  'discordapp.com',
  'discord.gg'
]);

// "<https://…>" suppresses the embed of that link.
const URL_PATTERN = /(<)?(https?:\/\/[^\s<>]+)(>)?/g;
const TRAILING_PUNCTUATION = /[.,:;!?'")\]|*_~]+$/;

/**
 * Key a cached image caption by. A Discord attachment is keyed by its path
 * alone, so a link re-sent after its signature expired still hits the cache.
 */
export function imageCacheKey(url: string): string {
  if (!URL.canParse(url)) return url;

  const parsed = new URL(url);
  parsed.hash = '';
  if (DISCORD_CDN_HOSTS.has(parsed.hostname)) return `discord-cdn:${parsed.pathname}`;

  return parsed.href;
}

/**
 * Distinct links in the message text that Discord is expected to embed.
 */
export function embeddableUrls(content: string): readonly string[] {
  const urls = new Set<string>();

  for (const match of content.matchAll(URL_PATTERN)) {
    if (match[1] === '<' && match[3] === '>') continue;

    const url = match[2].replace(TRAILING_PUNCTUATION, '');
    if (!URL.canParse(url) || NO_EMBED_HOSTS.has(new URL(url).hostname)) continue;
    urls.add(url);
  }

  return [...urls];
}

export type MentionLookup = {
  readonly user: (id: string) => string | undefined;
  readonly role: (id: string) => string | undefined;
  readonly channel: (id: string) => string | undefined;
};

/**
 * Replace Discord's markup with readable text: user, role and channel mentions
 * by name, custom emotes by name (their IDs are noise to the model, and cost a
 * token per digit) and timestamps as dates.
 */
export function normalizeContent(content: string, lookup: MentionLookup): string {
  return content
    .replace(/<@!?(\d+)>/g, (_, id: string) => `@${lookup.user(id) ?? 'unknown-user'}`)
    .replace(/<@&(\d+)>/g, (_, id: string) => `@${lookup.role(id) ?? 'unknown-role'}`)
    .replace(/<#(\d+)>/g, (_, id: string) => `#${lookup.channel(id) ?? 'unknown-channel'}`)
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
    .replace(/<t:(-?\d+)(?::[tTdDfFsSR])?>/g, (_, seconds: string) =>
      new Date(Number(seconds) * 1000).toISOString().replace(/:\d\d\.\d{3}Z$/, 'Z')
    )
    .trim();
}

export type AttachmentLike = {
  readonly url: string;
  readonly name: string;
  readonly contentType: string | null;
  readonly spoiler: boolean;
};

/**
 * Split attachments into images (to caption) and other files (named only).
 */
export function fromAttachments(attachments: readonly AttachmentLike[]): {
  readonly images: readonly ChatImage[];
  readonly files: readonly ChatFile[];
} {
  const images: ChatImage[] = [];
  const files: ChatFile[] = [];

  for (const { url, name, contentType, spoiler } of attachments) {
    const type = contentType ?? '';
    if (type.startsWith('image/'))
      images.push({
        key: imageCacheKey(url),
        url,
        animated: type === 'image/gif',
        spoiler,
        caption: null
      });
    else
      files.push({
        kind:
          type.startsWith('video/') ? 'video'
          : type.startsWith('audio/') ? 'audio'
          : 'file',
        name
      });
  }

  return { images, files };
}

function embedImage(asset: APIEmbedImage | undefined, animated: boolean): ChatImage | undefined {
  if (asset?.url === undefined) return undefined;

  return {
    key: imageCacheKey(asset.url),
    // Discord's proxy serves it even where the original blocks hotlinking.
    url: asset.proxy_url ?? asset.url,
    animated,
    spoiler: false,
    caption: null
  };
}

/**
 * Link previews and images out of the embeds Discord generated for posted links.
 */
export function fromEmbeds(embeds: readonly APIEmbed[]): {
  readonly links: readonly ChatLinkPreview[];
  readonly images: readonly ChatImage[];
} {
  const links: ChatLinkPreview[] = [];
  const images: ChatImage[] = [];

  for (const embed of embeds) {
    // A linked image or gif (Tenor, Giphy, …): its preview is the picture itself.
    if (embed.type === EmbedType.Image || embed.type === EmbedType.GIFV) {
      const image = embedImage(embed.thumbnail ?? embed.image, embed.type === EmbedType.GIFV);
      if (image !== undefined) images.push(image);
      continue;
    }

    const preview: ChatLinkPreview = {
      url: embed.url ?? null,
      site: embed.provider?.name ?? null,
      author: embed.author?.name ?? null,
      title: embed.title ?? null,
      description: embed.description ?? null
    };
    // A post with several pictures comes as several embeds of the same link;
    // only the first has the text.
    const duplicate = links.some(
      (link) => link.url === preview.url && preview.title === null && preview.description === null
    );
    if (!duplicate && (preview.title !== null || preview.description !== null)) links.push(preview);

    // The large image of a post (a tweet's photo etc.), not an article's thumbnail.
    const image = embedImage(embed.image, false);
    if (image !== undefined) images.push(image);
  }

  return { links, images };
}

function uniqueByKey(images: readonly ChatImage[]): readonly ChatImage[] {
  return images.filter(
    (image, index) => images.findIndex((other) => other.key === image.key) === index
  );
}

type MessageContentSource = Pick<
  Message,
  'content' | 'attachments' | 'embeds' | 'mentions' | 'stickers' | 'flags'
>;

function isForward(message: Readonly<Message>): boolean {
  return message.reference?.type === MessageReferenceType.Forward;
}

// A forwarded message's own content is empty; what was forwarded is in its snapshot.
export function contentSource(message: Readonly<Message>): MessageContentSource {
  const snapshot = isForward(message) ? message.messageSnapshots.first() : undefined;
  return snapshot ?? message;
}

/**
 * Number of embeds to expect on the message: one per embeddable link.
 */
export function expectedEmbedCount(message: Readonly<Message>): number {
  const source = contentSource(message);
  if (source.flags.has(MessageFlags.SuppressEmbeds)) return 0;

  return embeddableUrls(source.content).length;
}

export function embedCount(message: Readonly<Message>): number {
  return contentSource(message).embeds.length;
}

/**
 * Turn a Discord message into a history entry, with its link previews as they
 * are now and its images not yet captioned.
 */
export function draftFromMessage(message: Readonly<Message>, maxImages: number): ChatEntryDraft {
  const source = contentSource(message);
  const { mentions } = source;

  const text = normalizeContent(withoutSource(source.content), {
    user: (id) => mentions.users.get(id)?.username,
    role: (id) => mentions.roles.get(id)?.name,
    channel: (id) => {
      const channel = mentions.channels.get(id);
      return channel !== undefined && 'name' in channel ? (channel.name ?? undefined) : undefined;
    }
  });

  const attachments = fromAttachments([...source.attachments.values()]);
  const embeds = fromEmbeds(source.embeds.map((embed) => embed.data));
  const stickers: readonly ChatFile[] = source.stickers.map((sticker) => ({
    kind: 'sticker',
    name: sticker.name
  }));
  const mentionRefs: readonly ChatUserRef[] = mentions.users.map((user) => ({
    id: user.id,
    handle: user.username
  }));

  const forwarded = isForward(message);
  return {
    messageId: message.id,
    author: { id: message.author.id, handle: message.author.username },
    replyToMessageId: forwarded ? null : (message.reference?.messageId ?? null),
    replyToHandle: forwarded ? null : (message.mentions.repliedUser?.username ?? null),
    forwarded,
    text,
    mentions: mentionRefs,
    images: uniqueByKey([...attachments.images, ...embeds.images]).slice(0, maxImages),
    links: embeds.links,
    files: [...attachments.files, ...stickers],
    postedAt: message.createdTimestamp
  };
}
