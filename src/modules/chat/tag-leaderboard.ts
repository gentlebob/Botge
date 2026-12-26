/** @format */

const RANKS = ['🥇', '🥈', '🥉', '4.', '5.'] as const;

export const LEADERBOARD_SIZE: number = RANKS.length;

export function tagLeaderboard(
  top: readonly { readonly userId: string; readonly count: number }[],
  roast?: string
): string {
  if (top.length === 0) return 'Nobody tags me. Fine. I like the quiet.';

  const lines = top.map(
    ({ userId, count }, i) => `${RANKS[i]} <@${userId}> — ${count} ${count === 1 ? 'tag' : 'tags'}`
  );
  if (roast !== undefined) lines[0] += `\n*${roast}*`;
  return ['🚨 **People who cannot leave me alone** 🚨', ...lines].join('\n');
}
