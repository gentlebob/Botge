/** @format */

import type { ChatDatabase } from '../../database/chat-database.ts';
import type { LlmChatTagLeaderboardSettings } from '../../types.ts';
import { logError } from '../../utils/public/log-error.ts';
import { renderHistory } from './chat-entry.ts';
import type { ChatHistory } from './chat-history.ts';

export type Roast = (userId: string, channelId: string, history: string) => Promise<string>;
type Tagger = { readonly userId: string; readonly count: number };

const RANKS = ['🥇', '🥈', '🥉', '4.', '5.'] as const;
const ROAST_MESSAGES = 60;
const MAX_ROAST_LENGTH = 200;

export function renderLeaderboard(top: readonly Tagger[], roast?: string): string {
  if (top.length === 0) return 'Nobody tags me. Fine. I like the quiet.';

  const lines = top.map(
    ({ userId, count }, i) => `${RANKS[i]} <@${userId}> — ${count} ${count === 1 ? 'tag' : 'tags'}`
  );
  if (roast !== undefined) lines[0] += `\n*${roast.slice(0, MAX_ROAST_LENGTH)}*`;
  return ['🚨 **People who cannot leave me alone** 🚨', ...lines].join('\n');
}

export class TagLeaderboard {
  readonly #database: Readonly<ChatDatabase>;
  readonly #history: Readonly<ChatHistory>;
  readonly #settings: LlmChatTagLeaderboardSettings | undefined;
  readonly #roast: Roast | undefined;
  readonly #shownAt = new Map<string, number>();
  readonly #roasts = new Map<
    string,
    { readonly key: string; readonly text: Promise<string | undefined> }
  >();

  public constructor(
    database: Readonly<ChatDatabase>,
    history: Readonly<ChatHistory>,
    settings: LlmChatTagLeaderboardSettings | undefined,
    roast: Roast | undefined
  ) {
    this.#database = database;
    this.#history = history;
    this.#settings = settings;
    this.#roast = roast;
  }

  public count(guildId: string, userId: string): void {
    this.#database.countTag(guildId, userId);
  }

  public due(channelId: string): boolean {
    if (this.#settings === undefined) return false;
    const seq = this.#history.entries(channelId).at(-1)?.seq ?? 0;
    if (seq - (this.#shownAt.get(channelId) ?? -Infinity) < this.#settings.cooldownMessages)
      return false;
    if (Math.random() >= this.#settings.chance) return false;

    this.#shownAt.set(channelId, seq);
    return true;
  }

  public async show(guildId: string, channelId: string): Promise<string> {
    const top = this.#database.topTaggers(guildId, RANKS.length);
    return renderLeaderboard(
      top,
      top.length === 0 ? undefined : await this.#roastFor(channelId, top[0])
    );
  }

  async #roastFor(channelId: string, { userId, count }: Tagger): Promise<string | undefined> {
    const key = `${userId}:${count}`;
    const known = this.#roasts.get(channelId);
    if (known?.key === key) return known.text;

    const entries = this.#history
      .entries(channelId)
      .filter(({ author }) => author.id === userId)
      .slice(-ROAST_MESSAGES);
    if (this.#roast === undefined || entries.length === 0) return undefined;

    const text = this.#roast(userId, channelId, renderHistory(entries)).catch((error: unknown) => {
      logError(error, 'Roasting the top tagger failed:');
      this.#roasts.delete(channelId);
      return undefined;
    });
    this.#roasts.set(channelId, { key, text });
    return text;
  }
}
