/** @format */

import { Collection, type Message, type OmitPartialGroupDMChannel } from 'discord.js';
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from 'vitest';

import { ChatDatabase } from 'src/database/chat-database.ts';
import { ChatService, type ChatServiceOptions } from 'src/modules/chat/chat-service.ts';
import type { LinkContent } from 'src/modules/link-reader/link-reader.ts';

const { scoreReplyOpportunityMock, generateReplyMock, chatConfigMock } = vi.hoisted(() => ({
  scoreReplyOpportunityMock: vi.fn(),
  generateReplyMock: vi.fn(),
  chatConfigMock: vi.fn()
}));

vi.mock('src/api/chat.ts', () => ({
  scoreReplyOpportunity: scoreReplyOpportunityMock,
  generateReply: generateReplyMock,
  chatConfig: chatConfigMock
}));

const { chatMessageCreateHandler } =
  await import('src/handlers/message-create-handlers/chat-message-create-handler.ts');

const SELF_ID = 'bot1';
const LINK = 'check this https://example.com/post';

let nextId = 1;

const mentions = (mentioned = false): object => ({
  users: new Collection(),
  members: new Collection(),
  roles: new Collection(),
  channels: new Collection(),
  repliedUser: null,
  has: (id: string) => mentioned && id === SELF_ID
});
const fakeMessage = (
  channelId: string,
  content: string,
  authorId: string,
  overrides: object = {}
): Message =>
  ({
    id: `m${nextId++}`,
    channelId,
    guildId: 'g1',
    content,
    attachments: new Collection(),
    embeds: [],
    stickers: new Collection(),
    flags: { has: () => false },
    reference: null,
    member: null,
    mentions: mentions(),
    author: { id: authorId, username: `user-${authorId}` },
    createdTimestamp: Date.now(),
    ...overrides
  }) as unknown as Message;

type Ran = Readonly<{ reply: Mock; chat: ChatService; channelId: string }>;
type Setup = Readonly<{
  text?: string;
  mention?: boolean;
  behavior?: Record<string, unknown>;
  read?: (url: string) => Promise<LinkContent | undefined>;
}>;

/** Runs the handler on one message after the history gate (3 messages) is met. */
async function run({
  text = 'hello there',
  mention = false,
  behavior,
  read
}: Setup = {}): Promise<Ran> {
  const channelId = `c${nextId++}`;
  chatConfigMock.mockReturnValue({
    botName: 'Botge',
    activeChatChannels: [channelId],
    behavior: { replyScoreThreshold: 2, cooldownSeconds: 0, evaluationChance: 1, ...behavior }
  });
  const options: ChatServiceOptions = {
    watermarks: () => ({ highTokens: 100_000, lowTokens: 50_000 }),
    linkPreviewWaitMs: 0,
    captionWaitMs: 0,
    maxImagesPerMessage: 4,
    linkReading: read === undefined ? undefined : { read, waitMs: 1000 }
  };
  const database = new ChatDatabase(':memory:');
  const chat = new ChatService(database, undefined, options);
  for (const filler of ['filler 0', 'filler 1'])
    await chat.ingest(fakeMessage(channelId, filler, 'u1'));

  const reply = vi.fn(
    async (payload: { readonly content: string }) =>
      await Promise.resolve(fakeMessage(channelId, payload.content, SELF_ID))
  );
  const message = fakeMessage(channelId, text, 'u1', {
    channel: {
      id: channelId,
      sendTyping: async (): Promise<void> => {
        await Promise.resolve();
      }
    },
    client: { user: { id: SELF_ID } },
    mentions: mentions(mention),
    guild: { id: 'g1', members: { cache: new Collection() } },
    reply
  }) as OmitPartialGroupDMChannel<Message>;

  await chatMessageCreateHandler(message, chat, {} as never);
  return { reply, chat, channelId };
}

const scored = (shouldReply: boolean, score = 9): void => {
  scoreReplyOpportunityMock.mockResolvedValue({ score, shouldReply, reason: '' });
};
const read =
  (extra: Readonly<Partial<LinkContent>> = {}): ((url: string) => Promise<LinkContent>) =>
  async (url) =>
    await Promise.resolve({ kind: 'web', url, lines: ['[page] a page'], ...extra });

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  scoreReplyOpportunityMock.mockReset();
  generateReplyMock.mockReset();
  generateReplyMock.mockResolvedValue('a brand new reply with nothing recent to clash with');
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('link posts', () => {
  test('a read link goes into the history and is scored like any other message', async () => {
    scored(true);
    const { reply, chat, channelId } = await run({ text: LINK, read: read() });
    expect(reply).toHaveBeenCalledTimes(1);
    expect(chat.prompt(channelId, null, { id: SELF_ID, name: 'Botge' }).history).toContain(
      '[page] a page'
    );
  });

  test('an unavailable link is a normal message, and a direct mention with a link still replies', async () => {
    scored(true);
    expect(
      (await run({ text: LINK, read: read({ lines: [], unavailable: true }) })).reply
    ).toHaveBeenCalledTimes(1);
    const mentioned = await run({ text: `@bot ${LINK}`, mention: true, read: read() });
    expect(mentioned.reply).toHaveBeenCalledTimes(1);
  });
});
