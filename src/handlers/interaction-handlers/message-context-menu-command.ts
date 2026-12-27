/** @format */

import type { MessageContextMenuCommandInteraction } from 'discord.js';

import type { OpenAIResponseInput } from '../../types.ts';

import { logError } from '../../utils/public/log-error.ts';
import { createLlmResponse } from '../../api/llm.ts';
import { llmConfig, withEmojiInstruction } from '../../api/config/llm-config.ts';

import { draftFromMessage } from '../../modules/chat/message-to-entry.ts';
import { CONTEXT_MENU_COMMAND_NAMES } from '../../modules/discord/commands.ts';
import type { ApiManager } from '../../modules/bot/api-manager.ts';

const MAX_DISCORD_MESSAGE_LENGTH = 2000 as const;

export function messageContextMenuCommandHandler(apiManager: Readonly<ApiManager>) {
  return async (interaction: MessageContextMenuCommandInteraction): Promise<void> => {
    const defer = interaction.deferReply();

    try {
      if (interaction.commandName === CONTEXT_MENU_COMMAND_NAMES.explain) {
        const openai = apiManager.openai.explain;

        if (openai === undefined) {
          await defer;
          await interaction.editReply('ChatGPT command is not available right now.');
          return;
        }

        const { explain } = llmConfig;
        const instructions = withEmojiInstruction(explain, explain.instructions);

        const { text, links, images } = draftFromMessage(interaction.targetMessage, Infinity);
        const content = [
          text,
          ...links.flatMap(({ author, title, description }) => [author, title, description])
        ]
          .filter(Boolean)
          .join('\n');
        const input: OpenAIResponseInput = [
          {
            role: 'user',
            content: explain.prompt.replaceAll('{content}', () =>
              content !== '' ? `"${content}"` : ''
            )
          }
        ];
        if (images.length > 0)
          input.push({
            role: 'user',
            content: images.map(({ url }) => ({
              type: 'input_image',
              image_url: url,
              detail: explain.imageDetail
            }))
          });

        const messageContent = await createLlmResponse(
          openai,
          explain,
          input,
          instructions,
          interaction.user.id,
          'explain',
          interaction.channelId
        );
        const reply =
          messageContent.length > MAX_DISCORD_MESSAGE_LENGTH ?
            messageContent.slice(0, MAX_DISCORD_MESSAGE_LENGTH - 5) + ' ...'
          : messageContent;

        await defer;
        await interaction.editReply(reply);
      } else if (interaction.commandName === CONTEXT_MENU_COMMAND_NAMES.translate) {
        const { deepLClient } = apiManager;

        if (deepLClient === undefined) {
          await defer;
          await interaction.editReply('Translate is not available right now.');
          return;
        }

        const { content } = interaction.targetMessage;

        const textResult = await deepLClient.translateText(content, null, 'en-US', {
          modelType: 'prefer_quality_optimized',
          formality: 'default'
        });

        await defer;
        await interaction.editReply(textResult.text);
      }
    } catch (error) {
      logError(error, 'Error at contextMenuCommandHandler');

      await defer;
      await interaction.editReply('Failed to provide output.');
    }
  };
}
