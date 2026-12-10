/** @format */

import { escapeMarkdown, type Message, type PartialMessage } from 'discord.js';

import { repostDetectionConfig } from '../../api/config/repost-detection-config.ts';
import { getLinkKey } from './link-key.ts';
import { RepostTracker, type RepostEntry } from './repost-tracker.ts';

const HOUR_MS = 3_600_000 as const;

export const repostTracker: RepostTracker = new RepostTracker(
  repostDetectionConfig.enabled ? repostDetectionConfig.windowHours * HOUR_MS : 0
);

/**
 * Which channel + link a message is tracked under, or undefined if it isn't a
 * link-only message from a configured site in an active channel. Reposts are
 * only detected within the same channel.
 */
export function getScopeKey(
  message: Readonly<Pick<Message | PartialMessage, 'guildId' | 'channelId'>>,
  content: string
): string | undefined {
  if (!repostDetectionConfig.enabled || message.guildId === null) return undefined;
  if (!repostDetectionConfig.activeChatChannels.includes(message.channelId)) return undefined;

  const linkKey = getLinkKey(content, repostDetectionConfig.sites);
  if (linkKey === undefined) return undefined;

  return `${message.channelId}:${linkKey}`;
}

export function toRepostEntry(message: Readonly<Message>): RepostEntry {
  return {
    messageId: message.id,
    url: message.url,
    authorName: message.member?.displayName ?? message.author.displayName,
    postedAt: message.createdTimestamp
  };
}

/**
 * A random configured reply. Placeholders: \{link\} (the original message),
 * \{author\} (its author's display name), \{time\} (relative timestamp).
 */
export function formatRepostReply(original: Readonly<RepostEntry>): string {
  if (!repostDetectionConfig.enabled) throw new Error('Repost detection is not enabled.');

  const { replies } = repostDetectionConfig;
  const template = replies[Math.floor(Math.random() * replies.length)];

  return template
    .replaceAll('{link}', original.url)
    .replaceAll('{author}', escapeMarkdown(original.authorName))
    .replaceAll('{time}', `<t:${Math.floor(original.postedAt / 1000)}:R>`);
}
