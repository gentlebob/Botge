/** @format */

import type { RepostEntry, ReposterCount } from '../types.ts';
import { BaseDatabase } from './base-database.ts';

const TABLE_NAME = 'repost' as const;
// Kept forever, unlike the posts in TABLE_NAME.
const COUNT_TABLE_NAME = 'repostCount' as const;

/**
 * Recent link posts for repost detection, keyed by scope key (channel + link).
 * Posts older than the window are ignored by findOriginal() and deleted by
 * prune(). Also keeps every user's all-time repost count per guild.
 */
export class RepostDatabase extends BaseDatabase {
  readonly #windowMs: number;

  public constructor(filepath: string, windowMs: number) {
    super(filepath);
    this.#windowMs = windowMs;

    this.databaseSync.exec(
      `PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS ${TABLE_NAME} (
        messageId TEXT NOT NULL PRIMARY KEY,
        scopeKey TEXT NOT NULL,
        url TEXT NOT NULL,
        authorName TEXT NOT NULL,
        postedAt INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS ${TABLE_NAME}_scopeKey_postedAt ON ${TABLE_NAME} (scopeKey, postedAt);
      CREATE INDEX IF NOT EXISTS ${TABLE_NAME}_postedAt ON ${TABLE_NAME} (postedAt);
      CREATE TABLE IF NOT EXISTS ${COUNT_TABLE_NAME} (
        guildId TEXT NOT NULL,
        userId TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (guildId, userId)
      ) STRICT;`
    );
  }

  public get size(): number {
    const row = this.databaseSync.prepare(`SELECT COUNT(*) AS count FROM ${TABLE_NAME}`).get() as {
      readonly count: number;
    };
    return row.count;
  }

  /** The scope key a message is tracked under, if any. */
  public keyOf(messageId: string): string | undefined {
    const row = this.databaseSync
      .prepare(`SELECT scopeKey FROM ${TABLE_NAME} WHERE messageId = (?)`)
      .get(messageId) as { readonly scopeKey: string } | undefined;
    return row?.scopeKey;
  }

  /** The oldest post of this link still within the window. */
  public findOriginal(scopeKey: string, now: number): RepostEntry | undefined {
    const row = this.databaseSync
      .prepare(
        `SELECT messageId, url, authorName, postedAt FROM ${TABLE_NAME}
         WHERE scopeKey = (?) AND postedAt >= (?)
         ORDER BY postedAt, messageId LIMIT 1`
      )
      .get(scopeKey, now - this.#windowMs) as RepostEntry | undefined;
    return row === undefined ? undefined : { ...row };
  }

  /** Track a post. A message already tracked under another key is moved. */
  public track(scopeKey: string, entry: Readonly<RepostEntry>): void {
    const { messageId, url, authorName, postedAt } = entry;
    this.databaseSync
      .prepare(
        `INSERT OR REPLACE INTO ${TABLE_NAME} (messageId, scopeKey, url, authorName, postedAt)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(messageId, scopeKey, url, authorName, postedAt);
  }

  /** Forget a message, e.g. because it was deleted or edited. */
  public untrack(messageId: string): void {
    this.databaseSync.prepare(`DELETE FROM ${TABLE_NAME} WHERE messageId = (?)`).run(messageId);
  }

  /** Add one to a user's repost count in a guild and return the new count. */
  public incrementRepostCount(guildId: string, userId: string): number {
    const row = this.databaseSync
      .prepare(
        `INSERT INTO ${COUNT_TABLE_NAME} (guildId, userId, count) VALUES (?, ?, 1)
         ON CONFLICT (guildId, userId) DO UPDATE SET count = count + 1
         RETURNING count`
      )
      .get(guildId, userId) as { readonly count: number };
    return row.count;
  }

  /** A user's all-time repost count in a guild; 0 if they never reposted. */
  public getRepostCount(guildId: string, userId: string): number {
    const row = this.databaseSync
      .prepare(`SELECT count FROM ${COUNT_TABLE_NAME} WHERE guildId = (?) AND userId = (?)`)
      .get(guildId, userId) as { readonly count: number } | undefined;
    return row?.count ?? 0;
  }

  /** The guild's users with the most reposts, highest first. */
  public getTopReposters(guildId: string, limit: number): readonly ReposterCount[] {
    const rows = this.databaseSync
      .prepare(
        `SELECT userId, count FROM ${COUNT_TABLE_NAME} WHERE guildId = (?)
         ORDER BY count DESC, userId LIMIT (?)`
      )
      .all(guildId, limit) as unknown as readonly ReposterCount[];
    return rows.map((row) => ({ userId: row.userId, count: row.count }));
  }

  /** Delete every post older than the window. Repost counts are kept. */
  public prune(now: number): void {
    this.databaseSync
      .prepare(`DELETE FROM ${TABLE_NAME} WHERE postedAt < (?)`)
      .run(now - this.#windowMs);
  }
}
