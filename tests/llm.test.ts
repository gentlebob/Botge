/** @format */

// Base64 test data
// cspell:ignore QUJD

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
    webSearch: { enabled: true, maxPerDay: 3 },
    fallbacks: [
      { apiKeyEnv: 'UNSET_KEY', baseUrl: 'https://unset.test', model: 'unset' },
      { apiKeyEnv: 'BACKUP_KEY', baseUrl: 'https://backup.test', model: 'backup' },
      { apiKeyEnv: 'CLAUDE_KEY', baseUrl: 'https://api.anthropic.com', model: 'haiku' }
    ]
  }
}));

const { createLlmResponse, requestLlm } = await import('src/api/llm.ts');
const { searchQuery } = await import('src/api/web-search.ts');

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

type SentBlock = { readonly text: string; readonly cache_control?: unknown };

const line = (n: number): string => `#${n} @user: ${'hello '.repeat(20)}`;
const history = (count: number): string =>
  Array.from({ length: count }, (_, i) => line(i)).join('\n');

const askClaude = async (
  stablePrefix: string | undefined,
  text: string
): Promise<{ readonly blocks: readonly SentBlock[]; readonly inputTokens: number | undefined }> => {
  main.mockRejectedValue(new Error('down'));
  backup.mockRejectedValue(new Error('down'));
  claude.mockResolvedValue({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: 'ok' }],
    usage: {
      input_tokens: 5,
      cache_creation_input_tokens: 10,
      cache_read_input_tokens: 100,
      output_tokens: 2
    }
  });
  const { inputTokens } = await requestLlm(
    { responses: { create: main } } as never,
    { model: 'main', options: {}, sessionHeader: null } as never,
    [{ role: 'user', content: text }],
    '',
    'u1',
    'chat',
    'c1',
    stablePrefix
  );
  const [{ messages }] = claude.mock.lastCall as [
    { readonly messages: readonly [{ readonly content: readonly SentBlock[] }] }
  ];
  return { blocks: messages[0].content, inputTokens };
};

test('caches a growing history on Claude so the next request can reuse it', async () => {
  const marked = (blocks: readonly SentBlock[]): number =>
    blocks.findIndex((block) => block.cache_control !== undefined);
  const first = `${history(100)}\n\ntask one`;
  const second = `${history(180)}\n\ntask two`;

  const { blocks: before, inputTokens } = await askClaude(history(100), first);
  const { blocks: after } = await askClaude(history(180), second);

  expect(before.map(({ text }) => text).join('')).toBe(first);
  expect(after.map(({ text }) => text).join('')).toBe(second);
  expect(before.filter((block) => block.cache_control !== undefined)).toHaveLength(1);
  expect(marked(before)).toBe(before.length - 2);
  expect(marked(after)).toBeGreaterThan(marked(before));
  const cached = before.slice(0, marked(before) + 1).map(({ text }) => text);
  expect(after.slice(0, cached.length).map(({ text }) => text)).toEqual(cached);
  expect(inputTokens).toBe(115);
});

test.each([
  ['a short history', history(3)],
  ['no stable start', undefined]
])('sends Claude one uncached block for %s', async (_name, stablePrefix) => {
  const text = `${stablePrefix ?? history(100)}\n\ntask`;
  expect((await askClaude(stablePrefix, text)).blocks).toEqual([{ type: 'text', text }]);
});

test('fails when every provider fails', async () => {
  main.mockRejectedValue(new Error('down'));
  backup.mockRejectedValue(new Error('down'));
  claude.mockRejectedValue(new Error('also down'));
  await expect(ask()).rejects.toThrow('also down');
});

const sentMessages = (): unknown => (main.mock.lastCall?.[0] as { readonly input: unknown }).input;
const searchable = async (): ReturnType<typeof requestLlm> =>
  requestLlm(
    { responses: { create: main } } as never,
    { model: 'main', options: {}, sessionHeader: null } as never,
    [{ role: 'user', content: 'who won?' }],
    '',
    'u1',
    'chat',
    'c1',
    undefined,
    true
  );
const ASKS_SEARCH = {
  output_text: '<reply>SEARCH: final score</reply>',
  usage: { input_tokens: 7, input_tokens_details: { cached_tokens: 3 }, output_tokens: 1 }
};
const searched = (count: number): object => ({
  stop_reason: 'end_turn',
  content: [
    { type: 'text', text: 'Let me look. ' },
    { type: 'server_tool_use', name: 'web_search' },
    { type: 'web_search_tool_result', content: [{ type: 'web_search_result' }] },
    { type: 'text', text: 'Red ', citations: null },
    {
      type: 'text',
      text: 'won.',
      citations: [{ type: 'web_search_result_location', url: 'https://www.news.test/a' }]
    }
  ],
  usage: { input_tokens: 900, output_tokens: 2, server_tool_use: { web_search_requests: count } }
});

test('does not search unless the caller allows it', async () => {
  main.mockResolvedValue({ output_text: 'SEARCH: final score' });
  expect(await ask()).toBe('SEARCH: final score');
  expect(JSON.stringify(sentMessages())).not.toContain('[Web search]');
  expect(claude).not.toHaveBeenCalled();
});

test.each([
  ['SEARCH: final score', 'final score'],
  ['let me look\n\nSEARCH:  final score  \n', 'final score'],
  ['<reply>\nSEARCH: final score</reply>', 'final score'],
  ['SEARCH: ', undefined],
  ['do your own SEARCH: lazy', undefined],
  ['search: lowercase is just chat', undefined]
])('reads the search in %j', (text, query) => {
  expect(searchQuery(text)).toBe(query);
});

test('answers itself when the model needs no search', async () => {
  main.mockResolvedValue({ output_text: 'from main', output: [{ type: 'message' }] });
  expect((await searchable()).text).toBe('from main');
  // Plain text, since OpenCode changes or drops tools for some models.
  expect(main.mock.lastCall?.[0]).not.toHaveProperty('tools');
  expect(JSON.stringify(sentMessages())).toContain(
    `Today is ${new Date().toISOString().slice(0, 10)}`
  );
  expect(claude).not.toHaveBeenCalled();
});

test('answers without the search when it fails', async () => {
  main.mockResolvedValueOnce(ASKS_SEARCH).mockResolvedValueOnce({ output_text: 'my guess' });
  claude.mockRejectedValue(new Error('web search is not enabled'));
  expect(await searchable()).toMatchObject({ text: 'my guess' });
  expect(JSON.stringify(sentMessages())).not.toContain('[Web search]');
});

test.each([
  ['Claude does not search', []],
  [
    'the search fails inside a good response',
    [
      {
        type: 'web_search_tool_result',
        content: { type: 'web_search_tool_result_error', error_code: 'unavailable' }
      }
    ]
  ],
  ['the search finds no pages', [{ type: 'web_search_tool_result', content: [] }]]
])('does not pass on facts when %s', async (_, blocks) => {
  main.mockResolvedValueOnce(ASKS_SEARCH).mockResolvedValueOnce({ output_text: 'my guess' });
  claude.mockResolvedValue({
    stop_reason: 'end_turn',
    content: [...blocks, { type: 'text', text: 'From memory, Blue won.' }],
    usage: { input_tokens: 9, output_tokens: 2 }
  });
  expect((await searchable()).text).toBe('my guess');
  expect(JSON.stringify(sentMessages())).toContain('The search did not work');
  expect(JSON.stringify(sentMessages())).not.toContain('Blue won');
});

test('lets Claude search and the asking model answer, then stops at the daily cap', async () => {
  main.mockResolvedValueOnce(ASKS_SEARCH).mockResolvedValueOnce({ output_text: 'Red, obviously.' });
  claude.mockResolvedValue(searched(1));
  expect(await searchable()).toMatchObject({
    text: 'Red, obviously.',
    inputTokens: 7,
    cachedInputTokens: 3
  });
  const [request] = claude.mock.lastCall as [Readonly<Record<string, unknown>>];
  expect(request).toMatchObject({ max_tokens: 400, tools: [{ name: 'web_search', max_uses: 1 }] });
  // Claude gets the query, not the chat.
  expect(JSON.stringify(request['messages'])).toContain('final score');
  expect(JSON.stringify(request['messages'])).not.toContain('who won?');
  expect(sentMessages()).toEqual([
    { role: 'user', content: 'who won?' },
    { role: 'user', content: expect.stringContaining('Red won.') as string }
  ]);
  expect(JSON.stringify(sentMessages())).not.toContain('[Web search]');

  // Claude asks for a search the same way, so its own reply is written from the facts too.
  main.mockRejectedValue(new Error('down'));
  backup.mockRejectedValue(new Error('down'));
  claude
    .mockResolvedValueOnce({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'SEARCH: final score' }],
      usage: { input_tokens: 5, output_tokens: 2 }
    })
    .mockResolvedValueOnce(searched(2))
    .mockResolvedValueOnce({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Red, again.' }],
      usage: { input_tokens: 5, output_tokens: 2 }
    });
  expect((await searchable()).text).toBe('Red, again.');
  expect(JSON.stringify(claude.mock.lastCall?.[0])).not.toContain('[Web search]');
  expect(JSON.stringify(claude.mock.lastCall?.[0])).toContain('Red won.');

  main.mockReset().mockResolvedValue({ output_text: 'from main' });
  expect((await searchable()).text).toBe('from main');
  expect(JSON.stringify(sentMessages())).not.toContain('[Web search]');
});

test('a fallback uses what was already found', async () => {
  vi.useFakeTimers({ now: Date.now() + 86_400_000, toFake: ['Date'] });
  main.mockResolvedValueOnce(ASKS_SEARCH).mockRejectedValueOnce(new Error('down'));
  claude.mockResolvedValue(searched(1));
  expect(await searchable()).toMatchObject({ text: 'from backup' });
  expect(claude).toHaveBeenCalledOnce();
  expect(JSON.stringify(backup.mock.lastCall?.[0])).toContain('Red won.');
  vi.useRealTimers();
});
