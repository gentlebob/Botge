/** @format */

import { createHash } from 'node:crypto';

import { llmConfig } from './config/llm-config.ts';
import type { ReadonlyOpenAI, OpenAIResponseInput } from '../types.ts';

/**
 * Stable per-channel session ID, hashed so raw Discord IDs are not sent to the provider.
 */
function sessionId(channelId: string): string {
  const hash = createHash('sha256').update(`botge:${channelId}`).digest('hex').slice(0, 32);
  return `ses_${hash}`;
}

/**
 * Sends a request to the configured OpenAI-compatible Responses API and returns the reply text.
 */
export async function createLlmResponse(
  openai: ReadonlyOpenAI,
  input: OpenAIResponseInput,
  instructions: string,
  userId: string,
  channelId: string
): Promise<string> {
  const { sessionHeader } = llmConfig;

  const response = await openai.responses.create(
    {
      ...llmConfig.options,
      model: llmConfig.model,
      input: input,
      instructions: instructions !== '' ? instructions : null,
      ...(llmConfig.sendSafetyIdentifier ? { safety_identifier: userId } : {})
    },
    sessionHeader !== null ? { headers: { [sessionHeader]: sessionId(channelId) } } : undefined
  );

  return response.output_text;
}
