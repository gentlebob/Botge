/** @format */

import { Collection } from 'discord.js';
import { beforeEach, expect, test, vi } from 'vitest';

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

const readLink = vi.hoisted(() => vi.fn());
vi.mock('src/modules/link-reader/link-reader.ts', () => ({ readLink }));
vi.mock('src/modules/link-reader/video.ts', () => ({
  watch: async ({ video }: { readonly video?: string }): Promise<string | undefined> =>
    await Promise.resolve(
      video === undefined || video.includes('broken') ? undefined : `data:${video}`
    )
}));

const { messageContextMenuCommandHandler } =
  await import('src/handlers/interaction-handlers/message-context-menu-command.ts');

type Input = readonly { readonly content: unknown }[];

const editReply = vi.fn();

async function explain(target: object, answer = 'ok'): Promise<Input> {
  const ask = vi.fn().mockResolvedValue(answer);
  await messageContextMenuCommandHandler({ openai: { explain: { ask } } } as never)({
    commandName: 'Explain',
    user: { id: 'u1' },
    channelId: 'c1',
    deferReply: vi.fn(),
    editReply,
    guild: { emojis: { cache: new Collection([['123', { id: '123', name: 'om2' }]]) } },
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

beforeEach(() => {
  readLink.mockReset();
  editReply.mockReset();
});

test('explain sees names, not ids', async () => {
  const [{ content }] = await explain({ content: '<@5> :) <:om2:123>' });
  expect(content).toContain('@friend :) :om2:');
});

test('explain answers with emoji, not their names', async () => {
  await explain({ content: '<:om2:123>' }, 'They laugh with :om2: and :elsewhere:');
  expect(editReply).toHaveBeenCalledWith('They laugh with <:om2:123> and :elsewhere:');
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

const file = (name: string, contentType: string): object => ({
  url: `https://example.com/${name}`,
  name,
  contentType,
  spoiler: false
});
const pictures = (input: Input): unknown[] =>
  ((input[1]?.content ?? []) as { readonly image_url?: string }[]).flatMap(
    ({ image_url: url }) => url ?? []
  );

test('explain watches videos and gifs, and sends pictures as they are', async () => {
  const input = await explain({
    attachments: new Collection([
      ['1', file('a.mp4', 'video/mp4')],
      ['2', file('b.png', 'image/png')],
      ['3', file('c.gif', 'image/gif')],
      ['4', file('broken.mp4', 'video/mp4')],
      ['5', file('broken.gif', 'image/gif')]
    ])
  });
  expect(pictures(input)).toEqual([
    'data:https://example.com/a.mp4',
    'data:https://example.com/c.gif',
    'https://example.com/broken.gif',
    'https://example.com/b.png'
  ]);
  expect(input[0].content).toContain('[video: a.mp4]');
  expect(input[1].content).toContainEqual({
    type: 'input_text',
    text: expect.stringContaining('one video or gif') as string
  });
});

test('explain watches a gif link instead of opening its page', async () => {
  const url = 'https://tenor.com/view/cat-1';
  const input = await explain({
    content: url,
    embeds: [
      {
        data: {
          type: 'gifv',
          url,
          thumbnail: { url: 'https://media.tenor.com/a.png' },
          video: { url: 'https://media.tenor.com/a.mp4' }
        }
      }
    ]
  });
  expect(readLink).not.toHaveBeenCalled();
  expect(pictures(input)).toEqual(['data:https://media.tenor.com/a.mp4']);
});

test('explain reads what a link says and shows, in place of the preview picture', async () => {
  const url = 'https://example.com/reel';
  readLink.mockResolvedValueOnce({
    kind: 'instagram',
    url,
    lines: ['[instagram post] the caption'],
    media: [
      { label: '', url: 'https://example.com/poster.png', video: 'https://example.com/r.mp4' }
    ]
  });
  const input = await explain({
    content: url,
    embeds: [{ data: { url, title: 'A reel', image: { url: 'https://example.com/poster2.png' } } }]
  });
  expect(input[0].content).toContain('[instagram post] the caption');
  expect(pictures(input)).toEqual(['data:https://example.com/r.mp4']);
});

test('explain says when a link could not be opened', async () => {
  readLink.mockResolvedValueOnce({ kind: 'web', url: '', lines: [], unavailable: true });
  const [{ content }] = await explain({ content: 'https://example.com/gone' });
  expect(content).toContain('[this link could not be opened]');
});
