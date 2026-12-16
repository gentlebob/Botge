/** @format */

import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js';

import { getOptionValue } from '../../utils/public/get-option-value.ts';
import { logError } from '../../utils/public/log-error.ts';
import type { RepostDatabase } from '../../database/repost-database.ts';
import type { Guild } from '../../modules/discord/guild.ts';
import {
  parseUserMention,
  formatReposterCount,
  formatTopReposters,
  TOP_REPOSTERS_LIMIT
} from '../../modules/repost-detection/reposter-messages.ts';

/**
 * With a user mention: that user's repost count. Without: the guild's top
 * reposters. Mentions are shown as tags but never notify anyone.
 */
export function reposterHandler(repostDatabase: Readonly<RepostDatabase>) {
  return async (
    interaction: ChatInputCommandInteraction,
    guild: Readonly<Guild>
  ): Promise<void> => {
    try {
      const user = getOptionValue<string>(interaction, 'user');

      if (user === undefined) {
        await interaction.reply({
          content: formatTopReposters(
            repostDatabase.getTopReposters(guild.id, TOP_REPOSTERS_LIMIT)
          ),
          allowedMentions: { parse: [] }
        });
        return;
      }

      const userId = parseUserMention(user);
      if (userId === undefined) {
        await interaction.reply({
          content: 'That is not a user. Mention someone, like @name.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.reply({
        content: formatReposterCount(userId, repostDatabase.getRepostCount(guild.id, userId)),
        allowedMentions: { parse: [] }
      });
    } catch (error) {
      logError(error, 'Error at reposterHandler');

      await interaction.reply({
        content: 'Something went wrong. Please try again later.',
        flags: MessageFlags.Ephemeral
      });
    }
  };
}
