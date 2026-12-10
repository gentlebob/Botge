/** @format */

import type { ChatInputCommandInteraction } from 'discord.js';

import {
  getOptionValue,
  getOptionValueWithoutUndefined
} from '../../utils/public/get-option-value.ts';
import { logError } from '../../utils/public/log-error.ts';
import { createLlmResponse } from '../../api/llm.ts';
import { llmConfig, withEmojiInstruction } from '../../api/config/llm-config.ts';
import type { ReadonlyOpenAI, OpenAIResponseInput } from '../../types.ts';
import type { Guild } from '../../modules/discord/guild.ts';

const MAX_DISCORD_MESSAGE_LENGTH = 2000 as const;

export function chatgptHandler(openai: ReadonlyOpenAI | undefined) {
  return async (
    interaction: ChatInputCommandInteraction,
    guild: Readonly<Guild>
  ): Promise<void> => {
    if (openai === undefined) {
      await interaction.reply('ChatGPT command is not available right now.');
      return;
    }

    const config = llmConfig.chatgpt;
    const defer = interaction.deferReply();
    try {
      const prompt = getOptionValueWithoutUndefined<string>(interaction, 'prompt');
      const image = getOptionValue<string>(interaction, 'image');
      const instructions = ((): string => {
        const instruction = getOptionValue<string>(interaction, 'instruction');

        return withEmojiInstruction(
          config,
          instruction === 'No instruction.' ? '' : config.instructions
        );
      })();

      if (image !== undefined) {
        if (image.split(/\s+/).length !== 1) {
          await defer;
          await interaction.editReply('Please provide only one link.');
          return;
        }

        try {
          new URL(image);
        } catch {
          await defer;
          await interaction.editReply('Please provide a valid link.');
          return;
        }
      }

      // TODO: detect if img is png, jpg, webp, or non animated gif

      const input = ((): OpenAIResponseInput => {
        const inputImage: OpenAIResponseInput | undefined =
          image !== undefined ?
            [
              { role: 'user', content: prompt },
              {
                role: 'user',
                content: [{ type: 'input_image', image_url: image, detail: config.imageDetail }]
              }
            ]
          : undefined;

        return inputImage ?? [{ role: 'user', content: prompt }];
      })();

      const messageContent = await createLlmResponse(
        openai,
        config,
        input,
        instructions,
        interaction.user.id,
        'chatgpt',
        interaction.channelId
      );
      const reply =
        messageContent.length > MAX_DISCORD_MESSAGE_LENGTH ?
          messageContent.slice(0, MAX_DISCORD_MESSAGE_LENGTH - 5) + ' ...'
        : messageContent;
      await defer;
      await interaction.editReply(reply);
    } catch (error) {
      logError(error, 'Error at chatgpt');

      await defer;
      await interaction.editReply('Failed to ChatGPT.');
    }
  };
}
