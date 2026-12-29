/** @format */

import { createHash } from 'node:crypto';

import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';

import { llmConfig } from './config/llm-config.ts';
import {
  canSearch,
  countSearches,
  resultNote,
  searchDescription,
  searchPrompt
} from './web-search.ts';
import { logError } from '../utils/public/log-error.ts';
import type { ReadonlyOpenAI, OpenAIResponseInput, LlmEndpointConfig } from '../types.ts';

// LLM-backed features. Each gets its own provider session per channel, since
// their prompts share no prefix and can't reuse each other's prompt cache.
export type LlmFeature = 'chatgpt' | 'explain' | 'chat' | 'caption';

/**
 * Stable per-feature, per-channel session ID, hashed so raw Discord IDs are not sent to the
 * provider.
 */
function sessionId(feature: LlmFeature, channelId: string): string {
  const hash = createHash('sha256')
    .update(`botge:${feature}:${channelId}`)
    .digest('hex')
    .slice(0, 32);
  return `ses_${hash}`;
}

const CLAUDE_URL = 'https://api.anthropic.com' as const;

// Tried in order when the feature's own provider fails or answers nothing.
const fallbacks = llmConfig.fallbacks.flatMap(({ apiKeyEnv, baseUrl, model }) => {
  const apiKey = process.env[apiKeyEnv];
  if (apiKey === undefined) return [];
  const options = { apiKey, baseURL: baseUrl, timeout: 60_000 };
  return [{ model, client: baseUrl === CLAUDE_URL ? new Anthropic(options) : new OpenAI(options) }];
});

export type LlmResult = {
  readonly text: string;
  // Prompt size as counted by the provider, when it reports usage.
  readonly inputTokens: number | undefined;
  readonly cachedInputTokens: number | undefined;
  readonly outputTokens: number | undefined;
};

// Every model, Claude too, asks for a search with this tool, then writes the answer from the facts.
// Not "web_search": Grok keeps that name for its own tool and rejects the whole request.
const SEARCH_TOOL = { name: 'search_the_web', strict: true } as const;
const SEARCH_PARAMETERS = {
  type: 'object' as const,
  properties: { query: { type: 'string', description: 'A short search query.' } },
  required: ['query'],
  additionalProperties: false
};
type SearchInput = { readonly query: string };
type Answer = LlmResult & { readonly query: string | undefined };

// This version searches directly; the later ones run code first, which is slower.
const CLAUDE_SEARCH_TOOL: Anthropic.WebSearchTool20250305 = {
  type: 'web_search_20250305',
  name: 'web_search',
  max_uses: 1
};

// Only Claude's own API: OpenCode drops the search tools of its models and answers without them.
const searcher = fallbacks.find(({ client }) => client instanceof Anthropic);
if (llmConfig.webSearch.enabled && searcher === undefined)
  console.warn('⚠️  Web search is enabled but llm.fallbacks has no Claude with a key; it is off.');

async function requestOnce(
  openai: ReadonlyOpenAI,
  config: LlmEndpointConfig,
  input: OpenAIResponseInput,
  instructions: string,
  userId: string,
  feature: LlmFeature,
  channelId: string,
  offerSearch: boolean
): Promise<Answer> {
  const { sessionHeader } = config;

  const response = await openai.responses.create(
    {
      ...config.options,
      model: config.model,
      input: input,
      instructions: instructions !== '' ? instructions : null,
      ...(config.sendSafetyIdentifier ? { safety_identifier: userId } : {}),
      ...(offerSearch ?
        {
          tools: [
            ...(config.options.tools ?? []),
            {
              ...SEARCH_TOOL,
              type: 'function',
              description: searchDescription(),
              parameters: SEARCH_PARAMETERS
            }
          ]
        }
      : {})
    },
    sessionHeader !== null ?
      { headers: { [sessionHeader]: sessionId(feature, channelId) } }
    : undefined
  );

  const call =
    offerSearch ?
      response.output.find(
        (item) => item.type === 'function_call' && item.name === SEARCH_TOOL.name
      )
    : undefined;

  return {
    text: response.output_text,
    query:
      call?.type === 'function_call' ?
        (JSON.parse(call.arguments) as SearchInput).query
      : undefined,
    inputTokens: response.usage?.input_tokens,
    cachedInputTokens: response.usage?.input_tokens_details.cached_tokens,
    outputTokens: response.usage?.output_tokens
  };
}

// Claude only caches up to the end of a block it is told to cache, so a growing history has to be
// cut at the same places every time. A chunk is about 1000 tokens; under 512, Claude won't cache.
// Kept for an hour: chat pauses often outlast the default 5 minutes, and a rewrite costs more.
const CACHE_CHUNK = /[^]{4000,}?\n/g;

function cachedBlocks(text: string, stablePrefix: string): Anthropic.TextBlockParam[] {
  const chunks = text.startsWith(stablePrefix) ? (stablePrefix.match(CACHE_CHUNK) ?? []) : [];
  return [
    ...chunks.map((chunk, i): Anthropic.TextBlockParam => ({
      type: 'text',
      text: chunk,
      ...(i === chunks.length - 1 ? { cache_control: { type: 'ephemeral', ttl: '1h' } } : {})
    })),
    { type: 'text', text: text.slice(chunks.join('').length) }
  ];
}

function readClaude(response: Readonly<Anthropic.Message>): string {
  // Text before the results is only "let me look that up".
  const answer = response.content
    .slice(response.content.findLastIndex(({ type }) => type === 'web_search_tool_result') + 1)
    .filter((block) => block.type === 'text');
  return response.stop_reason === 'refusal' ? '' : answer.map(({ text }) => text).join('');
}

// Kept fast: Claude sees only the query, doesn't think and writes a few facts. No retries, since
// the model can still answer without the search.
async function searchWeb(query: string): Promise<string> {
  const nothing = 'The search did not work. Answer with what you know.';
  if (!(searcher?.client instanceof Anthropic)) return nothing;
  const start = Date.now();
  try {
    const response = await searcher.client.messages.create(
      {
        model: searcher.model,
        max_tokens: 400,
        thinking: { type: 'disabled' },
        output_config: { effort: 'low' },
        tools: [CLAUDE_SEARCH_TOOL],
        messages: [{ role: 'user', content: searchPrompt(query) }]
      },
      { timeout: 15_000, maxRetries: 0 }
    );
    countSearches(response.usage.server_tool_use?.web_search_requests ?? 0);
    // Claude can also answer from memory, and a failed search is no HTTP error. Neither is a fact.
    const found = response.content.some(
      (block) =>
        block.type === 'web_search_tool_result'
        && Array.isArray(block.content)
        && block.content.length > 0
    );
    const facts = found ? readClaude(response) : '';
    console.log(
      `🔎 Web search ${found ? 'took' : 'found nothing in'} ${Date.now() - start} ms: ${query}`
    );
    return facts.trim() === '' ? nothing : facts;
  } catch (error) {
    logError(error, 'Web search failed, answering without it');
    return nothing;
  }
}

async function requestClaude(
  claude: Readonly<Anthropic>,
  model: string,
  input: OpenAIResponseInput,
  instructions: string,
  stablePrefix: string,
  offerSearch: boolean
): Promise<Answer> {
  const content = input
    .flatMap<OpenAI.Responses.ResponseInputContent | string>(
      (item) => (item as OpenAI.Responses.EasyInputMessage).content
    )
    .flatMap(
      (
        part: Readonly<OpenAI.Responses.ResponseInputContent> | string
      ): Anthropic.ContentBlockParam[] => {
        if (typeof part === 'string') return cachedBlocks(part, stablePrefix);
        if (part.type === 'input_text') return [{ type: 'text', text: part.text }];
        if (part.type === 'input_image' && typeof part.image_url === 'string') {
          const [prefix, data] = part.image_url.split('base64,');
          return [
            {
              type: 'image',
              source:
                prefix.startsWith('data:') ?
                  { type: 'base64', media_type: 'image/jpeg', data }
                : { type: 'url', url: part.image_url }
            }
          ];
        }
        return [];
      }
    );

  const response = await claude.messages.create({
    model,
    max_tokens: 8192,
    output_config: { effort: 'low' },
    ...(instructions !== '' ? { system: instructions } : {}),
    ...(offerSearch ?
      {
        tools: [
          { ...SEARCH_TOOL, description: searchDescription(), input_schema: SEARCH_PARAMETERS }
        ]
      }
    : {}),
    messages: [{ role: 'user', content }]
  });

  const { usage } = response;
  const cached = usage.cache_read_input_tokens ?? 0;
  const call = response.content.find((block) => block.type === 'tool_use');

  return {
    text: readClaude(response),
    query: call === undefined ? undefined : (call.input as SearchInput).query,
    // Claude counts cached tokens apart from input_tokens; the others include them.
    inputTokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + cached,
    cachedInputTokens: cached,
    outputTokens: usage.output_tokens
  };
}

/**
 * Sends a request to the configured OpenAI-compatible Responses API, or to the fallbacks if that
 * fails, and returns the reply text with the reported token usage.
 *
 * @param rest - `stablePrefix` is the start of the prompt that later requests repeat and only add
 *   to. Claude caches it; the others find it by themselves. `search` lets the model search the web
 *   once: Claude looks it up, and the model that asked writes the answer.
 */
export async function requestLlm(
  openai: ReadonlyOpenAI,
  config: LlmEndpointConfig,
  ...rest: readonly [
    input: OpenAIResponseInput,
    instructions: string,
    userId: string,
    feature: LlmFeature,
    channelId: string,
    stablePrefix?: string,
    search?: boolean
  ]
): Promise<LlmResult> {
  const [input, instructions, userId, feature, channelId, stablePrefix = '', search = false] = rest;
  const attempts = [
    { client: openai, config },
    ...fallbacks.map(({ client, model }) => ({
      client,
      config: { ...config, model, sendSafetyIdentifier: false }
    }))
  ];
  let messages = input;
  let offerSearch = search && searcher !== undefined && canSearch();
  let searched: Partial<LlmResult> = {};
  const ask = async ({ client, config: used }: (typeof attempts)[number]): Promise<Answer> =>
    client instanceof Anthropic ?
      requestClaude(client, used.model, messages, instructions, stablePrefix, offerSearch)
    : requestOnce(client, used, messages, instructions, userId, feature, channelId, offerSearch);

  for (const [i, attempt] of attempts.entries()) {
    const last = i === attempts.length - 1;
    try {
      let result = await ask(attempt);
      if (result.query !== undefined) {
        const { query, inputTokens, cachedInputTokens } = result;
        // A plain message instead of a tool result: every provider takes it, and a fallback can
        // use what was found. Without the tool, a page can't cause another search.
        messages = [...input, { role: 'user', content: resultNote(query, await searchWeb(query)) }];
        offerSearch = false;
        // The prompt size without the results, which the caller calibrates on.
        searched = { inputTokens, cachedInputTokens };
        result = await ask(attempt);
      }
      if (last || result.text.trim() !== '') return { ...result, ...searched };
      console.log(`${attempt.config.model} answered nothing, trying the next one`);
    } catch (error) {
      if (last) throw error;
      logError(error, `${attempt.config.model} failed, trying the next one`);
    }
  }
  throw new Error('No LLM provider');
}

/**
 * Sends a request to the configured OpenAI-compatible Responses API and returns the reply text.
 */
export async function createLlmResponse(
  openai: ReadonlyOpenAI,
  config: LlmEndpointConfig,
  input: OpenAIResponseInput,
  instructions: string,
  userId: string,
  feature: LlmFeature,
  channelId: string,
  search = false
): Promise<string> {
  const { text } = await requestLlm(
    openai,
    config,
    input,
    instructions,
    userId,
    feature,
    channelId,
    undefined,
    search
  );
  return text;
}
