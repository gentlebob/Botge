/** @format */

import { Collection, type Message, type OmitPartialGroupDMChannel } from 'discord.js';
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from 'vitest';

import { ChatDatabase } from 'src/database/chat-database.ts';
import { ChatHistory } from 'src/modules/chat/chat-history.ts';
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
  tagLeaderboard?: ChatServiceOptions['tagLeaderboard'] | null;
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
  tagLeaderboard = { chance: 0.2, cooldownMessages: 50 },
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
    linkReading: read === undefined ? undefined : { read, waitMs: 1000, maxLinks: 3 },
    tagLeaderboard: tagLeaderboard ?? undefined,
    roast
  };
  const database = new ChatDatabase(':memory:');
  const chat = new ChatService(database, undefined, options);
  for (const filler of [...old, 'filler 0', 'filler 1'])
    await chat.ingest(fakeMessage(channelId, filler, 'u1'));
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
const sent = (reply: Readonly<Mock>): unknown =>
  (reply.mock.calls[0]?.[0] as { content: string } | undefined)?.content;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  scoreReplyOpportunityMock.mockReset();
  generateReplyMock.mockReset();
  generateReplyMock.mockResolvedValue('a brand new reply with nothing recent to clash with');
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('usage limit', () => {
  const limited = Object.assign(new Error('429 usage limit reached'), { status: 429 });

  test.each([
    ['reacts with the wtf emote when reply generation hits 429', limited, [['WTF', '42']], ['42']],
    ['skips the reaction when the guild has no wtf emote', limited, [], []],
    ['does not react to other failures', new Error('500 boom'), [['wtf', '42']], []]
  ] as const)('%s', async (_name, error, emojis, reacted) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    generateReplyMock.mockRejectedValue(error);
    const { reply, react } = await run({
      text: '@bot hello',
      mention: true,
      emojis,
      behavior: { rateLimitEmoji: 'wtf' }
    });
    expect(reply).not.toHaveBeenCalled();
    expect(react.mock.calls.map(([emoji]: readonly unknown[]) => emoji)).toEqual(reacted);
  });

  test('does not react when no rateLimitEmoji is configured', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    generateReplyMock.mockRejectedValue(limited);
    const { react } = await run({ text: '@bot hello', mention: true, emojis: [['wtf', '42']] });
    expect(react).not.toHaveBeenCalled();
  });
});

describe('reactions', () => {
  test.each([
    ['replies, not reacts, when scoring says reply', true, 9, '🔥', 1, 0],
    ['reacts when it wanted to reply but scored low', true, 1, '🔥', 0, 1],
    ['stays quiet when it did not want to reply', false, 1, '🔥', 0, 0],
    ['ignores a suggestion that is not allowed', true, 1, 'not an emoji', 0, 0]
  ])('%s', async (_name, shouldReply, score, suggestion, replies, reactions) => {
    scored(shouldReply, suggestion, score);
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

  test('a mention gets a reaction instead of a lone emoji', async () => {
    generateReplyMock.mockResolvedValueOnce('🔥');
    const { reply, react } = await run({ text: '@bot lol nice', mention: true });
    expect(reply).not.toHaveBeenCalled();
    expect(react).toHaveBeenCalledExactlyOnceWith('🔥');
  });

  test('a mention can get a reaction whatever the cooldown and chance say', async () => {
    generateReplyMock.mockResolvedValueOnce('🔥');
    const { reply, react } = await run({
      text: '@bot lol',
      mention: true,
      reactions: { chance: 0 }
    });
    expect([reply.mock.calls.length, react.mock.calls.length]).toEqual([0, 1]);
  });

  test.each([
    [0.1, 1],
    [0.5, 0]
  ])(
    'a question that tags the bot only sometimes gets a reaction (roll %d)',
    async (roll, reactions) => {
      vi.spyOn(Math, 'random').mockReturnValue(roll);
      generateReplyMock.mockResolvedValueOnce('🔥');
      const { react } = await run({ text: '@bot is it raining?', mention: true });
      expect(react).toHaveBeenCalledTimes(reactions);
    }
  );

  test.each(['restart it\n🔥', 'restart it\n\n🔥'])('sends %j whole', async (answer) => {
    generateReplyMock.mockResolvedValueOnce(answer);
    const { reply } = await run({ text: '@bot why', mention: true });
    expect(sent(reply)).toBe(answer);
  });

  test.each([
    ['nice one :peepoCute:', 'nice one <:peepoCute:7>'],
    ['nice one :Strongge:', 'nice one'],
    ['at 10:30:20 <a:wave:5> https://a.test/x:y:z', 'at 10:30:20 <a:wave:5> https://a.test/x:y:z']
  ])('turns emote names into emotes in %j', async (answer, shown) => {
    generateReplyMock.mockResolvedValueOnce(answer);
    const { reply } = await run({ text: '@bot why', mention: true, emojis: [['peepoCute', '7']] });
    expect(sent(reply)).toBe(shown);
  });

  test('answers the tag, not a message that came in after it', async () => {
    const append: ChatHistory['append'] = Reflect.get(ChatHistory.prototype, 'append');
    vi.spyOn(ChatHistory.prototype, 'append').mockImplementation(function (
      this: ChatHistory,
      channelId,
      draft
    ) {
      const entry = append.call(this, channelId, draft);
      if (draft.text === '@bot why')
        append.call(this, channelId, { ...draft, messageId: 'later', text: 'too late' });
      return entry;
    });
    await run({ text: '@bot why', mention: true });
    const { history } = generateReplyMock.mock.calls[0]?.[1] as { history: string };
    expect(history).toContain('why');
    expect(history).not.toContain('too late');
  });

  test('lets only a reply to a mention search the web', async () => {
    await run({ text: '@bot who won', mention: true });
    expect(generateReplyMock.mock.lastCall?.[3]).toBe(true);
    scored(true, null);
    await run({ text: 'who won' });
    expect(generateReplyMock.mock.calls.map((call) => call[3] as unknown)).toEqual([true, false]);
  });

  test('offers only the configured custom emoji the guild has, and reacts with the id', async () => {
    scored(true, ':peepocute:', 1);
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
    expect(chat.prompt(channelId, null, { id: SELF_ID, name: 'Botge' }).history).toContain(
      '[page] a page'
    );
  });

  test('an unavailable link is a normal message, and a direct mention with a link still replies', async () => {
    scored(true, null);
    expect(
      (await run({ text: LINK, read: read({ lines: [], unavailable: true }) })).reply
    ).toHaveBeenCalledTimes(1);
    const mentioned = await run({ text: `@bot ${LINK}`, mention: true, read: read() });
    expect([mentioned.reply.mock.calls.length, mentioned.react.mock.calls.length]).toEqual([1, 0]);
  });
});

describe('replies', () => {
  const asked = {
    text: '@bot say something',
    mention: true,
    prior: PRIOR,
    behavior: { repeatThreshold: 0.6 }
  };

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
    generateReplyMock
      .mockResolvedValueOnce(`${PRIOR} ${'x'.repeat(200)}`)
      .mockResolvedValueOnce('fresh');
    const { reply } = await run({
      ...asked,
      behavior: { repeatThreshold: 0.6, maxReplyChars: PRIOR.length }
    });
    expect([generateReplyMock.mock.calls.length, sent(reply)]).toEqual([2, 'fresh']);
  });

  test('cuts a long reply at a word boundary when maxReplyChars is set', async () => {
    generateReplyMock.mockResolvedValue('word '.repeat(40));
    const { reply } = await run({
      text: '@bot hi',
      mention: true,
      behavior: { maxReplyChars: 50 }
    });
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

  test('never follows a reply when it is off, but still counts', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { send, chat, channelId } = await run({ mention: true, tagLeaderboard: null });
    expect(send).not.toHaveBeenCalled();
    expect(await chat.tags.show('g1', channelId)).toContain('🥇 <@u1> — 1 tag');
  });

  test('ranks by tags and waits 50 messages before showing again', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { chat, channelId } = await run();
    for (const id of ['u2', 'u1', 'u2']) chat.tags.count('g1', id);
    chat.tags.count('g2', 'u3');
    expect(await chat.tags.show('g1', channelId)).toMatch(/\n🥇 <@u2> — 2 tags\n🥈 <@u1> — 1 tag$/);
    expect(chat.tags.due(channelId)).toBe(true);

    for (let i = 0; i < 49; i++) await chat.ingest(fakeMessage(channelId, 'x', 'u1'));
    expect(chat.tags.due(channelId)).toBe(false);
    await chat.ingest(fakeMessage(channelId, 'x', 'u1'));
    expect(chat.tags.due(channelId)).toBe(true);
  });

  test('never roasts with messages from another channel', async () => {
    const roast = vi.fn(
      async (_user: string, _channel: string, history: string) => await Promise.resolve(history)
    );
    const { chat, channelId } = await run({ roast });
    await chat.ingest(fakeMessage('private', 'a secret', 'u1'));
    chat.tags.count('g1', 'u1');
    expect(await chat.tags.show('g1', 'private')).toContain('a secret');
    expect(await chat.tags.show('g1', channelId)).not.toContain('a secret');
  });

  test('roasts only the top tagger, from their own messages, once per tag', async () => {
    const roast = vi.fn(async () => await Promise.resolve('Tags me more than their friends.'));
    const { chat, channelId } = await run({ roast });
    for (const id of ['u1', 'u1', 'u2']) chat.tags.count('g1', id);
    await chat.ingest(fakeMessage(channelId, 'not mine', 'u2'));

    const board = await chat.tags.show('g1', channelId);
    expect(board).toMatch(
      /🥇 <@u1> — 2 tags\n\*Tags me more than their friends\.\*\n🥈 <@u2> — 1 tag$/
    );
    expect(await chat.tags.show('g1', channelId)).toBe(board);
    expect(roast).toHaveBeenCalledExactlyOnceWith(
      'u1',
      channelId,
      expect.not.stringContaining('not mine')
    );

    chat.tags.count('g1', 'u1');
    roast.mockRejectedValueOnce(new Error('down'));
    expect(await chat.tags.show('g1', channelId)).toMatch(/🥇 <@u1> — 3 tags\n🥈/);
  });
});

describe('prompt size', () => {
  test('scores and replies on the whole history', async () => {
    const old = [
      'the goat is called gerald',
      ...Array.from({ length: 300 }, (_, i) => `chatter ${i}`)
    ];
    scored(false, null);
    await run({ old });
    expect(
      (scoreReplyOpportunityMock.mock.lastCall?.[1] as { history: string }).history.split('\n')
    ).toHaveLength(304);

    await run({ old, mention: true, text: 'what was the goat again' });
    expect(
      (generateReplyMock.mock.lastCall?.[1] as { history: string }).history.split('\n')
    ).toHaveLength(304);
  });
});
