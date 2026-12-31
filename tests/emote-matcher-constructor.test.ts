/** @format */

import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { AddedEmotesDatabase } from 'src/database/added-emotes-database.ts';
import { ApiCacheDatabase } from 'src/database/api-cache-database.ts';
import {
  GlobalEmoteMatcherConstructor,
  PersonalEmoteMatcherConstructor
} from 'src/modules/emote-matcher/emote-matcher-constructor.ts';
import { PersonalEmoteSets } from 'src/modules/emote-matcher/personal-emote-sets.ts';

const fetchAndJson = vi.hoisted(() => vi.fn<(url: string) => Promise<unknown>>());
vi.mock('src/utils/public/fetch-and-json.ts', () => ({ fetchAndJson }));

const GUILD_ID = '1' as const;
const SET_URL = 'https://7tv.io/v3/emote-sets/set' as const;
const ADDED_URL = 'https://7tv.io/v3/emotes/added' as const;

const host = { url: '//cdn.7tv.app/emote/x', files: [] };
const inSet = (name: string): unknown => ({
  id: name,
  name,
  flags: 0,
  timestamp: 0,
  data: { animated: false, flags: 0, host }
});
const set = (...names: readonly string[]): unknown => ({ id: 'set', emotes: names.map(inSet) });

const responses = new Map<string, unknown>();
const create = async (): Promise<PersonalEmoteMatcherConstructor> =>
  PersonalEmoteMatcherConstructor.create(
    GUILD_ID,
    new PersonalEmoteSets(SET_URL, null, null),
    true,
    true
  );

describe('Emote matcher constructors', () => {
  const addedEmotes = new AddedEmotesDatabase(':memory:');
  const apiCache = new ApiCacheDatabase(':memory:');

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    fetchAndJson.mockImplementation(async (url) => {
      if (!responses.has(url)) throw new Error('offline');
      return Promise.resolve(responses.get(url));
    });
    addedEmotes.createTable(GUILD_ID);

    // Nothing is saved and every API is down: the bot has to start anyway.
    await GlobalEmoteMatcherConstructor.createInstance(
      undefined,
      addedEmotes,
      apiCache,
      true,
      true,
      true,
      true
    );
  });
  beforeEach(() => {
    responses.clear();
  });
  afterAll(() => {
    addedEmotes.close();
    apiCache.close();
    vi.restoreAllMocks();
  });

  test('starts without emotes, then picks them up', async () => {
    const constructor = await create();
    expect(constructor.constructEmoteMatcher().matchSingle('Kappa')).toBeUndefined();

    responses.set(SET_URL, set('Kappa'));
    expect(await constructor.refreshSevenTVPersonalEmotes()).toBe(true);
    expect(constructor.constructEmoteMatcher().matchSingle('Kappa')?.name).toBe('Kappa');
    expect(await constructor.refreshSevenTVPersonalEmotes()).toBe(false);
  });

  test('restarts with the saved emotes while offline', async () => {
    const constructor = await create();
    expect(constructor.constructEmoteMatcher().matchSingle('Kappa')?.name).toBe('Kappa');
  });

  test('refreshes global emotes', async () => {
    responses.set('https://7tv.io/v3/emote-sets/global', set('Global'));
    const constructor = await create();

    expect(await GlobalEmoteMatcherConstructor.instance.refreshGlobalEmotes()).toBe(true);
    expect(constructor.constructEmoteMatcher().matchSingle('Global')?.name).toBe('Global');
  });

  test('adds, saves and removes an emote under its alias', async () => {
    const addedEmote = { url: ADDED_URL, alias: 'Alias' };
    responses.set(ADDED_URL, { id: 'added', name: 'Added', flags: 0, animated: false, host });
    addedEmotes.insert(addedEmote, GUILD_ID);
    const added = await (await create()).addSevenTVEmoteNotInSet(addedEmote);
    expect(added.name).toBe('Alias');

    responses.clear();
    const restarted = await create();
    expect(restarted.constructEmoteMatcher().matchSingleExact('Alias')).toBe(true);
    restarted.removeSevenTVEmoteNotInSet(addedEmote);
    expect(restarted.constructEmoteMatcher().matchSingleExact('Alias')).toBe(false);
  });

  test('changes sets', async () => {
    const constructor = await create();
    const same = new PersonalEmoteSets(SET_URL, null, null);
    expect(await constructor.changePersonalEmoteSets(same)).toBeUndefined();

    const url = 'https://7tv.io/v3/emote-sets/other';
    responses.set(url, set('Other'));
    const matcher = await constructor.changePersonalEmoteSets(
      new PersonalEmoteSets(url, null, null)
    );
    expect(matcher?.matchSingleExact('Other')).toBe(true);
    expect(matcher?.matchSingleExact('Kappa')).toBe(false);
  });
});
