/** @format */

import { createHash } from 'node:crypto';

import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';

import { llmConfig } from './config/llm-config.ts';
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

async function requestOnce(
  openai: ReadonlyOpenAI,
  config: LlmEndpointConfig,
  input: OpenAIResponseInput,
  instructions: string,
  userId: string,
  feature: LlmFeature,
  channelId: string
): Promise<LlmResult> {
  const { sessionHeader } = config;

  const response = await openai.responses.create(
    {
      ...config.options,
      model: config.model,
      input: input,
      instructions: instructions !== '' ? instructions : null,
      ...(config.sendSafetyIdentifier ? { safety_identifier: userId } : {})
    },
    sessionHeader !== null ?
      { headers: { [sessionHeader]: sessionId(feature, channelId) } }
    : undefined
  );

  return {
    text: response.output_text,
    inputTokens: response.usage?.input_tokens,
    cachedInputTokens: response.usage?.input_tokens_details.cached_tokens,
    outputTokens: response.usage?.output_tokens
  };
}

async function requestClaude(
  claude: Readonly<Anthropic>,
  model: string,
  input: OpenAIResponseInput,
  instructions: string
): Promise<LlmResult> {
  const content = input
    .flatMap<OpenAI.Responses.ResponseInputContent | string>(
      (item) => (item as OpenAI.Responses.EasyInputMessage).content
    )
    .flatMap(
      (
        part: Readonly<OpenAI.Responses.ResponseInputContent> | string
      ): Anthropic.ContentBlockParam[] => {
        if (typeof part === 'string') return [{ type: 'text', text: part }];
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
    messages: [{ role: 'user', content }]
  });

  return {
    text:
      response.stop_reason === 'refusal' ?
        ''
      : response.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
    inputTokens: response.usage.input_tokens,
    cachedInputTokens: response.usage.cache_read_input_tokens ?? undefined,
    outputTokens: response.usage.output_tokens
  };
}

/**
 * Sends a request to the configured OpenAI-compatible Responses API, or to the fallbacks if that
 * fails, and returns the reply text with the reported token usage.
 */
export async function requestLlm(
  openai: ReadonlyOpenAI,
  config: LlmEndpointConfig,
  ...rest: readonly [
    input: OpenAIResponseInput,
    instructions: string,
    userId: string,
    feature: LlmFeature,
    channelId: string
  ]
): Promise<LlmResult> {
  const attempts = [
    { client: openai, config },
    ...fallbacks.map(({ client, model }) => ({
      client,
      config: { ...config, model, sendSafetyIdentifier: false }
    }))
  ];
  for (const [i, attempt] of attempts.entries()) {
    const last = i === attempts.length - 1;
    try {
      const result =
        attempt.client instanceof Anthropic ?
          await requestClaude(attempt.client, attempt.config.model, rest[0], rest[1])
        : await requestOnce(attempt.client, attempt.config, ...rest);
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
 * Sends a request to the configured OpenAI-compatible Responses API and returns the reply text.
 */
export async function createLlmResponse(
  openai: ReadonlyOpenAI,
  config: LlmEndpointConfig,
  input: OpenAIResponseInput,
  instructions: string,
  userId: string,
  feature: LlmFeature,
  channelId: string
): Promise<string> {
  return (await requestLlm(openai, config, input, instructions, userId, feature, channelId)).text;
}
