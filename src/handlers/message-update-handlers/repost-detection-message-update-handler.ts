/** @format */

import type { OmitPartialGroupDMChannel, Message } from 'discord.js';

import {
  repostTracker,
  getScopeKey,
  toRepostEntry
} from '../../modules/repost-detection/repost-detection.ts';

/**
 * Keep the repost tracker in sync with edits: a message edited away from its
 * link is forgotten, and one edited into a link-only message starts being
 * tracked (without a repost reply). Embed-only updates, which Discord sends
 * when a link unfurls, leave the key unchanged and are ignored.
 */
export function repostDetectionMessageUpdateHandler(
  message: OmitPartialGroupDMChannel<Message>
): void {
  const scopeKey = getScopeKey(message, message.content);
  if (scopeKey === repostTracker.keyOf(message.id)) return;

  repostTracker.untrack(message.id);
  if (scopeKey !== undefined && !message.author.bot)
    repostTracker.track(scopeKey, toRepostEntry(message));
}
