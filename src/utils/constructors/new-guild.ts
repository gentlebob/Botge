/** @format */

import type { DatabaseManager } from '../../modules/bot/database-manager.ts';
import type { ApiManager } from '../../modules/bot/api-manager.ts';

import { PersonalEmoteMatcherConstructor } from '../../modules/emote-matcher/emote-matcher-constructor.ts';

import type { PersonalEmoteSets } from '../../modules/emote-matcher/personal-emote-sets.ts';

import { Guild } from '../../modules/discord/guild.ts';
import { logError } from '../public/log-error.ts';

export async function newGuild(
  guildId: string,
  broadcasterName: string | null,
  personalEmoteSets: PersonalEmoteSets | undefined,
  databaseManager: Readonly<DatabaseManager>,
  apiManager: Readonly<ApiManager>,
  loadBTTVEmotes: boolean,
  loadFFZEmotes: boolean
): Promise<Readonly<Guild>> {
  const { permittedRoleIdsDatabase, addedEmotesDatabase } = databaseManager;
  const { twitchClipsMeilisearch } = apiManager;

  permittedRoleIdsDatabase.createTable(guildId);
  addedEmotesDatabase.createTable(guildId);

  const settingsPermittedRoleIds = permittedRoleIdsDatabase.getSettingsPermittedRoleIds(guildId);
  const addEmotePermittedRoleIds = permittedRoleIdsDatabase.getAddEmotePermittedRoleIds(guildId);
  const addEmotePermitNoRole = permittedRoleIdsDatabase.getAddEmotePermitNoRole(guildId);

  const personalEmoteMatcherConstructor = await PersonalEmoteMatcherConstructor.create(
    guildId,
    personalEmoteSets,
    loadBTTVEmotes,
    loadFFZEmotes
  );

  // Only clips need the index, so don't make the guild wait for Meilisearch.
  twitchClipsMeilisearch?.ensureIndex(guildId).catch((error: unknown) => {
    logError(error, 'Error at ensuring the clips index');
  });

  return new Guild(
    guildId,
    broadcasterName,
    twitchClipsMeilisearch?.getIndex(guildId),
    personalEmoteMatcherConstructor.constructEmoteMatcher(),
    personalEmoteMatcherConstructor,
    settingsPermittedRoleIds,
    addEmotePermittedRoleIds,
    addEmotePermitNoRole
  );
}
