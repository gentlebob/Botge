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
      systemPrompts: { scoreReplyOpportunity: 'Score it.', generateReply: replyPromptMock }
    }
  }
}));

const { generateReply, scoreReplyOpportunity } = await import('src/api/chat.ts');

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
    expect(sentContent()).toContain('the one of [:om2:, 👀]');
    expect(sentContent()).toContain('or null for plain chat.\n:om2: is for\nfunny.');

    await score('{}');
    expect(sentContent()).not.toContain('"react"');
    expect(sentContent()).toMatch(
      /\n\nShould Botge reply to \[Recent chat\]\? Respond with JSON only\.$/
    );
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
  });

  test('picks a prompt anew for every reply', async () => {
    replyPromptMock.mockReturnValueOnce('Be dry.').mockReturnValueOnce('Be loud.');
    expect(await reply()).toContain('\n\nBe dry.\n\nWrite your reply');
    expect(await reply()).toContain('\n\nBe loud.\n\nWrite your reply');
  });

  test('puts the shared links after [Participants], before the task, and only when there are some', async () => {
    const plain = await reply();
    expect(plain).toMatch(/^\[Recent chat\]\n#1 @a: hi\n\n\[Participants\]\na\n\n\[Instructions\]/);
    expect(await reply('')).toBe(plain);
    expect(await reply('@bob shared u: s')).toBe(
      plain.replace(
        '\n\n[Instructions]',
        '\n\n[Shared earlier] (links posted before that relate to this talk; bring one up only if it really fits)\n@bob shared u: s\n\n[Instructions]'
      )
    );
  });
});
