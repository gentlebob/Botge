/** @format */

import { createHash } from 'node:crypto';

import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';

import { llmConfig } from './config/llm-config.ts';
import { canSearch, countSearches, searchNote, WHEN_TO_SEARCH } from './web-search.ts';
import { withSource } from '../modules/chat/source-line.ts';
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
  // The page a web search answer cites.
  readonly source?: string | undefined;
};

// Only Claude can search. The other models get this tool to hand the question over to it.
const HAND_OVER_TOOL: OpenAI.Responses.FunctionTool = {
  type: 'function',
  name: 'web_search',
  description: `Search the web for this message. ${WHEN_TO_SEARCH}`,
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  strict: true
};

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
): Promise<LlmResult & { readonly wantsSearch: boolean }> {
  const { sessionHeader } = config;

  const response = await openai.responses.create(
    {
      ...config.options,
      model: config.model,
      input: input,
      instructions: instructions !== '' ? instructions : null,
      ...(config.sendSafetyIdentifier ? { safety_identifier: userId } : {}),
      ...(offerSearch ? { tools: [...(config.options.tools ?? []), HAND_OVER_TOOL] } : {})
    },
    sessionHeader !== null ?
      { headers: { [sessionHeader]: sessionId(feature, channelId) } }
    : undefined
  );

  return {
    text: response.output_text,
    wantsSearch:
      offerSearch
      && response.output.some(
        (item) => item.type === 'function_call' && item.name === HAND_OVER_TOOL.name
      ),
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

async function requestClaude(
  claude: Readonly<Anthropic>,
  model: string,
  input: OpenAIResponseInput,
  instructions: string,
  stablePrefix: string,
  search: boolean
): Promise<LlmResult> {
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
    // This version of the tool searches directly; the later ones run code first, which is slower.
    ...(search ?
      { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 1 }] }
    : {}),
    messages: [
      {
        role: 'user',
        content: search ? [...content, { type: 'text', text: searchNote() }] : content
      }
    ]
  });

  const { usage } = response;
  const cached = usage.cache_read_input_tokens ?? 0;
  countSearches(usage.server_tool_use?.web_search_requests ?? 0);
  // Text before the results is only "let me look that up".
  const answer = response.content
    .slice(response.content.findLastIndex(({ type }) => type === 'web_search_tool_result') + 1)
    .filter((block) => block.type === 'text');

  return {
    text: response.stop_reason === 'refusal' ? '' : answer.map(({ text }) => text).join(''),
    source: answer
      .flatMap(({ citations }) => citations ?? [])
      .find((citation) => citation.type === 'web_search_result_location')?.url,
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
 *   to. Claude caches it; the others find it by themselves. `search` lets the model have the web
 *   searched once: Claude then writes the whole answer, so no third request has to.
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
  let offerSearch = search && searcher !== undefined && canSearch();
  const askClaude = async (client: Readonly<Anthropic>, model: string): Promise<LlmResult> =>
    requestClaude(client, model, input, instructions, stablePrefix, offerSearch);
  const ask = async ({
    client,
    config: used
  }: (typeof attempts)[number]): Promise<LlmResult & { readonly wantsSearch?: boolean }> =>
    client instanceof Anthropic ?
      askClaude(client, used.model)
    : requestOnce(client, used, input, instructions, userId, feature, channelId, offerSearch);

  for (const [i, attempt] of attempts.entries()) {
    const last = i === attempts.length - 1;
    try {
      let result = await ask(attempt);
      if (result.wantsSearch === true && searcher?.client instanceof Anthropic) {
        // The size of the prompt without the search results, which the caller calibrates on.
        const { inputTokens, cachedInputTokens } = result;
        try {
          const found = await askClaude(searcher.client, searcher.model);
          if (found.text.trim() !== '') return { ...found, inputTokens, cachedInputTokens };
          console.log('Web search answered nothing, answering without it');
        } catch (error) {
          logError(error, 'Web search failed, answering without it');
        }
        offerSearch = false;
        result = await ask(attempt);
      }
      if (last || result.text.trim() !== '') return result;
      console.log(`${attempt.config.model} answered nothing, trying the next one`);
    } catch (error) {
      if (last) throw error;
      logError(error, `${attempt.config.model} failed, trying the next one`);
    }
  }
  throw new Error('No LLM provider');
}

/**
 * Sends a request to the configured OpenAI-compatible Responses API and returns the reply text,
 * with a link to its source when the web was searched.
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
  const { text, source } = await requestLlm(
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
  return withSource(text, source);
}
