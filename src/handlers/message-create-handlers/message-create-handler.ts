/** @format */

import type { OmitPartialGroupDMChannel, Message } from 'discord.js';

import { llmConfig } from '../../api/config/llm-config.ts';
import type { CachedUrl } from '../../api/cached-url.ts';
import type { RepostDatabase } from '../../database/repost-database.ts';
import { EMOTE_COMMAND_IDENTIFIER, emotesHandler } from '../command-handlers/emote.ts';
import { logError } from '../../utils/public/log-error.ts';
import type { Guild } from '../../modules/discord/guild.ts';
import type { User } from '../../modules/discord/user.ts';
import type { ChatService } from '../../modules/chat/chat-service.ts';
import type { ReadonlyOpenAI } from '../../types.ts';

import { chatMessageCreateHandler } from './chat-message-create-handler.ts';
import { repostDetectionMessageCreateHandler } from './repost-detection-message-create-handler.ts';

export function messageCreateHandler(
  chatClient: ReadonlyOpenAI | undefined,
  chat: Readonly<ChatService> | undefined
) {
  return async (
    cachedUrl: Readonly<CachedUrl>,
    message: OmitPartialGroupDMChannel<Message>,
    guild: Readonly<Guild>,
    users: readonly Readonly<User>[],
    repostDatabase: Readonly<RepostDatabase>
  ): Promise<void> => {
    try {
      const { content } = message;

      // "+emote" is an emote command; "+ text" is not.
      if (
        content.startsWith(EMOTE_COMMAND_IDENTIFIER)
        && content[EMOTE_COMMAND_IDENTIFIER.length] !== ' '
      )
        await emotesHandler(cachedUrl)(guild, users, false, undefined, message);

      // A repost gets the repost reply only, not an AI reply as well.
      const reposted = await repostDetectionMessageCreateHandler(message, repostDatabase).catch(
        (error: unknown) => {
          logError(error, 'Error at repostDetectionMessageCreateHandler');
          return false;
        }
      );
      if (reposted) return;

      if (llmConfig.chat.enabled && chatClient !== undefined && chat !== undefined)
        await chatMessageCreateHandler(message, chat, chatClient);
    } catch (error) {
      logError(error, 'Error at messageCreateHandler');
    }
  };
}
