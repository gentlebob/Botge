/** @format */

import type { ChatDatabase, StoredLinkMemory } from '../../database/chat-database.ts';
import type { LlmChatLinkMemorySettings } from '../../types.ts';
import { clip, type ChatEntry } from './chat-entry.ts';

export type LinkJudgement = {
  readonly importance: number;
  readonly summary: string;
  readonly keywords: readonly string[];
};

export type LinkMemoryOptions = Omit<LlmChatLinkMemorySettings, 'prompt'> & {
  // Undefined when the answer is unusable.
  readonly judge: (channelId: string, entry: ChatEntry) => Promise<LinkJudgement | undefined>;
};

// How often a memory was brought up in a channel, and until which message it is paused.
export type Pause = { readonly mentions: number; readonly resumeAtSeq?: number };

const MODERATOR_BONUS = 2;
const ACTIVE_BONUS = 1;
const ACTIVE_SHARE = 0.2;
const MAX_KEYWORDS = 8;
const RECALL_ENTRIES = 5;
const RECALL_LIMIT = 2;

type Match = { readonly memory: StoredLinkMemory; readonly overlap: number };

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];

/** Read the judge's JSON answer. Undefined when it is not usable. */
export function parseJudgement(raw: string): LinkJudgement | undefined {
  try {
    const { importance, summary, keywords } = JSON.parse(
      raw.replace(/```json|```/g, '').trim()
    ) as Partial<Record<keyof LinkJudgement, unknown>>;
    if (typeof importance !== 'number' || typeof summary !== 'string' || !Array.isArray(keywords))
      return undefined;

    const topics = [...new Set(keywords.filter((k) => typeof k === 'string').flatMap(words))];
    const text = clip(summary, 200);
    if (!Number.isFinite(importance) || topics.length === 0 || text === '') return undefined;

    return {
      importance: Math.min(10, Math.max(1, Math.round(importance))),
      summary: text,
      keywords: topics.slice(0, MAX_KEYWORDS)
    };
  } catch {
    // Not JSON; the caller logs the raw answer.
    return undefined;
  }
}

export function renderShared(memories: readonly StoredLinkMemory[]): string {
  return memories
    .map(({ handle, url, summary }) => `@${handle} shared ${url}: ${summary}`)
    .join('\n');
}

/**
 * Links people shared that are worth coming back to: an LLM judges each posted link, the good
 * ones are stored, and later talk on the same topic (keyword overlap) brings them back. A
 * memory that was brought up often is paused for a while.
 */
export class LinkMemory {
  readonly #database: Readonly<ChatDatabase>;
  readonly #options: LinkMemoryOptions;
  // channel ID → when the judge last ran there
  readonly #lastJudged = new Map<string, number>();
  // channel ID → memory ID → pause state
  readonly #pauses = new Map<string, Map<number, Pause>>();
  // guild ID → its stored memories; dropped on save, so a recall does not hit the database.
  readonly #loaded = new Map<string, readonly StoredLinkMemory[]>();

  public constructor(database: Readonly<ChatDatabase>, options: LinkMemoryOptions) {
    this.#database = database;
    this.#options = options;
  }

  /**
   * Judge the link of a freshly added entry and save it when it weighs enough.
   *
   * @param moderator - The poster can manage messages.
   * @param history - The channel's entries, `entry` included.
   */
  public async consider(post: {
    readonly guildId: string;
    readonly channelId: string;
    readonly entry: ChatEntry;
    readonly moderator: boolean;
    readonly history: readonly ChatEntry[];
  }): Promise<void> {
    const { guildId, channelId, entry, moderator, history } = post;
    const url = entry.linkContents?.find((content) => content.unavailable !== true)?.url;
    if (url === undefined || this.#memories(guildId).some((memory) => memory.url === url)) return;

    const now = Date.now();
    const last = this.#lastJudged.get(channelId) ?? -Infinity;
    if (now - last < this.#options.judgeCooldownSeconds * 1000) return;
    this.#lastJudged.set(channelId, now);

    const judgement = await this.#options.judge(channelId, entry);
    if (judgement === undefined) return;

    const posted = history.filter(({ author }) => author.id === entry.author.id).length;
    const bonus =
      (moderator ? MODERATOR_BONUS : 0)
      + (posted >= history.length * ACTIVE_SHARE ? ACTIVE_BONUS : 0);
    if (judgement.importance + bonus < this.#options.saveThreshold) return;

    this.#loaded.delete(guildId);
    this.#database.saveLinkMemory({
      guildId,
      userId: entry.author.id,
      handle: entry.author.handle,
      url,
      ...judgement,
      createdAt: now
    });
  }

  /**
   * The memories to bring up: the best matches for the last messages' words, leaving out paused
   * ones and links still in view.
   *
   * @param visible - The rendered history.
   */
  public recall(
    guildId: string,
    channelId: string,
    entries: readonly ChatEntry[],
    visible: string
  ): readonly StoredLinkMemory[] {
    const recent = new Set(entries.slice(-RECALL_ENTRIES).flatMap(({ text }) => words(text)));
    const seq = entries.at(-1)?.seq ?? 0;
    const pauses = this.#pauses.get(channelId);

    return this.#memories(guildId)
      .map((memory): Match => ({
        memory,
        overlap: memory.keywords.filter((k) => recent.has(k)).length
      }))
      .filter(
        ({ memory, overlap }) => overlap > 0 && seq >= (pauses?.get(memory.id)?.resumeAtSeq ?? 0)
      )
      .sort(
        (a, b) =>
          b.overlap - a.overlap
          || b.memory.importance - a.memory.importance
          || b.memory.id - a.memory.id
      )
      .values()
      .filter(({ memory }) => !visible.includes(memory.url))
      .take(RECALL_LIMIT)
      .map(({ memory }) => memory)
      .toArray();
  }

  /** Count memories that were in a reply sent after message `seq`; pause the ones brought up often. */
  public mentioned(channelId: string, ids: readonly number[], seq: number): void {
    const pauses = this.#pauses.get(channelId) ?? new Map<number, Pause>();
    this.#pauses.set(channelId, pauses);

    for (const id of ids) {
      const { mentions = 0, resumeAtSeq } = pauses.get(id) ?? {};
      if (resumeAtSeq !== undefined && seq < resumeAtSeq) continue;

      // After a pause the count starts over.
      const count = (resumeAtSeq === undefined ? mentions : 0) + 1;
      pauses.set(
        id,
        count >= this.#options.pauseAfterMentions ?
          { mentions: count, resumeAtSeq: seq + this.#options.pauseForMessages }
        : { mentions: count }
      );
    }
  }

  public pauses(channelId: string): ReadonlyMap<number, Pause> {
    return this.#pauses.get(channelId) ?? new Map();
  }

  #memories(guildId: string): readonly StoredLinkMemory[] {
    const loaded = this.#loaded.get(guildId) ?? this.#database.loadLinkMemories(guildId);
    this.#loaded.set(guildId, loaded);
    return loaded;
  }
}
