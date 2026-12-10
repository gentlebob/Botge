/** @format */

import {
  escapeMarkdown,
  DiscordAPIError,
  RESTJSONErrorCodes,
  type OmitPartialGroupDMChannel,
  type Message,
  type PartialMessage
} from 'discord.js';

import type { RepostEntry } from '../../types.ts';
import { repostDetectionConfig } from '../../api/config/repost-detection-config.ts';
import type { RepostDatabase } from '../../database/repost-database.ts';
import { getLinkKey } from './link-key.ts';

const HOUR_MS = 3_600_000 as const;

/** How long a posted link counts as recent; 0 when repost detection is off. */
export const REPOST_WINDOW_MS: number =
  repostDetectionConfig.enabled ? repostDetectionConfig.windowHours * HOUR_MS : 0;

/**
 * Which channel + link a message is tracked under, or undefined if it isn't a
 * message with exactly one configured-site link in an active channel. Reposts are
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
 * The oldest earlier post of this link in the window whose message still
 * exists and still holds the same link. The database can be stale: edits and
 * deletes that happened while the bot was offline never arrive as events. Such
 * entries are dropped here and the next-oldest post is tried.
 */
export async function findLiveOriginal(
  repostDatabase: Readonly<RepostDatabase>,
  scopeKey: string,
  message: Readonly<OmitPartialGroupDMChannel<Message>>
): Promise<RepostEntry | undefined> {
  for (;;) {
    const original = repostDatabase.findOriginal(scopeKey, Date.now());
    if (original === undefined || original.messageId === message.id) return undefined;

    try {
      // Served from the message cache when possible, so usually no API call.
      const originalMessage = await message.channel.messages.fetch(original.messageId);
      if (getScopeKey(originalMessage, originalMessage.content) === scopeKey) return original;
    } catch (error) {
      if (!(error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage))
        throw error;
    }

    repostDatabase.untrack(original.messageId);
  }
}

/**
 * A random configured reply, followed by the reposter's all-time repost count.
 * Placeholders: \{link\} (the original message), \{author\} (its author's
 * display name), \{time\} (relative timestamp).
 */
export function formatRepostReply(
  original: Readonly<RepostEntry>,
  reposterId: string,
  repostCount: number
): string {
  if (!repostDetectionConfig.enabled) throw new Error('Repost detection is not enabled.');

  const { replies } = repostDetectionConfig;
  const template = replies[Math.floor(Math.random() * replies.length)];

  const reply = template
    .replaceAll('{link}', original.url)
    .replaceAll('{author}', escapeMarkdown(original.authorName))
    .replaceAll('{time}', `<t:${Math.floor(original.postedAt / 1000)}:R>`);

  return `${reply}\n<@${reposterId}> has reposted ${repostCount} ${repostCount === 1 ? 'time' : 'times'}`;
}
