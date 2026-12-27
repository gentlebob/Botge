/** @format */

import { Collection } from 'discord.js';
import { expect, test, vi } from 'vitest';

vi.mock('src/api/llm.ts', () => ({
  createLlmResponse: async (
    client: { readonly ask: (input: unknown) => Promise<string> },
    _config: unknown,
    input: unknown
  ): Promise<string> => await client.ask(input)
}));
vi.mock('src/api/config/llm-config.ts', () => ({
  llmConfig: { explain: { prompt: 'Explain {content}', instructions: '', imageDetail: 'low' } },
  withEmojiInstruction: (): string => ''
}));

const { messageContextMenuCommandHandler } =
  await import('src/handlers/interaction-handlers/message-context-menu-command.ts');

type Input = readonly { readonly content: unknown }[];

async function explain(target: object): Promise<Input> {
  const ask = vi.fn().mockResolvedValue('ok');
  await messageContextMenuCommandHandler({ openai: { explain: { ask } } } as never)({
    commandName: 'Explain',
    user: { id: 'u1' },
    channelId: 'c1',
    deferReply: vi.fn(),
    editReply: vi.fn(),
    targetMessage: {
      id: 'm1',
      content: '',
      author: { id: 'u2', username: 'someone' },
      attachments: new Collection(),
      embeds: [],
      stickers: new Collection(),
      reference: null,
      mentions: {
        users: new Collection([['5', { id: '5', username: 'friend' }]]),
        roles: new Collection(),
        channels: new Collection()
      },
      ...target
    }
  } as never);
  return ask.mock.calls[0][0] as Input;
}

test('explain sees names, not ids', async () => {
  const [{ content }] = await explain({ content: '<@5> :) <:om2:123>' });
  expect(content).toContain('@friend :) :om2:');
});

test('explain gets the text and picture of a link preview, not the page as an image', async () => {
  const url = 'https://example.com/post';
  const input = await explain({
    content: url,
    embeds: [
      {
        data: {
          url,
          title: 'A title',
          description: 'The post',
          image: { url: 'https://example.com/a.png' }
        }
      }
    ]
  });
  expect(input[0].content).toContain('A title\nThe post');
  expect(input[1].content).toMatchObject([{ image_url: 'https://example.com/a.png' }]);
});

test('explain sends only pictures as pictures', async () => {
  const file = (name: string, contentType: string): object => ({
    url: `https://example.com/${name}`,
    name,
    contentType,
    spoiler: false
  });
  const input = await explain({
    attachments: new Collection([
      ['1', file('a.mp4', 'video/mp4')],
      ['2', file('b.png', 'image/png')]
    ])
  });
  expect(input[1].content).toHaveLength(1);
});
