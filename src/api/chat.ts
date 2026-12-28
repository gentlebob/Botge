/** @format */

import { llmConfig } from './config/llm-config.ts';
import { requestLlm } from './llm.ts';
import { parseJudgement, type LinkJudgement } from '../modules/chat/link-memory.ts';
import { withSource } from '../modules/chat/source-line.ts';
import { updateCalibration } from '../modules/chat/tokens.ts';
import type { LlmChatEnabledConfig, LlmRequestOptions, ReadonlyOpenAI } from '../types.ts';

export type ScoreReplyOpportunityResult = {
  readonly score: number;
  readonly shouldReply: boolean;
  readonly reason: string;
  // Unvalidated; see resolveReaction.
  readonly react: unknown;
};

type ScoreReplyOpportunityResponse = {
  readonly score?: number;
  readonly should_reply?: boolean;
  readonly reason?: string;
  readonly react?: unknown;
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

export function chatConfig(): LlmChatEnabledConfig {
  const { chat } = llmConfig;
  if (!chat.enabled) throw new Error('Chat is not enabled.');

  return chat;
}

/**
 * A channel's prompt text: the rendered history, the name to call each person
 * in it by, and the earlier shared links that fit the talk (see ChatService.prompt).
 */
export type ChatPrompt = {
  readonly history: string;
  readonly participants: string;
  readonly shared?: string;
  // No later request repeats this history, so caching it would only cost extra.
  readonly oneOff?: boolean;
};

// Fill in a prompt's "{key}" placeholder.
function fill(prompt: string, key: string, value: string): string {
  return prompt.replaceAll(`{${key}}`, () => value);
}

function historyText({ history }: ChatPrompt): string {
  return `[Recent chat]\n${history}`;
}

// The shared links go after the participants, so the history prefix stays cache-stable.
function buildContent(prompt: ChatPrompt, taskPrompt: string): string {
  const shared =
    prompt.shared === undefined || prompt.shared === '' ?
      ''
    : `${chatConfig().systemPrompts.sharedLinks}\n${prompt.shared}\n\n`;
  return `${historyText(prompt)}\n\n[Participants]\n${prompt.participants}\n\n${shared}${taskPrompt}`;
}

/**
 * Send a single-turn request to the configured chat provider.
 *
 * Prompt cache layout: providers reuse the cached tokens of the longest
 * matching prompt prefix. Every request therefore starts with the exact same
 * text — the chat history — and only differs in what comes after it: the
 * participants (nicknames change any time) and `taskPrompt`. That lets scoring
 * and reply generation share one cached prefix. There is deliberately no
 * system message: a per-task system prompt would sit before the history and
 * make the prefixes diverge at the first token.
 *
 * @param prompt - Chat history (the stable, cacheable part) and participants
 * @param taskPrompt - Task-specific instructions, appended last
 * @param extraOptions - Request options merged over the configured ones
 * @param search - Let the model search the web first
 */
async function sendChatPrompt(
  context: ChatRequestContext,
  prompt: ChatPrompt,
  taskPrompt: string,
  extraOptions: LlmRequestOptions = {},
  search = false
): Promise<{ readonly text: string; readonly source: string | undefined }> {
  const config = chatConfig();
  const content = buildContent(prompt, taskPrompt);

  const result = await requestLlm(
    context.openai,
    { ...config, options: { ...config.options, ...extraOptions } },
    [{ role: 'user', content }],
    '',
    context.userId,
    'chat',
    context.channelId,
    prompt.oneOff === true ? undefined : historyText(prompt),
    search
  );
  const reply = result.text.trim();
  if (result.inputTokens !== undefined) updateCalibration(content, result.inputTokens);

  console.log(
    `prompt (${result.inputTokens ?? '?'} tokens, ${result.cachedInputTokens ?? '?'} cached, ${result.outputTokens ?? '?'} out): ${content}\nResponse: ${reply}`
  );
  return { text: reply, source: result.source };
}

/**
 * Ask the model to score whether a reply opportunity exists, and which reaction fits better
 * than silence.
 * Returns an object with shouldReply, reason, score and react fields.
 *
 * @param allowedReactions - The reactions to offer; empty turns reactions off.
 */
export async function scoreReplyOpportunity(
  context: ChatRequestContext,
  prompt: ChatPrompt,
  allowedReactions: readonly string[] = []
): Promise<ScoreReplyOpportunityResult> {
  const { systemPrompts, reactions } = chatConfig();
  const reactNote =
    reactions.enabled && allowedReactions.length > 0 ?
      ` ${fill(systemPrompts.scoreReaction, 'reactions', allowedReactions.join(', '))}\n${reactions.prompt.join('\n')}`
    : '';
  const taskPrompt = `[Instructions]\n${systemPrompts.format}\n\n${systemPrompts.scoreReplyOpportunity}\n\n${systemPrompts.scoreTask}${reactNote}`;
  const { text: raw } = await sendChatPrompt(context, prompt, taskPrompt);

  try {
    const clean = raw.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(clean) as ScoreReplyOpportunityResponse;

    return {
      score: parsed.score ?? 0,
      shouldReply: parsed.should_reply === true,
      reason: parsed.reason ?? '',
      react: parsed.react ?? null
    };
  } catch {
    console.warn('⚠️  Failed to parse scoring JSON:', raw);

    return { score: 0, shouldReply: false, reason: 'parse error', react: null };
  }
}

/**
 * Ask whether the link in `post` (a rendered message) is worth remembering; undefined when the answer is unusable.
 *
 * @param criteria - How to rate it (llm.chat.linkMemory.prompt).
 */
export async function judgeLink(
  context: ChatRequestContext,
  post: string,
  criteria: string
): Promise<LinkJudgement | undefined> {
  const taskPrompt = `[Instructions]\n${fill(chatConfig().systemPrompts.judgeLink, 'criteria', criteria)}`;
  const { text: raw } = await sendChatPrompt(
    context,
    { history: post, participants: '', oneOff: true },
    taskPrompt
  );

  const judgement = parseJudgement(raw);
  if (judgement === undefined) console.warn('⚠️  Failed to parse link judgement JSON:', raw);
  return judgement;
}

function finalMessage(raw: string): string {
  return (raw.split(raw.includes('<reply>') ? '<reply>' : '\n\n').at(-1) ?? '')
    .replace(/<\/reply>[^]*/, '')
    .trim();
}

export async function roastTagger(context: ChatRequestContext, history: string): Promise<string> {
  const { systemPrompts, replyOptions } = chatConfig();
  const taskPrompt = `[Instructions]\n${systemPrompts.format}\n\n${systemPrompts.roastTagger}\n\n${systemPrompts.replyOutput}`;

  const { text } = await sendChatPrompt(
    context,
    { history, participants: '', oneOff: true },
    taskPrompt,
    replyOptions
  );
  return finalMessage(text);
}

/**
 * Generate a reply to the last message of the history, with one of the configured prompts picked
 * at random by weight on every call.
 *
 * @param search - Let the model search the web first, when llm.webSearch is on.
 */
export async function generateReply(
  context: ChatRequestContext,
  prompt: ChatPrompt,
  allowedReactions: readonly string[] = [],
  search = false
): Promise<string> {
  const { systemPrompts, replyOptions, reactions } = chatConfig();
  const reactNote =
    reactions.enabled && allowedReactions.length > 0 ?
      `\n\n${fill(systemPrompts.replyReaction, 'reactions', allowedReactions.join(', '))}\n${reactions.prompt.join('\n')}`
    : '';
  const taskPrompt = `[Instructions]\n${systemPrompts.format}\n\n${systemPrompts.generateReply()}\n\n${systemPrompts.replyTask}${reactNote}\n\n${systemPrompts.replyOutput}`;

  const { text, source } = await sendChatPrompt(context, prompt, taskPrompt, replyOptions, search);
  return withSource(finalMessage(text), source);
}
