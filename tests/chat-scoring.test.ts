/** @format */

import { beforeEach, describe, expect, test, vi } from 'vitest';

const requestLlmMock = vi.hoisted(() => vi.fn());

vi.mock('src/api/llm.ts', () => ({ requestLlm: requestLlmMock }));
vi.mock('src/api/config/llm-config.ts', () => ({
  llmConfig: {
    chat: {
      enabled: true,
      botName: 'Botge',
      options: {},
      systemPrompts: { scoreReplyOpportunity: 'Score it.', generateReply: 'Reply.' }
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
  const score = async (answer: string): ReturnType<typeof scoreReplyOpportunity> => {
    requestLlmMock.mockResolvedValue({ text: answer });
    return scoreReplyOpportunity(context, prompt);
  };

  test.each([
    [
      '{"score": 7, "should_reply": true, "reason": "good"}',
      { score: 7, shouldReply: true, reason: 'good' }
    ],
    ['```json\n{"score": 3}\n```', { score: 3, shouldReply: false, reason: '' }],
    ['not json', { score: 0, shouldReply: false, reason: 'parse error' }]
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
