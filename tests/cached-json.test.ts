/** @format */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { CachedJson } from 'src/api/cached-json.ts';
import { ApiCacheDatabase } from 'src/database/api-cache-database.ts';

type Emotes = { readonly id: string; readonly emotes: readonly string[] };

const isValid = (json: unknown): boolean => (json as { readonly id?: string }).id !== undefined;

describe('CachedJson', () => {
  let database: ApiCacheDatabase;
  const fetchJson = vi.fn<() => Promise<unknown>>();
  const cachedJson = (): CachedJson<Emotes> => new CachedJson(database, 'key', fetchJson, isValid);

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    fetchJson.mockReset();
    database = new ApiCacheDatabase(':memory:');
  });
  afterEach(() => {
    database.close();
    vi.restoreAllMocks();
  });

  test('fetches the first time, then loads from disk', async () => {
    fetchJson.mockResolvedValue({ id: '1', emotes: ['a'] });
    await cachedJson().load();

    const restarted = cachedJson();
    await restarted.load();

    expect(restarted.value).toEqual({ id: '1', emotes: ['a'] });
    expect(fetchJson).toHaveBeenCalledTimes(1);
  });

  test('says whether a refresh changed anything, and saves it', async () => {
    const json = cachedJson();
    fetchJson.mockResolvedValueOnce({ id: '1', emotes: ['a'] });
    expect(await json.refresh()).toBe(true);
    fetchJson.mockResolvedValueOnce({ id: '1', emotes: ['a'] });
    expect(await json.refresh()).toBe(false);
    fetchJson.mockResolvedValueOnce({ id: '1', emotes: ['a', 'b'] });
    expect(await json.refresh()).toBe(true);

    const restarted = cachedJson();
    await restarted.load();
    expect(restarted.value?.emotes).toEqual(['a', 'b']);
  });

  test('each user of a key sees the change', async () => {
    const [first, second] = [cachedJson(), cachedJson()];
    fetchJson.mockResolvedValue({ id: '1', emotes: ['a'] });

    expect(await first.refresh()).toBe(true);
    expect(await second.refresh()).toBe(true);
  });

  test('ignores the owner, whose roles 7TV shuffles', async () => {
    const json = cachedJson();
    fetchJson.mockResolvedValueOnce({ id: '1', emotes: [], owner: { role_ids: ['a', 'b'] } });
    await json.refresh();
    fetchJson.mockResolvedValueOnce({ id: '1', emotes: [], owner: { role_ids: ['b', 'a'] } });

    expect(await json.refresh()).toBe(false);
  });

  test('keeps the last good response when the API fails', async () => {
    const json = cachedJson();
    fetchJson.mockResolvedValueOnce({ id: '1', emotes: ['a'] });
    await json.refresh();
    fetchJson.mockRejectedValueOnce(new Error('timeout'));
    expect(await json.refresh()).toBe(false);
    fetchJson.mockResolvedValueOnce({ error: 'internal server error' });
    expect(await json.refresh()).toBe(false);
    expect(json.value?.emotes).toEqual(['a']);

    const restarted = cachedJson();
    await restarted.load();
    expect(restarted.value?.emotes).toEqual(['a']);
  });

  test('is undefined when the API fails and nothing is saved', async () => {
    const json = cachedJson();
    fetchJson.mockRejectedValueOnce(new Error('timeout'));
    await json.load();

    expect(json.value).toBeUndefined();
  });
});
