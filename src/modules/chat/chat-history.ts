/** @format */

import type { ChatDatabase } from '../../database/chat-database.ts';
import { renderEntry, type ChatEntry, type ChatEntryDraft } from './chat-entry.ts';
import { calibrateTokens, estimateTokensRaw } from './tokens.ts';

type StoredEntry = {
  readonly entry: ChatEntry;
  readonly rawTokens: number; // uncalibrated estimate, see calibrateTokens()
};

export type HistoryWatermarks = {
  readonly highTokens: number;
  readonly lowTokens: number;
};

function toStored(entry: ChatEntry): StoredEntry {
  return { entry, rawTokens: estimateTokensRaw(renderEntry(entry, 0)) };
}

function totalTokens(buffer: readonly StoredEntry[]): number {
  return calibrateTokens(buffer.reduce((sum, stored) => sum + stored.rawTokens, 0));
}

/**
 * Each channel's chat history, kept in memory and mirrored to the database so
 * it survives a restart.
 *
 * A history only grows until it passes the high watermark, then is cut down to
 * the low watermark in one go. Between cuts the rendered prompt prefix stays
 * identical, so the provider's prompt cache covers everything but the newly
 * appended messages.
 */
export class ChatHistory {
  readonly #database: Readonly<ChatDatabase>;
  readonly #watermarks: () => HistoryWatermarks;
  readonly #buffers = new Map<string, StoredEntry[]>();
  readonly #nextSeq = new Map<string, number>();

  /**
   * @param watermarks - Read on every append, so a config change applies right away.
   */
  public constructor(database: Readonly<ChatDatabase>, watermarks: () => HistoryWatermarks) {
    this.#database = database;
    this.#watermarks = watermarks;

    for (const { channelId, entry } of database.loadEntries()) {
      const buffer = this.#buffers.get(channelId) ?? [];
      buffer.push(toStored(entry));
      this.#buffers.set(channelId, buffer);
      this.#nextSeq.set(channelId, entry.seq + 1);
    }
    for (const channelId of this.#buffers.keys()) this.#trimIfFull(channelId);
  }

  public entries(channelId: string): readonly ChatEntry[] {
    return (this.#buffers.get(channelId) ?? []).map((stored) => stored.entry);
  }

  public size(channelId: string): number {
    return this.#buffers.get(channelId)?.length ?? 0;
  }

  public find(channelId: string, messageId: string): ChatEntry | undefined {
    return this.#buffers.get(channelId)?.find((stored) => stored.entry.messageId === messageId)
      ?.entry;
  }

  /** Give the draft the channel's next seq, store it and trim the history if it's full. */
  public append(channelId: string, draft: ChatEntryDraft): ChatEntry {
    const buffer = this.#buffers.get(channelId) ?? [];
    const seq = this.#nextSeq.get(channelId) ?? 1;
    const replyToSeq =
      draft.replyToMessageId === null ? null : (
        (buffer.find((stored) => stored.entry.messageId === draft.replyToMessageId)?.entry.seq
        ?? null)
      );

    const entry: ChatEntry = { ...draft, seq, replyToSeq };
    buffer.push(toStored(entry));
    this.#buffers.set(channelId, buffer);
    this.#nextSeq.set(channelId, seq + 1);
    this.#database.saveEntry(channelId, entry);

    this.#trimIfFull(channelId);
    return entry;
  }

  /**
   * Replace the entry of a message with `update(entry)`. Nothing is written
   * when the message isn't in the history or `update` returns the entry itself.
   */
  public update(
    channelId: string,
    messageId: string,
    update: (entry: ChatEntry) => ChatEntry
  ): ChatEntry | undefined {
    const buffer = this.#buffers.get(channelId);
    const index = buffer?.findLastIndex((stored) => stored.entry.messageId === messageId) ?? -1;
    if (buffer === undefined || index === -1) return undefined;

    const current = buffer[index].entry;
    const updated = update(current);
    if (updated === current) return current;

    buffer[index] = toStored(updated);
    this.#database.saveEntry(channelId, updated);
    return updated;
  }

  #trimIfFull(channelId: string): void {
    const buffer = this.#buffers.get(channelId);
    if (buffer === undefined) return;

    const { highTokens, lowTokens } = this.#watermarks();
    if (totalTokens(buffer) <= highTokens) return;

    // Drop the oldest entries until they total at most lowTokens, always
    // keeping the newest one. One big cut keeps the prefix stable afterwards.
    let raw = buffer.reduce((sum, stored) => sum + stored.rawTokens, 0);
    let drop = 0;
    while (drop < buffer.length - 1 && calibrateTokens(raw) > lowTokens) {
      raw -= buffer[drop].rawTokens;
      drop++;
    }
    buffer.splice(0, drop);
    this.#database.deleteEntriesBefore(channelId, buffer[0].entry.seq);

    console.log(
      `✂️  Trimmed ${drop} messages from ${channelId} history (~${totalTokens(buffer)} tokens kept)`
    );
  }
}
