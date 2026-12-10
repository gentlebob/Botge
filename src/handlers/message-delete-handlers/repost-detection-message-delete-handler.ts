/** @format */

import { repostTracker } from '../../modules/repost-detection/repost-detection.ts';

/** Forget deleted messages so a repost never links to a deleted original. */
export function repostDetectionMessageDeleteHandler(messageIds: Iterable<string>): void {
  for (const messageId of messageIds) repostTracker.untrack(messageId);
}
