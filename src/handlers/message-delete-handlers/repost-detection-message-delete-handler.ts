/** @format */

import type { RepostDatabase } from '../../database/repost-database.ts';

/** Forget deleted messages so a repost never links to a deleted original. */
export function repostDetectionMessageDeleteHandler(
  messageIds: Iterable<string>,
  repostDatabase: Readonly<RepostDatabase>
): void {
  for (const messageId of messageIds) repostDatabase.untrack(messageId);
}
