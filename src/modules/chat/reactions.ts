/** @format */

const MAX_DISCORD_MESSAGE_LENGTH = 2000;

const lastReactionTime = new Map<string, number>();
const warnedGuilds = new Set<string>();

// Custom emoji name and id, as pairs because Map parameters cannot be readonly.
type EmojiIds = readonly (readonly [name: string, id: string])[];

type GuildEmojis = readonly {
  readonly id: string;
  readonly name: string | null;
  readonly animated?: boolean | null;
}[];

const bare = (emoji: string): string => emoji.replaceAll('️', '');

/**
 * Configured custom emoji names → ids in this guild (exact name first, then case-insensitive).
 * Discord only lets the bot react with emoji uploaded to the guild, so missing names are
 * dropped and logged once per guild.
 */
export function customEmojiIds(
  guildId: string,
  names: readonly string[],
  emojis: readonly { readonly id: string; readonly name: string | null }[]
): [string, string][] {
  const ids: [string, string][] = [];
  const missing: string[] = [];
  for (const name of names) {
    const found =
      emojis.find((emoji) => emoji.name === name)
      ?? emojis.find((emoji) => emoji.name?.toLowerCase() === name.toLowerCase());
    if (found === undefined) missing.push(name);
    else ids.push([name, found.id]);
  }

  if (missing.length > 0 && !warnedGuilds.has(guildId)) {
    warnedGuilds.add(guildId);
    console.warn(`⚠️  Guild ${guildId} has no custom emoji named: ${missing.join(', ')}`);
  }
  return ids;
}

/** Prompt list: the guild emoji as `:name:` first (preferred), then the standard emoji. */
export function allowedReactions(standard: readonly string[], guildEmojis: EmojiIds): string[] {
  return [...guildEmojis.map(([name]) => `:${name}:`), ...standard];
}

/**
 * Map a model suggestion to what `message.react` takes: a unicode emoji or a custom emoji id.
 * Anything outside the allowed list gives undefined.
 */
export function resolveReaction(
  suggestion: unknown,
  standard: readonly string[],
  guildEmojis: EmojiIds
): string | undefined {
  if (typeof suggestion !== 'string') return undefined;

  const text = suggestion.trim();
  const name = /^:?([^:\s]+):?$/.exec(text)?.[1] ?? '';
  return (
    standard.find((emoji) => bare(emoji) === bare(text))
    ?? guildEmojis.find(([key]) => key === name)?.[1]
    ?? guildEmojis.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1]
  );
}

/** Turn `:name:` into the guild's emoji; when there is none, drop it or keep the text. */
export function renderEmojis(
  text: string,
  emojis: GuildEmojis,
  unknown: 'drop' | 'keep' = 'drop'
): string {
  return text
    .replace(/<a?:\w+:\d+>|(?<!\w):([a-z]\w+):(?!\w)/gi, (all, name?: string) => {
      if (name === undefined) return all;
      const found = emojis.find((emoji) => emoji.name === name);
      if (found === undefined) return unknown === 'keep' ? all : '';
      return `<${found.animated === true ? 'a' : ''}:${name}:${found.id}>`;
    })
    .trim();
}

/**
 * A command's answer as Discord takes it: emoji rendered, and cut to the message limit without
 * leaving half an emoji. Unknown names stay, as the answer may be quoting them.
 */
export function renderAnswer(text: string, emojis: GuildEmojis): string {
  const rendered = renderEmojis(text, emojis, 'keep');
  if (rendered.length <= MAX_DISCORD_MESSAGE_LENGTH) return rendered;

  const cut = rendered.slice(0, MAX_DISCORD_MESSAGE_LENGTH - 5);
  return `${cut.replace(/<a?(?::\w*){0,2}$/, '')} ...`;
}

/** Whether the channel's reaction cooldown has passed and the chance roll succeeds. */
export function canReact(
  channelId: string,
  now: number,
  cooldownSeconds: number,
  chance: number,
  random: () => number = Math.random
): boolean {
  const last = lastReactionTime.get(channelId) ?? -Infinity;
  return (now - last) / 1000 >= cooldownSeconds && random() < chance;
}

export function markReacted(channelId: string, now: number): void {
  lastReactionTime.set(channelId, now);
}

/** Whether an LLM request failed with HTTP 429, such as a provider usage limit. */
export function isRateLimited(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'status' in error && error.status === 429;
}
