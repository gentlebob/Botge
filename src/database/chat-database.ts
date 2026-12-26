/** @format */

import type { ChatEntry } from '../modules/chat/chat-entry.ts';
import { BaseDatabase } from './base-database.ts';

const HISTORY_TABLE_NAME = 'chatHistory' as const;
const CAPTIONS_TABLE_NAME = 'imageCaptions' as const;
const NICKNAMES_TABLE_NAME = 'nicknames' as const;
const LINK_MEMORY_TABLE_NAME = 'linkMemory' as const;
const TAGS_TABLE_NAME = 'tags' as const;

const MAX_LINK_MEMORIES_PER_GUILD = 200;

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

// A link worth remembering: who shared it, what it is about, and the words it comes back for.
export type LinkMemoryRow = {
  readonly guildId: string;
  readonly userId: string;
  readonly handle: string;
  readonly url: string;
  readonly summary: string;
  readonly keywords: readonly string[];
  readonly importance: number;
  readonly createdAt: number;
};

export type StoredLinkMemory = LinkMemoryRow & { readonly id: number };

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
 * image captions (keyed by signature-free URL), the last known nickname of
 * every user seen and the links worth remembering.
 */
export class ChatDatabase extends BaseDatabase {
  public constructor(filepath: string) {
    super(filepath);

    this.databaseSync.exec(
      `PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS ${HISTORY_TABLE_NAME} (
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
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ${LINK_MEMORY_TABLE_NAME} (
        id INTEGER PRIMARY KEY,
        guildId TEXT NOT NULL,
        userId TEXT NOT NULL,
        handle TEXT NOT NULL,
        url TEXT NOT NULL,
        summary TEXT NOT NULL,
        keywords TEXT NOT NULL,
        importance INTEGER NOT NULL,
        createdAt INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS linkMemoryGuild ON ${LINK_MEMORY_TABLE_NAME} (guildId);
      CREATE TABLE IF NOT EXISTS ${TAGS_TABLE_NAME} (
        guildId TEXT NOT NULL,
        userId TEXT NOT NULL,
        count INTEGER NOT NULL,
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

  public countTag(guildId: string, userId: string): void {
    this.databaseSync
      .prepare(
        `INSERT INTO ${TAGS_TABLE_NAME} (guildId, userId, count) VALUES (?, ?, 1)
         ON CONFLICT (guildId, userId) DO UPDATE SET count = count + 1`
      )
      .run(guildId, userId);
  }

  public topTaggers(guildId: string, limit: number): readonly { userId: string; count: number }[] {
    return this.databaseSync
      .prepare(
        `SELECT userId, count FROM ${TAGS_TABLE_NAME} WHERE guildId = (?)
         ORDER BY count DESC, userId LIMIT (?)`
      )
      .all(guildId, limit) as { userId: string; count: number }[];
  }

  /** A guild's remembered links, newest first. */
  public loadLinkMemories(guildId: string): readonly StoredLinkMemory[] {
    const rows = this.databaseSync
      .prepare(`SELECT * FROM ${LINK_MEMORY_TABLE_NAME} WHERE guildId = (?) ORDER BY id DESC`)
      .all(guildId) as Readonly<Omit<StoredLinkMemory, 'keywords'> & { keywords: string }>[];

    return rows.map((row) => ({ ...row, keywords: JSON.parse(row.keywords) as string[] }));
  }

  /** Store a link, replacing the guild's earlier row for the same URL, and keep the guild's newest 200. */
  public saveLinkMemory(memory: LinkMemoryRow): void {
    const { guildId, userId, handle, url, summary, keywords, importance, createdAt } = memory;
    this.databaseSync
      .prepare(`DELETE FROM ${LINK_MEMORY_TABLE_NAME} WHERE guildId = (?) AND url = (?)`)
      .run(guildId, url);
    this.databaseSync
      .prepare(
        `INSERT INTO ${LINK_MEMORY_TABLE_NAME}
         (guildId, userId, handle, url, summary, keywords, importance, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(guildId, userId, handle, url, summary, JSON.stringify(keywords), importance, createdAt);
    this.databaseSync
      .prepare(
        `DELETE FROM ${LINK_MEMORY_TABLE_NAME} WHERE guildId = (?) AND id NOT IN
         (SELECT id FROM ${LINK_MEMORY_TABLE_NAME} WHERE guildId = (?) ORDER BY id DESC LIMIT (?))`
      )
      .run(guildId, guildId, MAX_LINK_MEMORIES_PER_GUILD);
  }
}
