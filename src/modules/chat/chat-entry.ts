/** @format */

/**
 * One chat message as the AI chat sees it, and how a channel's history of
 * them is rendered into the prompt.
 *
 * Authors are stored by user ID and rendered by username (`@handle`), which is
 * unique and rarely changes, so a rendered entry stays byte-identical and the
 * provider can keep reusing its prompt cache. Nicknames, which change any
 * time, are rendered separately in a participants list after the history.
 */

import type { LinkContent } from '../link-reader/link-reader.ts';

export type ChatUserRef = { readonly id: string; readonly handle: string };

export type ChatImage = {
  // Caption cache key: the URL without Discord's expiring signature.
  readonly key: string;
  // URL the image can be fetched from when the message was posted. Discord's may expire.
  readonly url: string;
  readonly animated: boolean;
  readonly spoiler: boolean;
  // Null until captioned (or when captioning is off or failed).
  readonly caption: string | null;
};

// A link preview, taken from the embed Discord generates for a posted link.
export type ChatLinkPreview = {
  readonly url: string | null;
  readonly site: string | null;
  readonly author: string | null;
  readonly title: string | null;
  readonly description: string | null;
};

export type ChatFile = {
  readonly kind: 'video' | 'audio' | 'file' | 'sticker';
  readonly name: string;
};

// What a Discord message turns into, before it gets its place in a channel's history.
export type ChatEntryDraft = {
  readonly messageId: string;
  readonly author: ChatUserRef;
  readonly replyToMessageId: string | null;
  readonly replyToHandle: string | null;
  readonly forwarded: boolean;
  readonly text: string;
  readonly mentions: readonly ChatUserRef[];
  readonly images: readonly ChatImage[];
  readonly links: readonly ChatLinkPreview[];
  // What the linked posts, videos and pages say. Absent when link reading is off.
  readonly linkContents?: readonly LinkContent[];
  readonly files: readonly ChatFile[];
  readonly postedAt: number;
};

export type ChatEntry = ChatEntryDraft & {
  // Per-channel sequence number, rendered as "#seq" so messages can refer to each other.
  readonly seq: number;
  // Seq of the replied-to message, when it was in the history at the time.
  readonly replyToSeq: number | null;
};

const INDENT = '    ' as const;
const MAX_PREVIEW_TITLE_LENGTH = 200;
const MAX_PREVIEW_DESCRIPTION_LENGTH = 300;
// Consecutive messages further apart than this get a "[… later]" line between them.
const TIME_GAP_MS = 60 * 60 * 1000;

/** Collapse whitespace and cut the text to `max` characters. */
export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

function renderPreview(preview: ChatLinkPreview): string {
  const parts = [
    preview.site,
    preview.author,
    preview.title !== null ? `"${clip(preview.title, MAX_PREVIEW_TITLE_LENGTH)}"` : null,
    preview.description !== null ? clip(preview.description, MAX_PREVIEW_DESCRIPTION_LENGTH) : null
  ].filter((part) => part !== null && part !== '');

  return `${INDENT}[link] ${parts.join(' | ')}`;
}

function renderContent({ kind, lines, media, unavailable }: LinkContent): string[] {
  return [
    ...(unavailable === true ? [`[${kind}] (unavailable)`] : lines),
    ...(media ?? []).flatMap(({ label, caption, before, after }) =>
      caption === undefined ?
        []
      : [
          `[${label}] ${before === undefined ? '' : `${before} — `}${caption}${after === undefined ? '' : ` | ${after}`}`
        ]
    )
  ].map((line) => `${INDENT}${line}`);
}

const normalizeUrl = (url: string): string => (URL.canParse(url) ? new URL(url).href : url);

function renderImage(image: ChatImage): string {
  const label = `${image.animated ? 'gif' : 'image'}${image.spoiler ? ', spoiler' : ''}`;
  return `${INDENT}[${label}] ${image.caption ?? '(no description)'}`;
}

/**
 * Render one entry:
 *
 * ```
 * #42 @alice ↪#41: lol that's my cat
 *     [link] YouTube | Some Channel | "Video title" | description…
 *     [x post] @alice (Alice): the post text
 *     [image] a cat sitting on a keyboard
 * ```
 *
 * @param firstSeq - Seq of the oldest entry in the history; replies to older
 *   (trimmed) messages are rendered by author instead.
 */
export function renderEntry(entry: ChatEntry, firstSeq: number): string {
  const reply =
    entry.replyToSeq !== null && entry.replyToSeq >= firstSeq ? ` ↪#${entry.replyToSeq}`
    : entry.replyToHandle !== null ? ` ↪@${entry.replyToHandle}`
    : '';
  const text = (entry.forwarded ? `[forwarded] ${entry.text}` : entry.text).replaceAll(
    '\n',
    `\n${INDENT}`
  );

  const contents = entry.linkContents ?? [];
  // A preview of a link that was read in full adds nothing.
  const read = new Set(
    contents.flatMap((c) => (c.unavailable === true ? [] : [normalizeUrl(c.url)]))
  );

  return [
    `#${entry.seq} @${entry.author.handle}${reply}: ${text}`.trimEnd(),
    ...entry.links
      .filter((link) => link.url === null || !read.has(normalizeUrl(link.url)))
      .map(renderPreview),
    ...contents.flatMap(renderContent),
    ...entry.images.map(renderImage),
    ...entry.files.map((file) => `${INDENT}[${file.kind}] ${file.name}`)
  ].join('\n');
}

function formatGap(ms: number): string {
  const hours = Math.floor(ms / (60 * 60 * 1000));
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/**
 * Render a channel's history, oldest first. Long pauses between messages are
 * marked so the model doesn't treat a day-old message as part of the current talk.
 */
export function renderHistory(entries: readonly ChatEntry[]): string {
  const firstSeq = entries[0]?.seq ?? 0;
  const lines: string[] = [];

  entries.forEach((entry, index) => {
    const gap = index > 0 ? entry.postedAt - entries[index - 1].postedAt : 0;
    if (gap >= TIME_GAP_MS) lines.push(`[${formatGap(gap)} later]`);
    lines.push(renderEntry(entry, firstSeq));
  });

  return lines.join('\n');
}

/**
 * List every handle in the history with the name to call that person by:
 *
 * ```
 * @bob_99 = Bobby
 * @botge = Botge (you)
 * ```
 *
 * @param nameOf - The person's current name, or undefined if unknown (the handle is used).
 */
export function renderParticipants(
  entries: readonly ChatEntry[],
  nameOf: (userId: string) => string | undefined
): string {
  // handle → user ID, in order of first appearance
  const handles = new Map<string, string>();
  for (const entry of entries)
    for (const user of [entry.author, ...entry.mentions])
      if (!handles.has(user.handle)) handles.set(user.handle, user.id);

  return [...handles]
    .map(([handle, userId]) => `@${handle} = ${nameOf(userId) ?? handle}`)
    .join('\n');
}
