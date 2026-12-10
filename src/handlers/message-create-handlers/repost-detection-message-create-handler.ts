/** @format */

import type { OmitPartialGroupDMChannel, Message } from 'discord.js';

import {
  repostTracker,
  getScopeKey,
  toRepostEntry,
  formatRepostReply
} from '../../modules/repost-detection/repost-detection.ts';

/**
 * Track link-only messages and call out links already posted within the
 * window, linking to the earliest post.
 *
 * @returns Whether a repost reply was sent.
 */
export async function repostDetectionMessageCreateHandler(
  message: OmitPartialGroupDMChannel<Message>
): Promise<boolean> {
  const scopeKey = getScopeKey(message, message.content);
  if (scopeKey === undefined) return false;

  const original = repostTracker.findOriginal(scopeKey, Date.now());
  repostTracker.track(scopeKey, toRepostEntry(message));
  if (original === undefined || original.messageId === message.id) return false;

  await message.reply({
    content: formatRepostReply(original),
    allowedMentions: { parse: [], repliedUser: false }
  });
  return true;
}
