/** @format */

import type { OmitPartialGroupDMChannel, Message } from 'discord.js';

import type { RepostDatabase } from '../../database/repost-database.ts';
import {
  getScopeKey,
  toRepostEntry,
  findLiveOriginal,
  formatRepostReply
} from '../../modules/repost-detection/repost-detection.ts';

/**
 * Track messages with exactly one configured-site link and call out links already posted within the
 * window, linking to the earliest post.
 *
 * @returns Whether a repost reply was sent.
 */
export async function repostDetectionMessageCreateHandler(
  message: OmitPartialGroupDMChannel<Message>,
  repostDatabase: Readonly<RepostDatabase>
): Promise<boolean> {
  const scopeKey = getScopeKey(message, message.content);
  if (scopeKey === undefined) return false;

  // Tracked before the lookup, so it is recorded even if checking the original fails.
  repostDatabase.track(scopeKey, toRepostEntry(message));
  const original = await findLiveOriginal(repostDatabase, scopeKey, message);
  if (original === undefined || message.guildId === null) return false;

  const repostCount = repostDatabase.incrementRepostCount(message.guildId, message.author.id);
  await message.reply({
    // The mention shows the reposter's tag; allowedMentions keeps it from pinging.
    content: formatRepostReply(original, message.author.id, repostCount),
    allowedMentions: { parse: [], repliedUser: false }
  });
  return true;
}
