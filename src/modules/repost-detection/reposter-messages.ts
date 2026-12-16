/** @format */

import type { ReposterCount } from '../../types.ts';

export const TOP_REPOSTERS_LIMIT = 5 as const;

const MEDALS: readonly string[] = ['🥇', '🥈', '🥉'];

// A user mention as Discord writes it: <@id>, or <@!id> from older clients.
const USER_MENTION_REGEX = /^<@!?(\d+)>$/;

/** The user ID in a user mention, or undefined if the text isn't exactly one. */
export function parseUserMention(text: string): string | undefined {
  return USER_MENTION_REGEX.exec(text.trim())?.[1];
}

function times(count: number): string {
  return `${count} ${count === 1 ? 'time' : 'times'}`;
}

export function formatReposterCount(userId: string, count: number): string {
  if (count === 0) return `<@${userId}> has never reposted. Suspiciously original.`;

  return `<@${userId}> has reposted ${times(count)}.`;
}

export function formatTopReposters(reposters: readonly ReposterCount[]): string {
  if (reposters.length === 0)
    return 'Nobody has reposted anything yet. Truly a server of original thinkers. For now.';

  const lines = reposters.map(
    ({ userId, count }, index) =>
      `${MEDALS[index] ?? `${index + 1}.`} <@${userId}> — ${count} ${count === 1 ? 'repost' : 'reposts'}`
  );

  return ['🏆 **Hall of Shame: Top Reposters** 🏆', '', ...lines].join('\n');
}
