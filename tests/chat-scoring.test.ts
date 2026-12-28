/** @format */

import { beforeEach, describe, expect, test, vi } from 'vitest';

const { requestLlmMock, replyPromptMock } = vi.hoisted(() => ({
  requestLlmMock: vi.fn(),
  replyPromptMock: vi.fn(() => 'Reply.')
}));

vi.mock('src/api/llm.ts', () => ({ requestLlm: requestLlmMock }));
vi.mock('src/api/config/llm-config.ts', () => ({
  llmConfig: {
    chat: {
      enabled: true,
      botName: 'Botge',
      options: {},
      reactions: { enabled: true, prompt: [':om2: is for', 'funny.'] },
      systemPrompts: {
        scoreReplyOpportunity: 'Score it.',
        generateReply: replyPromptMock,
        format: 'How to read.',
        sharedLinks: 'Shared:',
        scoreTask: 'Should Botge reply?',
        scoreReaction: 'Add "react", one of [{reactions}].',
        replyTask: 'Write your reply.',
        replyReaction: 'Or react with one of [{reactions}].',
        replyOutput: 'Use <reply>.',
        judgeLink: 'Rate the link.\n{criteria}\nJSON only.',
        roastTagger: 'Roast them.'
      }
    }
  }
}));

const { generateReply, judgeLink, roastTagger, scoreReplyOpportunity } =
  await import('src/api/chat.ts');

const context = { openai: {} as never, userId: 'u', channelId: 'c' };
const prompt = { history: '#1 @a: hi', participants: 'a' };
const sentContent = (): string =>
  (requestLlmMock.mock.lastCall?.[2] as { content: string }[])[0]?.content ?? '';

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('scoreReplyOpportunity', () => {
  const score = async (
    answer: string,
    allowed?: string[]
  ): ReturnType<typeof scoreReplyOpportunity> => {
    requestLlmMock.mockResolvedValue({ text: answer });
    return scoreReplyOpportunity(context, prompt, allowed);
  };

  test('offers the allowed reactions only when there are some', async () => {
    await score('{}', [':om2:', '👀']);
    expect(sentContent()).toMatch(
      /\[Instructions\]\nHow to read\.\n\nScore it\.\n\nShould Botge reply\? Add "react", one of \[:om2:, 👀\]\.\n:om2: is for\nfunny\.$/
    );

    await score('{}');
    expect(sentContent()).not.toContain('"react"');
    expect(sentContent()).toMatch(/\n\nShould Botge reply\?$/);
  });

  test.each([
    [
      '{"score": 7, "should_reply": true, "reason": "good"}',
      { score: 7, shouldReply: true, reason: 'good', react: null }
    ],
    [
      '{"score": 1, "react": "not an emoji"}',
      { score: 1, shouldReply: false, reason: '', react: 'not an emoji' }
    ],
    [
      '```json\n{"score": 3, "react": "😂"}\n```',
      { score: 3, shouldReply: false, reason: '', react: '😂' }
    ],
    ['not json', { score: 0, shouldReply: false, reason: 'parse error', react: null }]
  ] as const)('parses %j', async (answer, expected) => {
    expect(await score(answer)).toEqual(expected);
  });
});

describe('generateReply', () => {
  test('links the page a searched reply came from', async () => {
    requestLlmMock.mockResolvedValue({
      text: '<reply>Red won.</reply>',
      source: 'https://www.news.test/a'
    });
    expect(await generateReply(context, prompt, [], true)).toBe(
      'Red won.\n-# [news.test](<https://www.news.test/a>)'
    );
    expect(requestLlmMock.mock.lastCall?.at(-1)).toBe(true);
  });

  const reply = async (shared?: string): Promise<string> => {
    requestLlmMock.mockResolvedValue({ text: 'ok' });
    await generateReply(context, { ...prompt, ...(shared === undefined ? {} : { shared }) });
    return sentContent();
  };

  test.each([
    ['Last message asks why.\n\n<reply>because</reply>', 'because'],
    ['<reply>because', 'because'],
    ['<reply>🔥</reply>\ndone', '🔥'],
    ['because', 'because'],
    ['Last message asks why. Reply short.\n\na draft. Maybe a new angle.\n\nbecause', 'because']
  ])('sends only the message out of %j', async (text, sent) => {
    requestLlmMock.mockResolvedValue({ text });
    expect(await generateReply(context, prompt)).toBe(sent);
    expect(await roastTagger(context, prompt.history)).toBe(sent);
  });

  test('picks a prompt anew for every reply', async () => {
    replyPromptMock.mockReturnValueOnce('Be dry.').mockReturnValueOnce('Be loud.');
    expect(await reply()).toContain('\n\nBe dry.\n\nWrite your reply');
    expect(await reply()).toContain('\n\nBe loud.\n\nWrite your reply');
  });

  test('offers the allowed reactions between the task and the output format', async () => {
    requestLlmMock.mockResolvedValue({ text: 'ok' });
    await generateReply(context, prompt, [':om2:', '👀']);
    expect(sentContent()).toMatch(
      /\n\nWrite your reply\.\n\nOr react with one of \[:om2:, 👀\]\.\n:om2: is for\nfunny\.\n\nUse <reply>\.$/
    );
  });

  test('puts the shared links after [Participants], before the task, and only when there are some', async () => {
    const plain = await reply();
    expect(plain).toMatch(/^\[Recent chat\]\n#1 @a: hi\n\n\[Participants\]\na\n\n\[Instructions\]/);
    expect(await reply('')).toBe(plain);
    expect(await reply('@bob shared u: s')).toBe(
      plain.replace('\n\n[Instructions]', '\n\nShared:\n@bob shared u: s\n\n[Instructions]')
    );
  });
});

test('judgeLink puts the criteria, taken literally, into its prompt', async () => {
  requestLlmMock.mockResolvedValue({ text: '{}' });
  await judgeLink(context, '#1 @a: link', "High for $& and '$1'.");
  expect(sentContent()).toMatch(
    /\[Instructions\]\nRate the link\.\nHigh for \$& and '\$1'\.\nJSON only\.$/
  );
});

test('roastTagger sends its prompt after the format note', async () => {
  requestLlmMock.mockResolvedValue({ text: 'dry' });
  expect(await roastTagger(context, '#1 @a: hi')).toBe('dry');
  expect(sentContent()).toMatch(
    /\[Instructions\]\nHow to read\.\n\nRoast them\.\n\nUse <reply>\.$/
  );
});
