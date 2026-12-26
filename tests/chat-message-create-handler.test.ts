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
const PRIOR = 'alpha bravo charlie delta echo foxtrot golf';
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
const fakeMessage = (channelId: string, content: string, authorId: string, overrides: object = {}): Message =>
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

type Ran = Readonly<{ react: Mock; reply: Mock; send: Mock; chat: ChatService; channelId: string }>;
type Setup = Readonly<{
  text?: string;
  mention?: boolean;
  behavior?: Record<string, unknown>;
  read?: (url: string) => Promise<LinkContent | undefined>;
  emojis?: readonly (readonly [string, string])[];
  prior?: string;
  old?: readonly string[];
  roast?: NonNullable<ChatServiceOptions['roast']>;
  reactions?: Record<string, unknown>;
}>;

/** Runs the handler on one message after the history gate (3 messages) is met. */
async function run({
  text = 'hello there',
  mention = false,
  behavior,
  read,
  emojis = [],
  prior,
  old = [],
  roast,
  reactions
}: Setup = {}): Promise<Ran> {
  const channelId = `c${nextId++}`;
  chatConfigMock.mockReturnValue({
    botName: 'Botge',
    activeChatChannels: [channelId],
    behavior: { replyScoreThreshold: 2, cooldownSeconds: 0, evaluationChance: 1, ...behavior },
    reactions: {
      enabled: true,
      emojis: ['😂', '🔥'],
      customEmojis: ['peepoCute', 'catSigh'],
      cooldownSeconds: 120,
      chance: 1,
      ...reactions
    }
  });
  const options: ChatServiceOptions = {
    watermarks: () => ({ highTokens: 100_000, lowTokens: 50_000 }),
    linkPreviewWaitMs: 0,
    captionWaitMs: 0,
    maxImagesPerMessage: 4,
    linkReading: read === undefined ? undefined : { read, waitMs: 1000 },
    roast
  };
  const database = new ChatDatabase(':memory:');
  const chat = new ChatService(database, undefined, options);
  for (const filler of [...old, 'filler 0', 'filler 1']) await chat.ingest(fakeMessage(channelId, filler, 'u1'));
  if (prior !== undefined) await chat.ingest(fakeMessage(channelId, prior, SELF_ID), false);

  const react = vi.fn(async (): Promise<void> => {
    await Promise.resolve();
  });
  const reply = vi.fn(
    async (payload: { readonly content: string }) =>
      await Promise.resolve(fakeMessage(channelId, payload.content, SELF_ID))
  );
  const send = vi.fn();
  const message = fakeMessage(channelId, text, 'u1', {
    channel: {
      id: channelId,
      send,
      sendTyping: async (): Promise<void> => {
        await Promise.resolve();
      }
    },
    client: { user: { id: SELF_ID } },
    mentions: mentions(mention),
    guild: {
      id: 'g1',
      members: { cache: new Collection() },
      emojis: { cache: new Collection(emojis.map(([name, id]) => [id, { id, name }])) }
    },
    reply,
    react
  }) as OmitPartialGroupDMChannel<Message>;

  await chatMessageCreateHandler(message, chat, {} as never);
  return { react, reply, send, chat, channelId };
}

const scored = (shouldReply: boolean, react: unknown, score = 9): void => {
  scoreReplyOpportunityMock.mockResolvedValue({ score, shouldReply, reason: '', react });
};
const read =
  (extra: Readonly<Partial<LinkContent>> = {}): ((url: string) => Promise<LinkContent>) =>
  async (url) =>
    await Promise.resolve({ kind: 'web', url, lines: ['[page] a page'], ...extra });
const sent = (reply: Readonly<Mock>): unknown => (reply.mock.calls[0]?.[0] as { content: string } | undefined)?.content;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  scoreReplyOpportunityMock.mockReset();
  generateReplyMock.mockReset();
  generateReplyMock.mockResolvedValue('a brand new reply with nothing recent to clash with');
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('reactions', () => {
  test.each([
    ['replies, not reacts, when scoring says reply', true, '🔥', 1, 0],
    ['reacts when not replying and the suggestion is valid', false, '🔥', 0, 1],
    ['ignores a suggestion that is not allowed', false, 'not an emoji', 0, 0]
  ])('%s', async (_name, shouldReply, suggestion, replies, reactions) => {
    scored(shouldReply, suggestion, shouldReply ? 9 : 1);
    const { reply, react } = await run();
    expect([reply.mock.calls.length, react.mock.calls.length]).toEqual([replies, reactions]);
    if (reactions > 0) expect(react).toHaveBeenCalledWith(suggestion);
  });

  test('a direct mention never reacts, even when the reply comes out empty', async () => {
    generateReplyMock.mockResolvedValue('');
    const { reply, react } = await run({ text: '@bot hello', mention: true });
    expect(scoreReplyOpportunityMock).not.toHaveBeenCalled();
    expect([reply.mock.calls.length, react.mock.calls.length]).toEqual([0, 0]);
  });

  test('offers only the configured custom emoji the guild has, and reacts with the id', async () => {
    scored(false, ':peepocute:', 1);
    const { react } = await run({
      emojis: [
        ['peepoCute', '777'],
        ['unrelated', '888']
      ]
    });
    expect(scoreReplyOpportunityMock.mock.calls[0]?.[2]).toEqual([':peepoCute:', '😂', '🔥']);
    expect(react).toHaveBeenCalledWith('777');
  });
});

describe('link posts', () => {
  test('skips scoring when reactions cannot happen', async () => {
    scored(true, '🔥');
    await run({ text: LINK, read: read(), reactions: { enabled: false } });
    expect(scoreReplyOpportunityMock).not.toHaveBeenCalled();
  });

  test('a read link is reacted to, never replied to, and goes into the history', async () => {
    scored(true, '🔥');
    const { reply, react, chat, channelId } = await run({ text: LINK, read: read() });
    expect([reply.mock.calls.length, generateReplyMock.mock.calls.length]).toEqual([0, 0]);
    expect(react).toHaveBeenCalledWith('🔥');
    expect(chat.prompt(channelId, null, { id: SELF_ID, name: 'Botge' }).history).toContain('[page] a page');
  });

  test('an unavailable link is a normal message, and a direct mention with a link still replies', async () => {
    scored(true, null);
    expect((await run({ text: LINK, read: read({ lines: [], unavailable: true }) })).reply).toHaveBeenCalledTimes(1);
    const mentioned = await run({ text: `@bot ${LINK}`, mention: true, read: read() });
    expect([mentioned.reply.mock.calls.length, mentioned.react.mock.calls.length]).toEqual([1, 0]);
  });
});

describe('replies', () => {
  const asked = { text: '@bot say something', mention: true, prior: PRIOR, behavior: { repeatThreshold: 0.6 } };

  test('regenerates a near-duplicate once, drops it if still similar, skips the check without a threshold', async () => {
    generateReplyMock.mockResolvedValueOnce(PRIOR).mockResolvedValueOnce('something else entirely');
    expect(sent((await run(asked)).reply)).toBe('something else entirely');
    expect(generateReplyMock).toHaveBeenCalledTimes(2);

    generateReplyMock.mockReset().mockResolvedValue(PRIOR);
    expect((await run(asked)).reply).not.toHaveBeenCalled();
    expect(generateReplyMock).toHaveBeenCalledTimes(2);

    generateReplyMock.mockClear();
    expect(sent((await run({ ...asked, behavior: {} })).reply)).toBe(PRIOR);
    expect(generateReplyMock).toHaveBeenCalledTimes(1);
  });

  test('checks the cut reply for repeats, as the history stores it', async () => {
    generateReplyMock.mockResolvedValueOnce(`${PRIOR} ${'x'.repeat(200)}`).mockResolvedValueOnce('fresh');
    const { reply } = await run({ ...asked, behavior: { repeatThreshold: 0.6, maxReplyChars: PRIOR.length } });
    expect([generateReplyMock.mock.calls.length, sent(reply)]).toEqual([2, 'fresh']);
  });

  test('cuts a long reply at a word boundary when maxReplyChars is set', async () => {
    generateReplyMock.mockResolvedValue('word '.repeat(40));
    const { reply } = await run({ text: '@bot hi', mention: true, behavior: { maxReplyChars: 50 } });
    expect(sent(reply)).toBe(`${'word '.repeat(8)}word…`);
  });
});

describe('tag leaderboard', () => {
  test('follows a reply to a mention, only when the dice allow it', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    const { send } = await run({ mention: true });
    expect(send).toHaveBeenCalledExactlyOnceWith({
      content: expect.stringContaining('🥇 <@u1> — 1 tag') as string,
      allowedMentions: { parse: [] }
    });

    scored(true, null);
    expect((await run()).send).not.toHaveBeenCalled();

    random.mockReturnValue(0.99);
    expect((await run({ mention: true })).send).not.toHaveBeenCalled();
  });

  test('ranks by tags and waits 100 messages before showing again', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { chat, channelId } = await run();
    for (const id of ['u2', 'u1', 'u2']) chat.countTag('g1', id);
    chat.countTag('g2', 'u3');
    expect(await chat.tagLeaderboard('g1', [channelId])).toMatch(/\n🥇 <@u2> — 2 tags\n🥈 <@u1> — 1 tag$/);
    expect(chat.leaderboardDue(channelId)).toBe(true);

    for (let i = 0; i < 99; i++) await chat.ingest(fakeMessage(channelId, 'x', 'u1'));
    expect(chat.leaderboardDue(channelId)).toBe(false);
    await chat.ingest(fakeMessage(channelId, 'x', 'u1'));
    expect(chat.leaderboardDue(channelId)).toBe(true);
  });

  test('announces a new number one without the dice, once both have a real count', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    const { chat, channelId } = await run();
    const tag = (id: string, times: number): unknown[] =>
      Array.from({ length: times }, () => chat.countTag('g1', id)).filter((id_) => id_ !== undefined);

    expect(tag('u2', 1)).toEqual([]);
    expect(tag('u3', 2)).toEqual([]);
    expect(tag('u2', 9)).toEqual([]);
    expect(tag('u3', 9)).toEqual(['u2']);
    expect(chat.leaderboardDue(channelId)).toBe(false);
    expect(chat.leaderboardDue(channelId, true)).toBe(true);
    expect(chat.leaderboardDue(channelId, true)).toBe(false);
  });

  test('roasts only the top tagger, from their own messages, once per tag', async () => {
    const roast = vi.fn(async () => await Promise.resolve('Tags me more than their friends.'));
    const { chat, channelId } = await run({ roast });
    for (const id of ['u1', 'u1', 'u2']) chat.countTag('g1', id);
    await chat.ingest(fakeMessage(channelId, 'not mine', 'u2'));

    const board = await chat.tagLeaderboard('g1', [channelId]);
    expect(board).toMatch(/🥇 <@u1> — 2 tags\n\*Tags me more than their friends\.\*\n🥈 <@u2> — 1 tag$/);
    expect(await chat.tagLeaderboard('g1', [channelId])).toBe(board);
    expect(roast).toHaveBeenCalledExactlyOnceWith('u1', channelId, expect.not.stringContaining('not mine'));

    chat.countTag('g1', 'u1');
    roast.mockRejectedValueOnce(new Error('down'));
    expect(await chat.tagLeaderboard('g1', [channelId])).toMatch(/🥇 <@u1> — 3 tags\n🥈/);
  });
});

describe('prompt size', () => {
  test('scores on recent messages, replies on everything', async () => {
    const old = ['the goat is called gerald', ...Array.from({ length: 300 }, (_, i) => `chatter ${i}`)];
    scored(false, null);
    await run({ old });
    expect((scoreReplyOpportunityMock.mock.lastCall?.[1] as { history: string }).history.split('\n')).toHaveLength(60);

    await run({ old, mention: true, text: 'what was the goat again' });
    expect((generateReplyMock.mock.lastCall?.[1] as { history: string }).history.split('\n')).toHaveLength(304);
  });
});
