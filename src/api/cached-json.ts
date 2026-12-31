/** @format */

import { createHash } from 'node:crypto';

import type { ApiCacheDatabase } from '../database/api-cache-database.ts';
import { logError } from '../utils/public/log-error.ts';

// Nothing uses who made an emote, and 7TV shuffles the owner's roles on every response, which would
// make each one look like a change.
function withoutOwners(key: string, value: unknown): unknown {
  return key === 'owner' ? undefined : value;
}

/**
 * JSON from an API, saved on disk so that startup doesn't wait for the network.
 *
 * @remarks
 *
 * A failed or invalid response never replaces the last good one.
 */
export class CachedJson<T> {
  readonly #database: Readonly<ApiCacheDatabase>;
  readonly #key: string;
  readonly #fetchJson: () => Promise<unknown>;
  readonly #isValid: (json: unknown) => boolean;
  #value: T | undefined = undefined;
  #hash: string | undefined = undefined;

  public constructor(
    database: Readonly<ApiCacheDatabase>,
    key: string,
    fetchJson: () => Promise<unknown>,
    isValid: (json: unknown) => boolean
  ) {
    this.#database = database;
    this.#key = key;
    this.#fetchJson = fetchJson;
    this.#isValid = isValid;
  }

  /** Undefined until a good response was loaded or fetched. */
  public get value(): T | undefined {
    return this.#value;
  }

  /** Use the saved response, however old. Only fetches when there is none. */
  public async load(): Promise<void> {
    const body = this.#database.get(this.#key);
    if (body === undefined) await this.refresh();
    else this.#use(body);
  }

  /** Fetch and save the response. Returns whether it changed. Doesn't throw when the API fails. */
  public async refresh(): Promise<boolean> {
    const json = await this.#fetchJson().catch((error: unknown) => {
      logError(error, `Error at refreshing ${this.#key}`);
      return undefined;
    });
    if (json === undefined) return false;
    if (!this.#isValid(json)) {
      console.log(`Ignored an invalid response from ${this.#key}`);
      return false;
    }

    const body = JSON.stringify(json, withoutOwners);
    const changed = this.#use(body);
    if (changed) this.#database.set(this.#key, body, Date.now());
    return changed;
  }

  #use(body: string): boolean {
    const hash = createHash('sha256').update(body).digest('hex');
    if (hash === this.#hash) return false;

    this.#hash = hash;
    this.#value = JSON.parse(body) as T;
    return true;
  }
}
