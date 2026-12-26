/** @format */

import type { ChatInputCommandInteraction } from 'discord.js';

import type { ChatService } from '../../modules/chat/chat-service.ts';
import { renderLeaderboard } from '../../modules/chat/tag-leaderboard.ts';
import type { Guild } from '../../modules/discord/guild.ts';
import { logError } from '../../utils/public/log-error.ts';

export function taggerHandler(chat: Readonly<ChatService> | undefined) {
  return async (interaction: ChatInputCommandInteraction, guild: Readonly<Guild>): Promise<void> => {
    const defer = interaction.deferReply();
    try {
      const channelIds = [...(interaction.guild?.channels.cache.keys() ?? [])];
      const content = (await chat?.tags.show(guild.id, channelIds)) ?? renderLeaderboard([]);
      await defer;
      await interaction.editReply({ content, allowedMentions: { parse: [] } });
    } catch (error) {
      logError(error, 'Error at taggerHandler');
      await defer;
      await interaction.editReply('Failed to show the leaderboard.');
    }
  };
}
