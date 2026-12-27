/** @format */

import { Collection, type ButtonInteraction, type Client } from 'discord.js';
import { expect, test, vi } from 'vitest';

import { buttonHandler } from 'src/handlers/interaction-handlers/button.ts';
import { getCustomId } from 'src/modules/message-builders/base.ts';
import {
  SEND_CLIP_BUTTON_BASE_CUSTOM_ID,
  TwitchClipMessageBuilder
} from 'src/modules/message-builders/twitch-clip-message-builder.ts';
import type { Guild } from 'src/modules/discord/guild.ts';
import type { DatabaseManager } from 'src/modules/bot/database-manager.ts';
import type { MessageBuilderManager } from 'src/modules/bot/message-builder-manager.ts';

test('Send posts the clip for someone without saved Botge settings', async () => {
  const send = vi.fn();
  const channel = { send, permissionsFor: (): object => ({ has: (): boolean => true }) };
  const client = {
    user: { id: 'bot' },
    channels: { cache: new Collection([['channel', channel]]) }
  } as unknown as Client;
  const interaction = {
    customId: getCustomId(
      SEND_CLIP_BUTTON_BASE_CUSTOM_ID,
      TwitchClipMessageBuilder.messageBuilderType,
      0
    ),
    channelId: 'channel',
    guild: { members: { cache: new Collection([['bot', { id: 'bot' }]]) } },
    user: { id: 'person' },
    deferUpdate: vi.fn()
  } as unknown as ButtonInteraction;
  const builders = {
    twitchClipMessageBuilders: [
      {
        counter: 0,
        interaction: { user: { id: 'person' } },
        currentWithSentBy: (): object => ({ content: 'clip' })
      }
    ]
  } as unknown as Readonly<MessageBuilderManager>;

  await buttonHandler(
    client,
    {} as unknown as Readonly<Guild>,
    undefined,
    builders,
    {} as unknown as Readonly<DatabaseManager>
  )(interaction);

  expect(send).toHaveBeenCalledOnce();
});
