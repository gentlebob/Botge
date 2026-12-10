/** @format */

import { llmConfig } from './config/llm-config.ts';
import { requestLlm } from './llm.ts';
import type { LlmChatEnabledConfig, ReadonlyOpenAI } from '../types.ts';

type ScoreReplyOpportunityResult = {
  readonly score: number;
  readonly shouldReply: boolean;
  readonly reason: string;
};

type ScoreReplyOpportunityResponse = {
  readonly score?: number;
  readonly should_reply?: boolean;
  readonly reason?: string;
};

/**
 * Who and where a chat request is for: the client to send it with, the Discord user it answers
 * (for safety_identifier) and the channel (for the provider session ID).
 */
export type ChatRequestContext = {
  readonly openai: ReadonlyOpenAI;
  readonly userId: string;
  readonly channelId: string;
};

// Tokens the provider wraps around the message (role markers etc.).
const TEMPLATE_OVERHEAD_TOKENS = 32;
const MAX_CALIBRATION = 3;

// Multiplier applied to the heuristic estimate. Starts at 1 and is raised
// whenever the provider reports more input tokens than estimated. It never
// goes down, so the history is trimmed early rather than late.
let calibration = 1;

export function chatConfig(): LlmChatEnabledConfig {
  const { chat } = llmConfig;
  if (!chat.enabled) throw new Error('Chat is not enabled.');

  return chat;
}

/**
 * Heuristic token count, uncalibrated. Some tokenizers split every digit
 * (Discord mentions/emotes are 18-digit IDs), and ordinary text is ~4 chars per
 * token, so this usually overestimates rather than under.
 */
export function estimateTokensRaw(text: string): number {
  const digits = text.replace(/\D/g, '').length;

  return digits + Math.ceil((text.length - digits) / 4) + 1;
}

/**
 * Convert a raw estimate to the expected real token count, using the
 * calibration learned from the provider's reported prompt sizes.
 */
export function calibrateTokens(rawTokens: number): number {
  return Math.ceil(rawTokens * calibration);
}

function updateCalibration(content: string, actualTokens: number): void {
  const ratio = actualTokens / (estimateTokensRaw(content) + TEMPLATE_OVERHEAD_TOKENS);
  if (ratio <= calibration) return;

  // A small margin so the next similar prompt doesn't land exactly on the limit.
  calibration = Math.min(ratio * 1.05, MAX_CALIBRATION);
  console.warn(
    `⚠️  Token estimate was low (${actualTokens} actual), calibration now ×${calibration.toFixed(2)}`
  );
}

function buildContent(recentHistory: string, taskPrompt: string): string {
  return `[Recent chat]\n${recentHistory}\n\n${taskPrompt}`;
}

/**
 * Send a single-turn request to the configured chat provider.
 *
 * Prompt cache layout: providers reuse the cached tokens of the longest
 * matching prompt prefix. Every request therefore starts with the exact same
 * text — the chat history — and only differs in `taskPrompt`, which comes after
 * it. That lets scoring and reply generation share one cached prefix. There is
 * deliberately no system message: a per-task system prompt would sit before the
 * history and make the prefixes diverge at the first token.
 *
 * @param recentHistory - Chat history, the stable (cacheable) part of the prompt
 * @param taskPrompt - Task-specific instructions, appended after the history
 */
async function sendChatPrompt(
  context: ChatRequestContext,
  recentHistory: string,
  taskPrompt: string
): Promise<string> {
  const config = chatConfig();
  const content = buildContent(recentHistory, taskPrompt);

  const result = await requestLlm(
    context.openai,
    config,
    [{ role: 'user', content }],
    '',
    context.userId,
    'chat',
    context.channelId
  );
  const reply = result.text.trim();
  if (result.inputTokens !== undefined) updateCalibration(content, result.inputTokens);

  console.log(
    `prompt (${result.inputTokens ?? '?'} tokens, ${result.cachedInputTokens ?? '?'} cached): ${content}\nResponse: ${reply}`
  );
  return reply;
}

/**
 * Ask the model to score whether a reply opportunity exists.
 * Returns an object with shouldReply, reason, and score fields.
 */
export async function scoreReplyOpportunity(
  context: ChatRequestContext,
  recentHistory: string
): Promise<ScoreReplyOpportunityResult> {
  const { botName, systemPrompts } = chatConfig();
  const taskPrompt = `[Instructions]\n${systemPrompts.scoreReplyOpportunity}\n\nShould ${botName} reply to [Recent chat]? Respond with JSON only.`;
  const raw = await sendChatPrompt(context, recentHistory, taskPrompt);

  try {
    const clean = raw.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(clean) as ScoreReplyOpportunityResponse;

    return {
      score: parsed.score ?? 0,
      shouldReply: parsed.should_reply === true,
      reason: parsed.reason ?? ''
    };
  } catch {
    console.warn('⚠️  Failed to parse scoring JSON:', raw);

    return { score: 0, shouldReply: false, reason: 'parse error' };
  }
}

/**
 * Generate a reply given recent chat history.
 *
 * @param recentHistory - Last N messages formatted as "Author: message"
 */
export async function generateReply(
  context: ChatRequestContext,
  recentHistory: string
): Promise<string> {
  const { botName, systemPrompts } = chatConfig();
  const taskPrompt = `[Instructions]\n${systemPrompts.generateReply}\n\nWrite your reply to the last message in [Recent chat] as ${botName}. One short message only.`;

  return await sendChatPrompt(context, recentHistory, taskPrompt);
}
