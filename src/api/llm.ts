/** @format */

import { createHash } from 'node:crypto';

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

export type LlmResult = {
  readonly text: string;
  // Prompt size as counted by the provider, when it reports usage.
  readonly inputTokens: number | undefined;
  readonly cachedInputTokens: number | undefined;
  readonly outputTokens: number | undefined;
};

/**
 * Sends a request to the configured OpenAI-compatible Responses API and returns the reply text
 * with the reported token usage.
 */
export async function requestLlm(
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
