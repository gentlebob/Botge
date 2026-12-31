/** @format */

import { BaseDatabase } from './base-database.ts';

const TABLE_NAME = 'apiCache' as const;

/**
 * The last good JSON response of each API the bot needs at startup, so it can start without them.
 */
export class ApiCacheDatabase extends BaseDatabase {
  public constructor(filepath: string) {
    super(filepath);

    this.databaseSync.exec(
      `PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS ${TABLE_NAME} (
        key TEXT NOT NULL PRIMARY KEY,
        body TEXT NOT NULL,
        fetchedAt INTEGER NOT NULL
      ) STRICT;`
    );
  }

  public get(key: string): string | undefined {
    const row = this.databaseSync
      .prepare(`SELECT body FROM ${TABLE_NAME} WHERE key = (?)`)
      .get(key) as { readonly body: string } | undefined;
    return row?.body;
  }

  public set(key: string, body: string, fetchedAt: number): void {
    this.databaseSync
      .prepare(`INSERT OR REPLACE INTO ${TABLE_NAME} (key, body, fetchedAt) VALUES (?, ?, ?)`)
      .run(key, body, fetchedAt);
  }
}
