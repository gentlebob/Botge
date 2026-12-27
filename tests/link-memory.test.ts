/** @format */

import { Collection, type Guild, type Message } from 'discord.js';
import { afterEach, describe, expect, test, vi, type Mock } from 'vitest';

import type { ImageCaptioner } from 'src/api/image-captioner.ts';
import { ChatDatabase, type LinkMemoryRow } from 'src/database/chat-database.ts';
import type { ChatEntry } from 'src/modules/chat/chat-entry.ts';
import { ChatService, type ChatServiceOptions } from 'src/modules/chat/chat-service.ts';
import {
  LinkMemory,
  parseJudgement,
  type LinkJudgement,
  type LinkMemoryOptions
} from 'src/modules/chat/link-memory.ts';
import type { LinkContent } from 'src/modules/link-reader/link-reader.ts';

const URL_A = 'https://example.com/a';
type Served = { readonly chat: ChatService; readonly database: ChatDatabase };
const noop = (): void => undefined;
const GOOD: LinkJudgement = {
  importance: 8,
  summary: 'about cats',
  keywords: ['cats', 'keyboard']
};

const entry = (seq: number, overrides: Partial<ChatEntry> = {}): ChatEntry =>
  ({
    messageId: `m${seq}`,
    author: { id: '1', handle: 'bob' },
    text: `message ${seq}`,
    seq,
    ...overrides
  }) as ChatEntry;
const row = (overrides: Partial<LinkMemoryRow> = {}): LinkMemoryRow => ({
  guildId: 'g1',
  userId: '1',
  handle: 'bob',
  url: URL_A,
  summary: 'about cats',
  keywords: ['cats'],
  importance: 8,
  createdAt: 1,
  ...overrides
});
const judging =
  (result: LinkJudgement | undefined): LinkMemoryOptions['judge'] =>
  async () =>
    await Promise.resolve(result);
const options = (overrides: Partial<LinkMemoryOptions> = {}): LinkMemoryOptions => ({
  judge: judging(GOOD),
  saveThreshold: 7,
  judgeCooldownSeconds: 30,
  pauseAfterMentions: 5,
  pauseForMessages: 5,
  ...overrides
});

afterEach(() => {
  vi.useRealTimers();
});

test('parseJudgement reads the JSON, also in a code fence, clamps, caps and rejects the unusable', () => {
  const json =
    '{"importance": 42, "summary": "About cats", "keywords": ["Cat videos", "a", "abc def ghi jkl mno pqr"]}';
  const expected = {
    importance: 10,
    summary: 'About cats',
    keywords: ['cat', 'videos', 'abc', 'def', 'ghi', 'jkl', 'mno', 'pqr']
  };
  expect(parseJudgement(json)).toEqual(expected);
  expect(parseJudgement(`\`\`\`json\n${json}\n\`\`\``)).toEqual(expected);
  expect(parseJudgement(json.replace('About cats', 'x'.repeat(300)))?.summary).toHaveLength(200);

  for (const raw of [
    'not json',
    '{"importance": "8", "summary": "s", "keywords": ["abc"]}',
    '{"importance": 8, "summary": "s", "keywords": []}',
    '{"importance": 8, "summary": "   ", "keywords": ["abc"]}'
  ])
    expect(parseJudgement(raw)).toBeUndefined();
});

test('the database keeps a guild newest first, 200 at most, one row per URL', () => {
  const database = new ChatDatabase(':memory:');
  for (let n = 0; n < 205; n++) database.saveLinkMemory(row({ url: `https://e.com/${n}` }));
  database.saveLinkMemory(row({ guildId: 'g2', handle: 'bob' }));
  database.saveLinkMemory(row({ guildId: 'g2', handle: 'amy' }));

  const rows = database.loadLinkMemories('g1');
  expect([rows.length, rows[0]?.url, rows.at(-1)?.url]).toEqual([
    200,
    'https://e.com/204',
    'https://e.com/5'
  ]);
  expect(database.loadLinkMemories('g2').map(({ handle }) => handle)).toEqual(['amy']);
});

describe('LinkMemory saving', () => {
  const linked = entry(1, { linkContents: [{ kind: 'web', url: URL_A, lines: ['[page] cats'] }] });
  const consider = async (
    memory: Readonly<LinkMemory>,
    overrides: Partial<Parameters<LinkMemory['consider']>[0]> = {}
  ): Promise<void> =>
    memory.consider({
      guildId: 'g1',
      channelId: 'c1',
      entry: linked,
      moderator: false,
      history: [linked],
      ...overrides
    });

  test.each([
    // [importance, moderator, share of the history the poster wrote, saved]
    [6, false, 0.1, false],
    [7, false, 0.1, true],
    [5, true, 0.1, true],
    [6, false, 0.2, true]
  ])(
    'importance %s, moderator %s, poster wrote %s: saved %s',
    async (importance, moderator, share, saved) => {
      const database = new ChatDatabase(':memory:');
      const memory = new LinkMemory(database, options({ judge: judging({ ...GOOD, importance }) }));
      const others = Array.from({ length: Math.round(1 / share) - 1 }, (_, n) =>
        entry(n + 2, { author: { id: '2', handle: 'amy' } })
      );
      await consider(memory, { moderator, history: [linked, ...others] });
      expect(database.loadLinkMemories('g1')).toHaveLength(saved ? 1 : 0);
    }
  );

  test('saves under the poster; skips an unusable judgement and a message without a read link', async () => {
    const database = new ChatDatabase(':memory:');
    await consider(new LinkMemory(database, options()));
    expect(database.loadLinkMemories('g1')).toMatchObject([
      { handle: 'bob', url: URL_A, importance: 8 }
    ]);

    const empty = new ChatDatabase(':memory:');
    await consider(new LinkMemory(empty, options({ judge: judging(undefined) })));
    const judge = vi.fn(judging(GOOD));
    await consider(new LinkMemory(empty, options({ judge })), { entry: entry(1) });
    expect(judge).not.toHaveBeenCalled();
    expect(empty.loadLinkMemories('g1')).toEqual([]);
  });

  test('does not judge a link the guild already stores', async () => {
    const database = new ChatDatabase(':memory:');
    const judge = vi.fn(judging(GOOD));
    const memory = new LinkMemory(database, options({ judge, judgeCooldownSeconds: 0 }));
    await consider(memory);
    await consider(memory);
    expect(judge).toHaveBeenCalledTimes(1);
    expect(database.loadLinkMemories('g1')).toHaveLength(1);
  });

  test('judges at most once per channel per cooldown', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const judge = vi.fn(judging(undefined));
    const memory = new LinkMemory(new ChatDatabase(':memory:'), options({ judge }));

    await consider(memory);
    vi.advanceTimersByTime(10_000);
    await consider(memory);
    await consider(memory, { channelId: 'c2' });
    expect(judge).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(20_000);
    await consider(memory);
    expect(judge).toHaveBeenCalledTimes(3);
  });
});

describe('LinkMemory recall', () => {
  const setup = (
    rows: readonly Partial<LinkMemoryRow>[],
    overrides: Partial<LinkMemoryOptions> = {}
  ): { readonly database: ChatDatabase; readonly memory: LinkMemory } => {
    const database = new ChatDatabase(':memory:');
    for (const partial of rows) database.saveLinkMemory(row(partial));
    return { database, memory: new LinkMemory(database, options(overrides)) };
  };
  const talk = (...texts: string[]): ChatEntry[] => texts.map((text, n) => entry(n + 1, { text }));
  const urls = (memories: readonly { readonly url: string }[]): string[] =>
    memories.map(({ url }) => url);

  test('needs a keyword of 3+ letters in the last 5 messages, in this guild, out of view', () => {
    const { memory } = setup([{ keywords: ['cats'] }, { url: 'https://e.com/b', guildId: 'g2' }]);
    expect(memory.recall('g1', 'c1', talk('dogs are great', 'ca ts'), '')).toEqual([]);
    expect(memory.recall('g1', 'c1', talk('cats', 'a', 'b', 'c', 'd', 'e'), '')).toEqual([]);
    expect(urls(memory.recall('g1', 'c1', talk('I love CATS!'), ''))).toEqual([URL_A]);
    expect(memory.recall('g1', 'c1', talk('cats'), `#1 @bob: see ${URL_A}`)).toEqual([]);
  });

  test('ranks by overlap, then importance, and returns the top 2', () => {
    const { memory } = setup([
      { url: 'https://e.com/one', keywords: ['cats'], importance: 9 },
      { url: 'https://e.com/two', keywords: ['cats', 'keyboard'], importance: 7 },
      { url: 'https://e.com/three', keywords: ['cats'], importance: 8 }
    ]);
    expect(urls(memory.recall('g1', 'c1', talk('cats on a keyboard'), ''))).toEqual([
      'https://e.com/two',
      'https://e.com/one'
    ]);
  });

  test('pauses after the allowed mentions, per channel and memory; returns after enough messages', () => {
    const { database, memory } = setup(
      [{ keywords: ['cats'] }, { url: 'https://e.com/b', keywords: ['cats'] }],
      { pauseAfterMentions: 2, pauseForMessages: 3 }
    );
    const [first = 0] = database.loadLinkMemories('g1').map(({ id }) => id);
    const recalled = (last: number, channel = 'c1'): number =>
      memory.recall('g1', channel, talk(...Array<string>(last).fill('cats')), '').length;

    memory.mentioned('c1', [first], 10);
    expect(recalled(11)).toBe(2);
    memory.mentioned('c1', [first], 11);
    expect([recalled(11), recalled(13), recalled(14), recalled(11, 'c2')]).toEqual([1, 1, 2, 2]);
  });
});

describe('ChatService links', () => {
  const self = { id: 'bot', name: 'Botge' };
  const guild = { id: 'g1', members: { cache: new Collection() } } as unknown as Guild;
  const message = (id: string, content: string, moderator = false): Message =>
    ({
      id,
      channelId: 'c1',
      guildId: 'g1',
      member: { id: '1', displayName: 'Bob', permissions: { has: () => moderator } },
      content,
      attachments: new Collection(),
      embeds: [],
      stickers: new Collection(),
      flags: { has: () => false },
      reference: null,
      mentions: {
        users: new Collection(),
        roles: new Collection(),
        channels: new Collection(),
        repliedUser: null
      },
      author: { id: '1', username: 'bob' },
      createdTimestamp: Number(id.slice(1))
    }) as unknown as Message;

  const web = async (url: string): Promise<LinkContent> =>
    await Promise.resolve({ kind: 'web', url, lines: ['[page] cats on keyboards'] });
  const service = (
    extra: Partial<ChatServiceOptions> = {},
    captioner?: Readonly<Pick<ImageCaptioner, 'caption' | 'cached'>>
  ): Served => {
    const database = new ChatDatabase(':memory:');
    const serviceOptions: ChatServiceOptions = {
      watermarks: () => ({ highTokens: 100_000, lowTokens: 50_000 }),
      linkPreviewWaitMs: 0,
      captionWaitMs: 0,
      maxImagesPerMessage: 4,
      linkReading: { read: web, waitMs: 1000, maxLinks: 3 },
      ...extra
    };
    return { chat: new ChatService(database, captioner, serviceOptions), database };
  };
  const history = (chat: Readonly<ChatService>): string[] =>
    chat.prompt('c1', null, self).history.split('\n').slice(1);

  test('puts what the links say under the message, skipping suppressed links and the bot’s own; stops waiting for a slow one', async () => {
    const read = vi.fn(web);
    const { chat } = service({ linkReading: { read, waitMs: 1000, maxLinks: 3 } });
    await chat.ingest(message('m1', `see ${URL_A} and <https://hidden.example/>`));
    await chat.ingest(message('m2', 'https://example.com/x'), false);
    expect(read).toHaveBeenCalledTimes(1);
    expect(history(chat)).toEqual([
      '    [page] cats on keyboards',
      '#2 @bob: https://example.com/x'
    ]);

    const slow = service({
      linkReading: { read: async () => new Promise<undefined>(noop), waitMs: 20, maxLinks: 3 }
    });
    await slow.chat.ingest(message('m1', `see ${URL_A}`));
    expect(history(slow.chat)).toEqual([]);
  });

  test('captions link images in parallel under the link lines, and a failed caption drops only that image', async () => {
    const withMedia = async (url: string): Promise<LinkContent> =>
      await Promise.resolve({
        kind: 'x',
        url,
        lines: ['[x post] look'],
        media: [
          { label: 'x image', url: 'https://pbs.twimg.com/p.jpg' },
          {
            label: 'x video',
            url: 'https://pbs.twimg.com/t.jpg',
            before: '0:32',
            after: 'captions: hi'
          }
        ]
      });
    const captioner = (
      caption: (url: string) => string | null
    ): { readonly caption: Mock; readonly cached: () => undefined } => ({
      caption: vi.fn(
        async (image: { readonly url: string }) => await Promise.resolve(caption(image.url))
      ),
      cached: (): undefined => undefined
    });
    const ingest = async (captions: ReturnType<typeof captioner>): Promise<string[]> => {
      const { chat } = service(
        { linkReading: { read: withMedia, waitMs: 1000, maxLinks: 3 } },
        captions
      );
      await chat.ingest(message('m1', `look ${URL_A}`));
      return history(chat);
    };

    const both = captioner((url) => `caption of ${url.split('/').at(-1) ?? ''}`);
    expect(await ingest(both)).toEqual([
      '    [x post] look',
      '    [x image] caption of p.jpg',
      '    [x video] 0:32 — caption of t.jpg | captions: hi'
    ]);
    expect(both.caption).toHaveBeenCalledWith(
      { key: 'https://pbs.twimg.com/p.jpg', url: 'https://pbs.twimg.com/p.jpg' },
      '1'
    );

    expect(await ingest(captioner((url) => (url.includes('/p.') ? null : 'a dog')))).toEqual([
      '    [x post] look',
      '    [x video] 0:32 — a dog | captions: hi'
    ]);
  });

  test('an edit that changes the text drops what the old link said', async () => {
    const { chat } = service();
    await chat.ingest(message('m1', `see ${URL_A}`));
    expect(history(chat)).toEqual(['    [page] cats on keyboards']);
    chat.refresh(message('m1', 'never mind'));
    expect(history(chat)).toEqual([]);
  });

  describe('link memory', () => {
    const memoryService = (
      judge: LinkMemoryOptions['judge'],
      overrides: Partial<LinkMemoryOptions> = {}
    ): Served => service({ linkMemory: options({ judge, judgeCooldownSeconds: 0, ...overrides }) });

    test('remembers a posted link in the background; a moderator gets the bonus; a failing judge is harmless', async () => {
      const { chat, database } = memoryService(judging({ ...GOOD, importance: 5 }), {
        saveThreshold: 8
      });
      await chat.ingest(message('m1', `look ${URL_A}`));
      await chat.idle();
      expect(database.loadLinkMemories('g1')).toHaveLength(0);
      await chat.ingest(message('m2', `look ${URL_A}`, true));
      await chat.idle();
      expect(database.loadLinkMemories('g1')).toHaveLength(1);

      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const broken = memoryService(async () => await Promise.reject(new Error('llm down')));
      await expect(broken.chat.ingest(message('m1', `look ${URL_A}`))).resolves.toBeDefined();
      await broken.chat.idle();
      expect(broken.database.loadLinkMemories('g1')).toHaveLength(0);
    });

    test('brings a remembered link back on topic, then pauses it once mentioned', async () => {
      const { chat, database } = memoryService(judging(GOOD), {
        pauseAfterMentions: 1,
        pauseForMessages: 2
      });
      database.saveLinkMemory(row({ url: 'https://e.com/old', keywords: ['cats', 'keyboard'] }));
      const shared = (): ReturnType<ChatService['prompt']> => chat.prompt('c1', guild, self);

      await chat.ingest(message('m1', 'hello'));
      expect(shared().shared).toBe('');
      await chat.ingest(message('m2', 'my cats walk on the keyboard'));
      expect(shared().shared).toBe('@bob shared https://e.com/old: about cats');

      const { sharedIds } = shared();
      chat.markMentioned('c1', sharedIds);
      await chat.ingest(message('m3', 'cats'));
      expect(shared().sharedIds).toEqual([]);
      await chat.ingest(message('m4', 'cats'));
      expect(shared().sharedIds).toEqual(sharedIds);
    });
  });
});
