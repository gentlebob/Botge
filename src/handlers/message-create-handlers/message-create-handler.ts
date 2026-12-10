/** @format */

import type { OmitPartialGroupDMChannel, Message } from 'discord.js';

import { ollamaConfig } from '../../api/config/ollama-config.ts';
import type { CachedUrl } from '../../api/cached-url.ts';
import { EMOTE_COMMAND_IDENTIFIER, emotesHandler } from '../command-handlers/emote.ts';
import { logError } from '../../utils/public/log-error.ts';
import type { Guild } from '../../modules/discord/guild.ts';
import type { User } from '../../modules/discord/user.ts';

import { ollamaMessageCreateHandler } from './ollama-message-create-handler.ts';
import { repostDetectionMessageCreateHandler } from './repost-detection-message-create-handler.ts';

export function messageCreateHandler(clientUserId: string | null) {
  return async (
    cachedUrl: Readonly<CachedUrl>,
    message: OmitPartialGroupDMChannel<Message>,
    guild: Readonly<Guild>,
    users: readonly Readonly<User>[]
  ): Promise<void> => {
    try {
      const { content } = message;
      if (content[EMOTE_COMMAND_IDENTIFIER.length] === ' ') return;

      if (content.startsWith(EMOTE_COMMAND_IDENTIFIER))
        await emotesHandler(cachedUrl)(guild, users, false, undefined, message);

      // A repost gets the repost reply only, not an AI reply as well.
      const reposted = await repostDetectionMessageCreateHandler(message).catch(
        (error: unknown) => {
          logError(error, 'Error at repostDetectionMessageCreateHandler');
          return false;
        }
      );
      if (reposted) return;

      if (clientUserId !== null && ollamaConfig.enabled)
        await ollamaMessageCreateHandler(message, clientUserId);
    } catch (error) {
      logError(error, 'Error at messageCreateHandler');
    }
  };
}
