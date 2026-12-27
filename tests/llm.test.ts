/** @format */

import { beforeEach, expect, test, vi } from 'vitest';

const { backup, claude } = vi.hoisted(() => {
  process.env['BACKUP_KEY'] = 'test';
  process.env['CLAUDE_KEY'] = 'test';
  return { backup: vi.fn(), claude: vi.fn() };
});

vi.mock('openai', () => ({
  default: class {
    public readonly responses = { create: backup };
  }
}));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    public readonly messages = { create: claude };
  }
}));
vi.mock('src/api/config/llm-config.ts', () => ({
  llmConfig: {
    fallbacks: [
      { apiKeyEnv: 'UNSET_KEY', baseUrl: 'https://unset.test', model: 'unset' },
      { apiKeyEnv: 'BACKUP_KEY', baseUrl: 'https://backup.test', model: 'backup' },
      { apiKeyEnv: 'CLAUDE_KEY', baseUrl: 'https://api.anthropic.com', model: 'haiku' }
    ]
  }
}));

const { createLlmResponse } = await import('src/api/llm.ts');

const main = vi.fn();
const ask = async (): Promise<string> =>
  createLlmResponse(
    { responses: { create: main } } as never,
    { model: 'main', options: {}, sessionHeader: 'x-session', sendSafetyIdentifier: true } as never,
    [
      { role: 'user', content: 'hi' },
      {
        role: 'user',
        content: [
          { type: 'input_image', image_url: 'https://img.test/a.png', detail: 'low' },
          { type: 'input_image', image_url: 'data:image/jpeg;base64,QUJD', detail: 'low' }
        ]
      }
    ],
    'Be concise.',
    'u1',
    'chat',
    'c1'
  );

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  main.mockReset();
  backup.mockReset().mockResolvedValue({ output_text: 'from backup' });
  claude.mockReset();
});

test('uses only the main provider while it works', async () => {
  main.mockResolvedValue({ output_text: 'from main' });
  expect(await ask()).toBe('from main');
  expect(backup).not.toHaveBeenCalled();
});

test.each([
  ['fails', async (): Promise<never> => Promise.reject(new Error('402 out of credits'))],
  ['answers nothing', async (): Promise<unknown> => Promise.resolve({ output_text: '' })]
])('asks the next provider with a key when the main one %s', async (_name, answer) => {
  main.mockImplementation(answer);
  expect(await ask()).toBe('from backup');
  expect(backup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: 'backup' }), {
    headers: { 'x-session': expect.stringMatching(/^ses_/) as string }
  });
});

test('sends the same question and picture to Claude', async () => {
  main.mockRejectedValue(new Error('down'));
  backup.mockRejectedValue(new Error('down'));
  claude.mockResolvedValue({
    stop_reason: 'end_turn',
    content: [{ type: 'thinking' }, { type: 'text', text: 'from claude' }],
    usage: { input_tokens: 5, cache_read_input_tokens: null, output_tokens: 2 }
  });
  expect(await ask()).toBe('from claude');
  expect(claude).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      model: 'haiku',
      system: 'Be concise.',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'hi' },
            { type: 'image', source: { type: 'url', url: 'https://img.test/a.png' } },
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } }
          ]
        }
      ]
    })
  );
});

test('fails when every provider fails', async () => {
  main.mockRejectedValue(new Error('down'));
  backup.mockRejectedValue(new Error('down'));
  claude.mockRejectedValue(new Error('also down'));
  await expect(ask()).rejects.toThrow('also down');
});
