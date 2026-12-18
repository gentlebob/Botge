/** @format */

import type { ChatEntry } from '../modules/chat/chat-entry.ts';
import { BaseDatabase } from './base-database.ts';

const HISTORY_TABLE_NAME = 'chatHistory' as const;
const CAPTIONS_TABLE_NAME = 'imageCaptions' as const;
const NICKNAMES_TABLE_NAME = 'nicknames' as const;

// Captions not used for this long are deleted on startup.
const CAPTION_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export type StoredChatEntry = {
  readonly channelId: string;
  readonly entry: ChatEntry;
};

export type StoredNickname = {
  readonly guildId: string;
  readonly userId: string;
  readonly nickname: string;
};

function isChatEntry(value: unknown): value is ChatEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Partial<Record<keyof ChatEntry, unknown>>;
  const author = entry.author as { readonly id?: unknown; readonly handle?: unknown } | undefined;

  return (
    typeof entry.seq === 'number'
    && typeof entry.messageId === 'string'
    && typeof author?.id === 'string'
    && typeof author.handle === 'string'
    && typeof entry.text === 'string'
    && typeof entry.postedAt === 'number'
    && Array.isArray(entry.mentions)
    && Array.isArray(entry.images)
    && Array.isArray(entry.links)
    && Array.isArray(entry.files)
  );
}

/**
 * State of the AI chat that should survive a restart: each channel's history,
 * image captions (keyed by signature-free URL) and the last known nickname of
 * every user seen.
 */
export class ChatDatabase extends BaseDatabase {
  public constructor(filepath: string) {
    super(filepath);

    this.databaseSync.exec(
      `CREATE TABLE IF NOT EXISTS ${HISTORY_TABLE_NAME} (
        channelId TEXT NOT NULL,
        seq INTEGER NOT NULL,
        entry TEXT NOT NULL,
        PRIMARY KEY (channelId, seq)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ${CAPTIONS_TABLE_NAME} (
        key TEXT NOT NULL PRIMARY KEY,
        caption TEXT NOT NULL,
        createdAt INTEGER NOT NULL,
        lastUsedAt INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ${NICKNAMES_TABLE_NAME} (
        guildId TEXT NOT NULL,
        userId TEXT NOT NULL,
        nickname TEXT NOT NULL,
        PRIMARY KEY (guildId, userId)
      ) STRICT;`
    );

    this.databaseSync
      .prepare(`DELETE FROM ${CAPTIONS_TABLE_NAME} WHERE lastUsedAt < (?)`)
      .run(Date.now() - CAPTION_RETENTION_MS);
  }

  /** Every stored history entry, by channel and oldest first. Unreadable rows are skipped. */
  public loadEntries(): readonly StoredChatEntry[] {
    const rows = this.databaseSync
      .prepare(`SELECT channelId, entry FROM ${HISTORY_TABLE_NAME} ORDER BY channelId, seq`)
      .all() as { channelId: string; entry: string }[];

    return rows.flatMap(({ channelId, entry }) => {
      try {
        const parsed: unknown = JSON.parse(entry);
        if (isChatEntry(parsed)) return [{ channelId, entry: parsed }];
      } catch {
        // fall through
      }
      console.warn(`⚠️  Skipping unreadable chat history entry in ${channelId}`);
      return [];
    });
  }

  /** Insert or replace an entry. */
  public saveEntry(channelId: string, entry: Readonly<ChatEntry>): void {
    this.databaseSync
      .prepare(
        `INSERT OR REPLACE INTO ${HISTORY_TABLE_NAME} (channelId, seq, entry) VALUES (?, ?, ?)`
      )
      .run(channelId, entry.seq, JSON.stringify(entry));
  }

  /** Delete a channel's entries older than `seq`. */
  public deleteEntriesBefore(channelId: string, seq: number): void {
    this.databaseSync
      .prepare(`DELETE FROM ${HISTORY_TABLE_NAME} WHERE channelId = (?) AND seq < (?)`)
      .run(channelId, seq);
  }

  public getCaption(key: string): string | undefined {
    const row = this.databaseSync
      .prepare(`SELECT caption FROM ${CAPTIONS_TABLE_NAME} WHERE key = (?)`)
      .get(key) as { readonly caption: string } | undefined;
    if (row === undefined) return undefined;

    this.databaseSync
      .prepare(`UPDATE ${CAPTIONS_TABLE_NAME} SET lastUsedAt = (?) WHERE key = (?)`)
      .run(Date.now(), key);
    return row.caption;
  }

  public setCaption(key: string, caption: string): void {
    const now = Date.now();
    this.databaseSync
      .prepare(
        `INSERT OR REPLACE INTO ${CAPTIONS_TABLE_NAME} (key, caption, createdAt, lastUsedAt)
         VALUES (?, ?, ?, ?)`
      )
      .run(key, caption, now, now);
  }

  public loadNicknames(): readonly StoredNickname[] {
    return this.databaseSync
      .prepare(`SELECT guildId, userId, nickname FROM ${NICKNAMES_TABLE_NAME}`)
      .all() as { guildId: string; userId: string; nickname: string }[];
  }

  public setNickname(guildId: string, userId: string, nickname: string): void {
    this.databaseSync
      .prepare(
        `INSERT OR REPLACE INTO ${NICKNAMES_TABLE_NAME} (guildId, userId, nickname) VALUES (?, ?, ?)`
      )
      .run(guildId, userId, nickname);
  }
}
