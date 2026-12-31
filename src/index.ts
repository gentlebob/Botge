/** @format */

// Copyright (c) 2026 MrewyOrg. All rights reserved. Licensed under the MIT license.
// See LICENSE.txt in the project root for license information.

/**
 * Search emotes, clips, use zero-width emotes and other such commands.
 *
 * @remarks
 * Initializes the {@link Bot} object, registers its listeners and starts it.
 *
 * @packageDocumentation
 */

import { readdir, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { scheduleJob } from 'node-schedule';
import { join } from 'node:path';
import { ensureDir, type Dirent } from 'fs-extra';

import { Meilisearch } from 'meilisearch';
import { DeepLClient } from 'deepl-node';
import OpenAI from 'openai';
import { Client, GatewayIntentBits, Partials } from 'discord.js';
import { getVoiceConnections } from '@discordjs/voice';

import { BroadcasterNameAndPersonalEmoteSetsDatabase } from './database/broadcaster-name-and-personal-emote-sets-database.ts';
import { PermittedRoleIdsDatabase } from './database/permitted-role-ids-database.ts';
import { AddedEmotesDatabase } from './database/added-emotes-database.ts';
import { PingsDatabase } from './database/pings-database.ts';
import { ApiCacheDatabase } from './database/api-cache-database.ts';
import { RepostDatabase } from './database/repost-database.ts';
import { UsersDatabase } from './database/users-database.ts';
import { ChatDatabase } from './database/chat-database.ts';

// import { newRedditApi } from './utils/constructors/new-reddit-api.ts';
import { newTwitchApi } from './utils/constructors/new-twitch-api.ts';
import { newGuild } from './utils/constructors/new-guild.ts';
import { registerPings } from './utils/public/register-pings.ts';
import { logError } from './utils/public/log-error.ts';

import { REPOST_WINDOW_MS } from './modules/repost-detection/repost-detection.ts';

import { TwitchClipsMeilisearch } from './api/twitch-clips-meilisearch.ts';
import { CachedUrl } from './api/cached-url.ts';
import { llmConfig } from './api/config/llm-config.ts';

import { DatabaseManager } from './modules/bot/database-manager.ts';
import { ApiManager } from './modules/bot/api-manager.ts';
import { Bot } from './modules/bot/bot.ts';

import { GlobalEmoteMatcherConstructor } from './modules/emote-matcher/emote-matcher-constructor.ts';
import type { PersonalEmoteSets } from './modules/emote-matcher/personal-emote-sets.ts';

import type { Guild } from './modules/discord/guild.ts';
import { User } from './modules/discord/user.ts';

import { updateCommands } from './utils/modules/discord/update-commands.ts';

import type {
  BotgeConfig,
  ReadonlyOpenAI,
  ReadonlyDeepLClient,
  LlmClients,
  LlmCommandConfig
} from './types.ts';

import { DATABASE_DIR, TMP_DIR } from './directory-paths.ts';

const botgeConfig = ((): BotgeConfig => {
  const BOTGE_CONFIG_PATH = 'botge.config.json' as const;

  if (!existsSync(BOTGE_CONFIG_PATH)) throw new Error(`No ${BOTGE_CONFIG_PATH} found.`);

  return JSON.parse(readFileSync(BOTGE_CONFIG_PATH, 'utf8')) as BotgeConfig;
})();

process.env['AUTOCOMPLETE_ONLY_7TV_PERSONAL'] = String(
  botgeConfig.general.autoCompleteOnly7TVPersonal
);

const DATABASE_PATHS = {
  addedEmotes: `${DATABASE_DIR}/addedEmotes.sqlite`,
  pings: `${DATABASE_DIR}/pings.sqlite`,
  permitRoleIds: `${DATABASE_DIR}/permitRoleIds.sqlite`,
  broadcasterNameAndPersonalEmoteSets: `${DATABASE_DIR}/broadcasterNameAndPersonalEmoteSets.sqlite`,
  users: `${DATABASE_DIR}/users.sqlite`,
  apiCache: `${DATABASE_DIR}/apiCache.sqlite`,
  repostDetection: `${DATABASE_DIR}/repostDetection.sqlite`,
  chat: `${DATABASE_DIR}/chat.sqlite`
} as const;
const COMMANDS_PATH = `${DATABASE_DIR}/commands.txt` as const;

/**
 * Ensures that directories exist.
 *
 * @remarks
 *
 * Deletes everything in the {@link TMP_DIR} directory, but not the directory itself.
 */
await (async (): Promise<void> => {
  await ensureDir(DATABASE_DIR);
  await ensureDir(TMP_DIR);

  await Promise.all(
    (await readdir(TMP_DIR, { withFileTypes: true }))
      .filter((dirent: Readonly<Dirent>) => dirent.isDirectory())
      .map((dirent: Readonly<Dirent>) => dirent.name)
      .map(async (dir) => rm(join(TMP_DIR, dir), { recursive: true }))
  );
})();

/**
 * The central {@link Bot} object.
 *
 * @remarks
 *
 * Gets the environmental variables and constructs each object based on them.
 */
const bot = await (async (): Promise<Readonly<Bot>> => {
  const llmApiKeys = {
    chatgpt: process.env[llmConfig.chatgpt.apiKeyEnv],
    explain: process.env[llmConfig.explain.apiKeyEnv],
    chat: llmConfig.chat.enabled ? process.env[llmConfig.chat.apiKeyEnv] : undefined
  };
  const {
    DEEPL_API_KEY,
    TWITCH_CLIENT_ID,
    TWITCH_SECRET,
    // REDDIT_CLIENT_ID,
    // REDDIT_SECRET,
    MEILISEARCH_HOST,
    MEILI_MASTER_KEY,
    LOCAL_CACHE_BASE
  } = process.env;

  Reflect.deleteProperty(process.env, llmConfig.chatgpt.apiKeyEnv);
  Reflect.deleteProperty(process.env, llmConfig.explain.apiKeyEnv);
  if (llmConfig.chat.enabled) Reflect.deleteProperty(process.env, llmConfig.chat.apiKeyEnv);
  delete process.env['DEEPL_API_KEY'];
  delete process.env['TWITCH_CLIENT_ID'];
  delete process.env['TWITCH_SECRET'];
  delete process.env['REDDIT_CLIENT_ID'];
  delete process.env['REDDIT_SECRET'];
  delete process.env['MEILISEARCH_HOST'];
  delete process.env['MEILI_MASTER_KEY'];
  delete process.env['LOCAL_CACHE_BASE'];

  //client
  const client: Client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent
    ],
    // Without this, edits/deletes of messages that fell out of the message
    // cache emit no events, and the repost database would keep stale entries.
    partials: [Partials.Message]
  });

  //apiManager
  const twitchClipsMeiliSearch: Readonly<TwitchClipsMeilisearch> | undefined =
    MEILISEARCH_HOST !== undefined && MEILI_MASTER_KEY !== undefined ?
      new TwitchClipsMeilisearch(
        new Meilisearch({ host: MEILISEARCH_HOST, apiKey: MEILI_MASTER_KEY })
      )
    : undefined;

  /*
  const redditApi =
    REDDIT_CLIENT_ID !== undefined && REDDIT_SECRET !== undefined
      ? newRedditApi(REDDIT_CLIENT_ID, REDDIT_SECRET)
      : undefined;
  */
  const twitchApi =
    TWITCH_CLIENT_ID !== undefined && TWITCH_SECRET !== undefined ?
      newTwitchApi(TWITCH_CLIENT_ID, TWITCH_SECRET)
    : undefined;

  const cachedUrl: Readonly<CachedUrl> = new CachedUrl(LOCAL_CACHE_BASE);

  const deepLClient: ReadonlyDeepLClient | undefined =
    DEEPL_API_KEY !== undefined ? new DeepLClient(DEEPL_API_KEY) : undefined;
  const newLlmClient = (
    apiKey: string | undefined,
    config: Pick<LlmCommandConfig, 'baseUrl' | 'headers'>,
    limits: Readonly<{ timeout: number; maxRetries?: number }> = { timeout: 60_000 }
  ): ReadonlyOpenAI | undefined =>
    apiKey !== undefined ?
      new OpenAI({ apiKey, baseURL: config.baseUrl, defaultHeaders: config.headers, ...limits })
    : undefined;
  const openai: LlmClients = {
    chatgpt: newLlmClient(llmApiKeys.chatgpt, llmConfig.chatgpt),
    explain: newLlmClient(llmApiKeys.explain, llmConfig.explain),
    // OpenCode Go sometimes holds a request for minutes, and the same one sent again is answered in
    // seconds. So chat asks again soon, then moves on to the fallbacks.
    chat:
      llmConfig.chat.enabled ?
        newLlmClient(llmApiKeys.chat, llmConfig.chat, { timeout: 20_000, maxRetries: 1 })
      : undefined
  };
  if (llmConfig.chat.enabled && openai.chat === undefined)
    console.warn(`⚠️  Chat is enabled but ${llmConfig.chat.apiKeyEnv} is not set; chat is off.`);

  const apiManager: Readonly<ApiManager> = new ApiManager(
    twitchClipsMeiliSearch,
    // await redditApi,
    await twitchApi,
    cachedUrl,
    deepLClient,
    openai
  );

  //databaseManager
  const broadcasterNameAndPersonalEmoteSetsDatabase: Readonly<BroadcasterNameAndPersonalEmoteSetsDatabase> =
    new BroadcasterNameAndPersonalEmoteSetsDatabase(
      DATABASE_PATHS.broadcasterNameAndPersonalEmoteSets
    );
  const permittedRoleIdsDatabase: Readonly<PermittedRoleIdsDatabase> = new PermittedRoleIdsDatabase(
    DATABASE_PATHS.permitRoleIds
  );
  const addedEmotesDatabase: Readonly<AddedEmotesDatabase> = new AddedEmotesDatabase(
    DATABASE_PATHS.addedEmotes
  );

  const apiCacheDatabase: Readonly<ApiCacheDatabase> = new ApiCacheDatabase(
    DATABASE_PATHS.apiCache
  );

  const usersDatabase: Readonly<UsersDatabase> = new UsersDatabase(DATABASE_PATHS.users);
  const pingsDatabase: Readonly<PingsDatabase> = new PingsDatabase(DATABASE_PATHS.pings);
  const repostDatabase: Readonly<RepostDatabase> = new RepostDatabase(
    DATABASE_PATHS.repostDetection,
    REPOST_WINDOW_MS
  );
  const chatDatabase: Readonly<ChatDatabase> | undefined =
    llmConfig.chat.enabled ? new ChatDatabase(DATABASE_PATHS.chat) : undefined;

  const databaseManager: Readonly<DatabaseManager> = new DatabaseManager(
    broadcasterNameAndPersonalEmoteSetsDatabase,
    permittedRoleIdsDatabase,
    addedEmotesDatabase,
    apiCacheDatabase,
    repostDatabase,
    pingsDatabase,
    usersDatabase,
    chatDatabase
  );

  //guilds
  // ! needed for newGuild
  await GlobalEmoteMatcherConstructor.createInstance(
    await twitchApi,
    addedEmotesDatabase,
    apiCacheDatabase,
    botgeConfig.general.load7TVGlobalEmotes,
    botgeConfig.general.loadBTTVEmotes,
    botgeConfig.general.loadFFZEmotes,
    botgeConfig.general.loadTwitchEmotes
  );

  const guilds: readonly Readonly<Guild>[] = await Promise.all(
    broadcasterNameAndPersonalEmoteSetsDatabase
      .getAllBroadcasterNamesAndPersonalEmoteSets()
      .entries()
      .toArray()
      .map(
        async ([guildId, [broadcasterName, personalEmoteSets]]: readonly [
          string,
          readonly [string | null, PersonalEmoteSets]
        ]) => {
          return newGuild(
            guildId,
            broadcasterName,
            personalEmoteSets,
            databaseManager,
            apiManager,
            botgeConfig.general.loadBTTVEmotes,
            botgeConfig.general.loadFFZEmotes
          );
        }
      )
  );

  //users
  const users: readonly Readonly<User>[] = usersDatabase.getAllUsers().map((databaseUser) => {
    const { guildId } = databaseUser;
    const enableEmoteBorder =
      databaseUser.enableEmoteBorder !== null ? Boolean(databaseUser.enableEmoteBorder) : undefined;
    const emoteBorderColor = databaseUser.emoteBorderColor ?? undefined;
    // const emoteBorderOpacity = databaseUser.emoteBorderOpacity ?? undefined;

    if (guildId === null)
      return new User(databaseUser.userId, undefined, enableEmoteBorder, emoteBorderColor);

    const guild = guilds.find((guild_) => guild_.id === guildId);
    if (guild === undefined) throw new Error('Undefined guild while searching for guild for user.');

    return new User(databaseUser.userId, guild, enableEmoteBorder, emoteBorderColor);
  });

  Bot.createInstance(client, apiManager, databaseManager, guilds, users);
  return Bot.instance;
})();

// Docker kills the bot 10 seconds after asking it to stop.
const SHUTDOWN_TIMEOUT_MS = 5000 as const;

let shuttingDown = false;

/**
 * Leaves Discord and exits. The databases are closed last, on exit, as handlers may still use them.
 */
async function shutdown(signal: string): Promise<void> {
  console.log(`received ${signal}`);
  if (shuttingDown) return;
  shuttingDown = true;

  setTimeout(() => {
    console.log('Leaving Discord took too long.');
    process.exit(0);
  }, SHUTDOWN_TIMEOUT_MS);

  try {
    getVoiceConnections().forEach((connection) => {
      connection.destroy();
    });
    await bot.client.destroy();
  } catch (error) {
    logError(error, 'Error at shutdown - leaving Discord');
  }

  process.exit(0);
}

process.on('exit', (): void => {
  console.log('exiting');

  try {
    bot.dataBaseManager.closeDatabases();
  } catch (error) {
    logError(error, 'Error at exit - closing databases');
  }
});

process.on('SIGINT', (signal): void => {
  void shutdown(signal);
});

process.on('SIGTERM', (signal): void => {
  void shutdown(signal);
});

process.on('uncaughtException', (error: Readonly<Error>): void => {
  logError(error, `uncaughtException`);
});

process.on('unhandledRejection', (error): void => {
  logError(error, 'unhandledRejection');
});

async function refreshGlobalEmotes(): Promise<void> {
  const changed = await GlobalEmoteMatcherConstructor.instance.refreshGlobalEmotes();
  if (!changed) return;

  for (const guild of bot.guilds) guild.rebuildEmoteMatcher();
}

async function refreshClips(): Promise<void> {
  const { twitchApi, twitchClipsMeilisearch } = bot.apiManager;

  await Promise.all(
    bot.guilds.map(async (guild) => {
      await twitchClipsMeilisearch?.ensureIndex(guild.id);
      await guild.refreshClips(twitchApi);
    })
  );
}

/**
 * Updates what startup took from disk. The bot is already online meanwhile.
 */
async function refreshAfterStartup(): Promise<void> {
  const { twitchApi, twitchClipsMeilisearch } = bot.apiManager;

  const uniqueCreatorNamesAndGameIds = Promise.all(
    bot.guilds.map(async (guild) => {
      await twitchClipsMeilisearch?.ensureIndex(guild.id);
      await guild.refreshUniqueCreatorNamesAndGameIds();
    })
  ).catch((error: unknown) => {
    logError(error, 'Error at startup - reading clips');
  });

  try {
    await twitchApi?.validateAndGetNewAccessTokenIfInvalid();
  } catch (error) {
    logError(error, 'Error at startup - validating the Twitch access token');
  }

  await refreshGlobalEmotes();
  await Promise.all(
    bot.guilds.flatMap((guild) => [
      guild.refreshSevenTVEmotes(),
      guild.refreshBTTVAndFFZEmotes(),
      guild.refreshAddedEmotes()
    ])
  );
  console.log('Checked for emote updates.');

  await uniqueCreatorNamesAndGameIds;
  if (botgeConfig.general.updateClipsOnStartup) await refreshClips();
}

scheduleJob('0 */4 * * * *', () => {
  bot.messageBuilderManager.cleanupMessageBuilders();
});

scheduleJob('0 */20 * * * *', async () => {
  await Promise.all(bot.guilds.map(async (guild) => guild.refreshSevenTVEmotes()));
});

// update every hour, in the 54th minute 0th second
// this is because of the 300 second timeout of fetch + 1 minute, so twitch api is validated before use
scheduleJob('0 54 * * * *', async () => {
  await bot.apiManager.twitchApi?.validateAndGetNewAccessTokenIfInvalid();
});
/*
scheduleJob('0 54 * * * *', async () => {
  await bot.apiManager.redditApi?.validateAndGetNewAccessTokenIfInvalid();
});
*/

scheduleJob('0 */2 * * *', refreshClips);

scheduleJob('6 */6 * * *', async () => {
  await Promise.all(bot.guilds.map(async (guild) => guild.refreshBTTVAndFFZEmotes()));
});

scheduleJob('30 * * * *', () => {
  bot.dataBaseManager.repostDatabase.prune(Date.now());
});

scheduleJob('12 */12 * * *', refreshGlobalEmotes);

scheduleJob('24 5 * * *', async () => {
  await Promise.all(bot.guilds.map(async (guild) => guild.refreshAddedEmotes()));
});

bot.registerListeners(botgeConfig.general.joinVoiceChannels);
await updateCommands(
  COMMANDS_PATH,
  botgeConfig.general.activeSlashCommands,
  botgeConfig.general.activeContextMenuCommands
);
await bot.client.login(process.env['DISCORD_TOKEN']);
delete process.env['DISCORD_TOKEN'];
void refreshAfterStartup();
await registerPings(bot.client, bot.dataBaseManager.pingsDatabase, bot.scheduledJobs);
