/** @format */

import { once } from 'helpful-decorators';

import type {
  SevenTVEmoteNotInSet,
  BTTVEmote,
  BTTVPersonalEmotes,
  FFZPersonalEmotes,
  FFZGlobalEmotes,
  SevenTVEmoteSet,
  TwitchGlobalEmotes,
  AddedEmote
} from '../../types.ts';
import type { PersonalEmoteSets } from './personal-emote-sets.ts';
import type { TwitchApi } from '../../api/twitch-api.ts';
import type { AddedEmotesDatabase } from '../../database/added-emotes-database.ts';
import type { ApiCacheDatabase } from '../../database/api-cache-database.ts';
import { CachedJson } from '../../api/cached-json.ts';
import { TWITCH_API_ENDPOINTS } from '../../utils/api/get-twitch-access-token.ts';
import { fetchAndJson } from '../../utils/public/fetch-and-json.ts';
import { EmoteMatcher } from './emote-matcher.ts';

const GLOBAL_EMOTE_ENDPOINTS = {
  sevenTV: 'https://7tv.io/v3/emote-sets/global',
  bttv: 'https://api.betterttv.net/3/cached/emotes/global',
  ffz: 'https://api.frankerfacez.com/v1/set/global'
} as const;

type JsonObject = Readonly<Record<string, unknown>>;

const isObject = (json: unknown): json is JsonObject => typeof json === 'object' && json !== null;
// An empty 7TV set may have no emotes field, so go by the id, which errors don't have.
const isSevenTV = (json: unknown): boolean =>
  isObject(json) && json['error'] === undefined && typeof json['id'] === 'string';
const isFFZ = (json: unknown): boolean => isObject(json) && isObject(json['sets']);

async function refreshAll(
  sources: readonly (Readonly<CachedJson<unknown>> | undefined)[]
): Promise<boolean> {
  const changed = await Promise.all(sources.map(async (source) => source?.refresh()));
  return changed.includes(true);
}

export class GlobalEmoteMatcherConstructor {
  static #instance: Readonly<GlobalEmoteMatcherConstructor> | undefined = undefined;
  readonly #addedEmotesDatabase: Readonly<AddedEmotesDatabase>;
  readonly #apiCacheDatabase: Readonly<ApiCacheDatabase>;
  readonly #sevenTVGlobal: Readonly<CachedJson<SevenTVEmoteSet>> | undefined;
  readonly #bttvGlobal: Readonly<CachedJson<readonly BTTVEmote[]>> | undefined;
  readonly #ffzGlobal: Readonly<CachedJson<FFZGlobalEmotes>> | undefined;
  readonly #twitchGlobal: Readonly<CachedJson<TwitchGlobalEmotes>> | undefined;

  private constructor(
    twitchApi: Readonly<TwitchApi> | undefined,
    addedEmotesDatabase: Readonly<AddedEmotesDatabase>,
    apiCacheDatabase: Readonly<ApiCacheDatabase>,
    load7TVGlobalEmotes: boolean,
    loadBTTVEmotes: boolean,
    loadFFZEmotes: boolean,
    loadTwitchEmotes: boolean
  ) {
    this.#addedEmotesDatabase = addedEmotesDatabase;
    this.#apiCacheDatabase = apiCacheDatabase;

    const { sevenTV, bttv, ffz } = GLOBAL_EMOTE_ENDPOINTS;
    this.#sevenTVGlobal =
      load7TVGlobalEmotes ?
        new CachedJson(apiCacheDatabase, sevenTV, async () => fetchAndJson(sevenTV), isSevenTV)
      : undefined;
    this.#bttvGlobal =
      loadBTTVEmotes ?
        new CachedJson(apiCacheDatabase, bttv, async () => fetchAndJson(bttv), Array.isArray)
      : undefined;
    this.#ffzGlobal =
      loadFFZEmotes ?
        new CachedJson(apiCacheDatabase, ffz, async () => fetchAndJson(ffz), isFFZ)
      : undefined;
    this.#twitchGlobal =
      loadTwitchEmotes && twitchApi !== undefined ?
        new CachedJson(
          apiCacheDatabase,
          TWITCH_API_ENDPOINTS.emotesGlobal,
          async () => twitchApi.emotesGlobal(),
          (json) => isObject(json) && Array.isArray(json['data'])
        )
      : undefined;
  }

  public static get instance(): Readonly<GlobalEmoteMatcherConstructor> {
    if (GlobalEmoteMatcherConstructor.#instance === undefined)
      throw new Error('GlobalEmoteMatcherConstructor instance not created.');

    return GlobalEmoteMatcherConstructor.#instance;
  }

  public get addedEmotesDatabase(): Readonly<AddedEmotesDatabase> {
    return this.#addedEmotesDatabase;
  }
  public get apiCacheDatabase(): Readonly<ApiCacheDatabase> {
    return this.#apiCacheDatabase;
  }
  public get sevenTVGlobal(): SevenTVEmoteSet | undefined {
    return this.#sevenTVGlobal?.value;
  }
  public get bttvGlobal(): readonly BTTVEmote[] | undefined {
    return this.#bttvGlobal?.value;
  }
  public get ffzGlobal(): FFZGlobalEmotes | undefined {
    return this.#ffzGlobal?.value;
  }
  public get twitchGlobal(): TwitchGlobalEmotes | undefined {
    return this.#twitchGlobal?.value;
  }

  get #sources(): readonly (Readonly<CachedJson<unknown>> | undefined)[] {
    return [this.#sevenTVGlobal, this.#bttvGlobal, this.#ffzGlobal, this.#twitchGlobal];
  }

  /** Loads the saved emotes. Call {@link refreshGlobalEmotes} later to update them. */
  @once
  public static async createInstance(
    twitchApi: Readonly<TwitchApi> | undefined,
    addedEmotesDatabase: Readonly<AddedEmotesDatabase>,
    apiCacheDatabase: Readonly<ApiCacheDatabase>,
    load7TVGlobalEmotes: boolean,
    loadBTTVEmotes: boolean,
    loadFFZEmotes: boolean,
    loadTwitchEmotes: boolean
  ): Promise<void> {
    const instance = new GlobalEmoteMatcherConstructor(
      twitchApi,
      addedEmotesDatabase,
      apiCacheDatabase,
      load7TVGlobalEmotes,
      loadBTTVEmotes,
      loadFFZEmotes,
      loadTwitchEmotes
    );
    GlobalEmoteMatcherConstructor.#instance = instance;

    await Promise.all(instance.#sources.map(async (source) => source?.load()));
  }

  /** Returns whether any emotes changed. */
  public async refreshGlobalEmotes(): Promise<boolean> {
    return refreshAll(this.#sources);
  }
}

function personalJson<T>(
  url: string,
  isValid: (json: unknown) => boolean
): Readonly<CachedJson<T>> {
  const { apiCacheDatabase } = GlobalEmoteMatcherConstructor.instance;
  return new CachedJson<T>(apiCacheDatabase, url, async () => fetchAndJson(url), isValid);
}

export class PersonalEmoteMatcherConstructor {
  readonly #loadBTTVEmotes: boolean;
  readonly #loadFFZEmotes: boolean;
  #personalEmoteSets: PersonalEmoteSets | undefined = undefined;
  #sevenTVPersonal: Readonly<CachedJson<SevenTVEmoteSet>> | undefined = undefined;
  #bttvPersonal: Readonly<CachedJson<BTTVPersonalEmotes>> | undefined = undefined;
  #ffzPersonal: Readonly<CachedJson<FFZPersonalEmotes>> | undefined = undefined;
  // By url
  readonly #addedEmotes: Map<
    string,
    { readonly alias: string | null; readonly json: Readonly<CachedJson<SevenTVEmoteNotInSet>> }
  >;

  private constructor(
    guildId: string,
    personalEmoteSets: PersonalEmoteSets | undefined,
    loadBTTVEmotes: boolean,
    loadFFZEmotes: boolean
  ) {
    this.#loadBTTVEmotes = loadBTTVEmotes;
    this.#loadFFZEmotes = loadFFZEmotes;

    if (personalEmoteSets !== undefined) this.#setPersonalEmoteSets(personalEmoteSets);
    this.#addedEmotes = new Map(
      GlobalEmoteMatcherConstructor.instance.addedEmotesDatabase
        .getAll(guildId)
        .map(({ url, alias }) => [url, { alias, json: personalJson(url, isSevenTV) }])
    );
  }

  public get personalEmoteSets(): PersonalEmoteSets | undefined {
    return this.#personalEmoteSets;
  }

  get #addedEmotesJson(): readonly Readonly<CachedJson<SevenTVEmoteNotInSet>>[] {
    return [...this.#addedEmotes.values()].map(({ json }) => json);
  }

  /** Loads the saved emotes. Call the refresh functions later to update them. */
  public static async create(
    guildId: string,
    personalEmoteSets: PersonalEmoteSets | undefined,
    loadBTTVEmotes: boolean,
    loadFFZEmotes: boolean
  ): Promise<Readonly<PersonalEmoteMatcherConstructor>> {
    const constructor_ = new PersonalEmoteMatcherConstructor(
      guildId,
      personalEmoteSets,
      loadBTTVEmotes,
      loadFFZEmotes
    );

    await Promise.all(
      [
        constructor_.#sevenTVPersonal,
        constructor_.#bttvPersonal,
        constructor_.#ffzPersonal,
        ...constructor_.#addedEmotesJson
      ].map(async (source) => source?.load())
    );
    return constructor_;
  }

  /** Returns the new emote matcher, or undefined if the sets are the same as before. */
  public async changePersonalEmoteSets(
    personalEmoteSets: PersonalEmoteSets
  ): Promise<Readonly<EmoteMatcher> | undefined> {
    const changed = this.#setPersonalEmoteSets(personalEmoteSets);
    if (changed.length === 0) return undefined;

    await refreshAll(changed);
    return this.constructEmoteMatcher();
  }

  /** Builds from the emotes at hand, without the network. */
  public constructEmoteMatcher(): Readonly<EmoteMatcher> {
    const { sevenTVGlobal, bttvGlobal, ffzGlobal, twitchGlobal } =
      GlobalEmoteMatcherConstructor.instance;

    const addedEmotes = [...this.#addedEmotes.values()].flatMap(({ alias, json: { value } }) =>
      value === undefined ? [] : [{ ...value, name: alias ?? value.name }]
    );

    return new EmoteMatcher(
      sevenTVGlobal,
      bttvGlobal,
      ffzGlobal,
      twitchGlobal,
      this.#sevenTVPersonal?.value,
      this.#bttvPersonal?.value,
      this.#ffzPersonal?.value,
      addedEmotes
    );
  }

  /** Returns whether any emotes changed. */
  public async refreshSevenTVPersonalEmotes(): Promise<boolean> {
    return refreshAll([this.#sevenTVPersonal]);
  }

  /** Returns whether any emotes changed. */
  public async refreshBTTVAndFFZPersonalEmotes(): Promise<boolean> {
    return refreshAll([this.#bttvPersonal, this.#ffzPersonal]);
  }

  /** Returns whether any emotes changed. */
  public async refreshAddedEmotes(): Promise<boolean> {
    return refreshAll(this.#addedEmotesJson);
  }

  /** Fetches the emote and returns it under its alias. */
  public async addSevenTVEmoteNotInSet(addedEmote: AddedEmote): Promise<SevenTVEmoteNotInSet> {
    const { url, alias } = addedEmote;
    const json = personalJson<SevenTVEmoteNotInSet>(url, isSevenTV);
    this.#addedEmotes.set(url, { alias, json });

    await json.refresh();
    const { value } = json;
    if (value === undefined) throw new Error(`Cannot get the emote ${url}`);
    return { ...value, name: alias ?? value.name };
  }

  public removeSevenTVEmoteNotInSet(addedEmote: AddedEmote): void {
    this.#addedEmotes.delete(addedEmote.url);
  }

  // Returns the sets that are different from before.
  #setPersonalEmoteSets(
    personalEmoteSets: PersonalEmoteSets
  ): readonly (Readonly<CachedJson<unknown>> | undefined)[] {
    const old = this.#personalEmoteSets;
    const { sevenTv, bttv, ffz } = personalEmoteSets;
    this.#personalEmoteSets = personalEmoteSets;

    const changed: (Readonly<CachedJson<unknown>> | undefined)[] = [];
    if (sevenTv !== (old?.sevenTv ?? null)) {
      this.#sevenTVPersonal =
        sevenTv !== null ? personalJson<SevenTVEmoteSet>(sevenTv, isSevenTV) : undefined;
      changed.push(this.#sevenTVPersonal);
    }
    if (bttv !== (old?.bttv ?? null)) {
      this.#bttvPersonal =
        this.#loadBTTVEmotes && bttv !== null ?
          personalJson<BTTVPersonalEmotes>(
            bttv,
            (json) => isObject(json) && Array.isArray(json['channelEmotes'])
          )
        : undefined;
      changed.push(this.#bttvPersonal);
    }
    if (ffz !== (old?.ffz ?? null)) {
      this.#ffzPersonal =
        this.#loadFFZEmotes && ffz !== null ?
          personalJson<FFZPersonalEmotes>(
            ffz,
            (json) => isFFZ(json) && isObject((json as JsonObject)['room'])
          )
        : undefined;
      changed.push(this.#ffzPersonal);
    }
    return changed;
  }
}
