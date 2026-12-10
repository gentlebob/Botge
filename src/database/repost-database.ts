/** @format */

import type { RepostEntry } from '../types.ts';
import { BaseDatabase } from './base-database.ts';

const TABLE_NAME = 'repost' as const;

/**
 * Recent link posts for repost detection, keyed by scope key (channel + link).
 * Posts older than the window are ignored by findOriginal() and deleted by
 * prune().
 */
export class RepostDatabase extends BaseDatabase {
  readonly #windowMs: number;

  public constructor(filepath: string, windowMs: number) {
    super(filepath);
    this.#windowMs = windowMs;

    this.databaseSync.exec(
      `CREATE TABLE IF NOT EXISTS ${TABLE_NAME} (
        messageId TEXT NOT NULL PRIMARY KEY,
        scopeKey TEXT NOT NULL,
        url TEXT NOT NULL,
        authorName TEXT NOT NULL,
        postedAt INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS ${TABLE_NAME}_scopeKey_postedAt ON ${TABLE_NAME} (scopeKey, postedAt);
      CREATE INDEX IF NOT EXISTS ${TABLE_NAME}_postedAt ON ${TABLE_NAME} (postedAt);`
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

  /** Delete every post older than the window. */
  public prune(now: number): void {
    this.databaseSync
      .prepare(`DELETE FROM ${TABLE_NAME} WHERE postedAt < (?)`)
      .run(now - this.#windowMs);
  }
}
