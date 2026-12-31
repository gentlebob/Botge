/** @format */

import { setTimeout as sleep } from 'node:timers/promises';

import { MeilisearchApiError, type Meilisearch, type Index, type Settings } from 'meilisearch';

const INDEX_NAME = 'twitchClips' as const;
const MAX_TOTAL_HITS = 3000 as const;

const SEARCHABLE_ATTRIBUTES: readonly string[] = ['title'];
const FILTERABLE_ATTRIBUTES: readonly string[] = ['creator_name', 'game_id'];
const SORTABLE_ATTRIBUTES: readonly string[] = ['view_count', 'created_at'];

// Meilisearch may still be starting, as a deploy restarts it together with the bot.
const ATTEMPTS = 20 as const;
const RETRY_DELAY_MS = 3000 as const;

function getIndexName(guildId: string): string {
  return `${INDEX_NAME}_${guildId}`;
}

// Meilisearch returns some of the attributes in its own order.
function sameAttributes(current: unknown, wanted: readonly string[]): boolean {
  return (
    Array.isArray(current)
    && current.length === wanted.length
    && wanted.every((attribute) => current.includes(attribute))
  );
}

function upToDate(settings: Readonly<Settings>): boolean {
  return (
    settings.pagination?.maxTotalHits === MAX_TOTAL_HITS
    && sameAttributes(settings.searchableAttributes, SEARCHABLE_ATTRIBUTES)
    && sameAttributes(settings.filterableAttributes, FILTERABLE_ATTRIBUTES)
    && sameAttributes(settings.sortableAttributes, SORTABLE_ATTRIBUTES)
  );
}

export class TwitchClipsMeilisearch {
  readonly #meilisearch: Readonly<Meilisearch>;
  readonly #retryDelayMs: number;
  readonly #ready = new Map<string, Promise<void>>();

  public constructor(meilisearch: Meilisearch, retryDelayMs: number = RETRY_DELAY_MS) {
    this.#meilisearch = meilisearch;
    this.#retryDelayMs = retryDelayMs;
  }

  /** The guild's index, without a request. It may not exist until {@link ensureIndex} is done. */
  public getIndex(guildId: string): Index {
    return this.#meilisearch.index(getIndexName(guildId));
  }

  /** Create the guild's index and update its settings, if needed. Waits for Meilisearch to start. */
  public async ensureIndex(guildId: string): Promise<void> {
    const ready = this.#ready.get(guildId) ?? this.#ensureIndexWithRetries(guildId);
    this.#ready.set(guildId, ready);

    try {
      await ready;
    } catch (error) {
      this.#ready.delete(guildId);
      throw error;
    }
  }

  async #ensureIndexWithRetries(guildId: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.#ensureIndexOnce(guildId);
        return;
      } catch (error) {
        if (attempt === ATTEMPTS) throw error;
        await sleep(this.#retryDelayMs);
      }
    }
  }

  async #ensureIndexOnce(guildId: string): Promise<void> {
    const index = this.getIndex(guildId);

    const settings = await index.getSettings().catch(async (error: unknown) => {
      if (!(error instanceof MeilisearchApiError) || error.cause?.code !== 'index_not_found')
        throw error;

      await this.#meilisearch.createIndex(getIndexName(guildId), { primaryKey: 'id' }).waitTask();
      return index.getSettings();
    });
    if (upToDate(settings)) return;

    await index
      .updateSettings({
        pagination: { maxTotalHits: MAX_TOTAL_HITS },
        searchableAttributes: [...SEARCHABLE_ATTRIBUTES],
        filterableAttributes: [...FILTERABLE_ATTRIBUTES],
        sortableAttributes: [...SORTABLE_ATTRIBUTES]
      })
      .waitTask();
  }
}
