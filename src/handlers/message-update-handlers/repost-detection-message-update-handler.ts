/** @format */

import type { OmitPartialGroupDMChannel, Message } from 'discord.js';

import type { RepostDatabase } from '../../database/repost-database.ts';
import { getScopeKey, toRepostEntry } from '../../modules/repost-detection/repost-detection.ts';

/**
 * Keep the repost tracker in sync with edits: a message edited away from its
 * link is forgotten, and one edited to contain a tracked link starts being
 * tracked (without a repost reply). Embed-only updates, which Discord sends
 * when a link unfurls, leave the key unchanged and are ignored.
 */
export function repostDetectionMessageUpdateHandler(
  message: OmitPartialGroupDMChannel<Message>,
  repostDatabase: Readonly<RepostDatabase>
): void {
  const scopeKey = getScopeKey(message, message.content);
  if (scopeKey === repostDatabase.keyOf(message.id)) return;

  repostDatabase.untrack(message.id);
  if (scopeKey !== undefined && !message.author.bot)
    repostDatabase.track(scopeKey, toRepostEntry(message));
}
