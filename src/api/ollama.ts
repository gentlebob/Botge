/** @format */

import { ollamaConfig } from './config/ollama-config.ts';

type OllamaChatResponse = {
  readonly message?: { readonly content?: string };
  readonly prompt_eval_count?: number;
};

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

const DEFAULT_KEEP_ALIVE = '1h' as const;

// Room left in num_ctx for the model's answer (and any thinking tokens).
const RESPONSE_RESERVE_TOKENS = 1024;
// Tokens the chat template wraps around the message (turn markers etc.).
const TEMPLATE_OVERHEAD_TOKENS = 32;
const MAX_CALIBRATION = 3;

// Multiplier applied to the heuristic estimate. Starts at 1 and is raised
// whenever Ollama reports more prompt tokens than estimated. It never goes down:
// a prompt Ollama silently truncated reports *fewer* tokens, so only
// underestimates are trustworthy.
let calibration = 1;

/**
 * Thrown before sending when the prompt would not fit in num_ctx. Ollama
 * doesn't reject such prompts, it silently cuts tokens out of them, which
 * also breaks KV cache reuse.
 */
export class PromptTooLongError extends Error {
  public readonly excessTokens: number;

  public constructor(excessTokens: number) {
    super(`Prompt exceeds the context budget by ~${excessTokens} tokens.`);
    this.name = 'PromptTooLongError';
    this.excessTokens = excessTokens;
  }
}

/**
 * Thrown by enqueueOllama() when a task waited in the queue longer than its
 * maxWaitMs. The task itself never ran.
 */
export class OllamaQueueExpiredError extends Error {
  public readonly waitedMs: number;

  public constructor(waitedMs: number) {
    super(`Dropped after waiting ${Math.round(waitedMs / 1000)}s in the Ollama queue.`);
    this.name = 'OllamaQueueExpiredError';
    this.waitedMs = waitedMs;
  }
}

// Settles when the last queued task has finished; never rejects.
let queueTail: Promise<unknown> = Promise.resolve();
let queuedTasks = 0;

/**
 * Run `task` after every previously queued task has finished, so Ollama never
 * gets more than one request at a time (the local model has limited compute).
 * Tasks run in FIFO order. A task may make several Ollama calls (e.g. score
 * then generate); they run back to back, nothing else interleaves, and they
 * share the KV cached history prefix.
 *
 * All calls to scoreReplyOpportunity() / generateReply() must go through here.
 *
 * @param maxWaitMs - If the task can't start within this long of being queued,
 *   skip it and reject with OllamaQueueExpiredError. Omit to always run it.
 */
export async function enqueueOllama<T>(task: () => Promise<T>, maxWaitMs?: number): Promise<T> {
  const queuedAt = Date.now();
  if (queuedTasks > 0) console.log(`⏳ Ollama busy, queued behind ${queuedTasks} task(s)`);
  queuedTasks++;

  const result = queueTail.then(async () => {
    const waitedMs = Date.now() - queuedAt;
    if (maxWaitMs !== undefined && waitedMs > maxWaitMs) throw new OllamaQueueExpiredError(waitedMs);

    return await task();
  });
  queueTail = result
    .catch(() => undefined)
    .finally(() => {
      queuedTasks--;
    });

  return await result;
}

/**
 * Heuristic token count, uncalibrated. Gemma tokenizes every digit separately
 * (Discord mentions/emotes are 18-digit IDs), and ordinary text is ~4 chars per
 * token, so this usually overestimates rather than under.
 */
export function estimateTokensRaw(text: string): number {
  const digits = text.replace(/\D/g, '').length;

  return digits + Math.ceil((text.length - digits) / 4) + 1;
}

/**
 * Convert a raw estimate to the expected real token count, using the
 * calibration learned from Ollama's reported prompt sizes.
 */
export function calibrateTokens(rawTokens: number): number {
  return Math.ceil(rawTokens * calibration);
}

function promptBudget(): number {
  if (!ollamaConfig.enabled) throw new Error('Ollama is not enabled.');

  return ollamaConfig.options.num_ctx - RESPONSE_RESERVE_TOKENS;
}

/** Expected prompt tokens minus the budget; > 0 means it won't fit. */
function promptExcess(content: string): number {
  return calibrateTokens(estimateTokensRaw(content) + TEMPLATE_OVERHEAD_TOKENS) - promptBudget();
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
 * Send a single-turn chat request to the local Ollama instance. Callers must
 * be running inside enqueueOllama() so requests never overlap.
 *
 * KV cache layout: Ollama reuses the cached tokens of the longest matching
 * prompt prefix. Every request therefore starts with the exact same text — the
 * chat history — and only differs in `taskPrompt`, which comes after it. That
 * lets scoring and reply generation share one cached prefix instead of evicting
 * each other. There is deliberately no system message: a per-task system prompt
 * would sit before the history and make the prefixes diverge at the first token.
 *
 * @param recentHistory - Chat history, the stable (cacheable) part of the prompt
 * @param taskPrompt - Task-specific instructions, appended after the history
 */
async function ollamaChat(recentHistory: string, taskPrompt: string): Promise<string> {
  if (!ollamaConfig.enabled) throw new Error('Ollama is not enabled.');

  const { baseUrl, model, options, keepAlive } = ollamaConfig;
  const content = buildContent(recentHistory, taskPrompt);

  const excess = promptExcess(content);
  if (excess > 0) throw new PromptTooLongError(excess);

  const response = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      // Unloading the model also drops its KV cache; Ollama's default is 5 min.
      keep_alive: keepAlive ?? DEFAULT_KEEP_ALIVE,
      options,
      messages: [{ role: 'user', content }]
    })
  });
  if (!response.ok)
    throw new Error(`Ollama API error ${response.status}: ${await response.text()}`);

  const data = (await response.json()) as OllamaChatResponse;
  const reply = data.message?.content?.trim() ?? '';
  if (data.prompt_eval_count !== undefined) updateCalibration(content, data.prompt_eval_count);

  console.log(
    `prompt (${data.prompt_eval_count ?? '?'}/${options.num_ctx} tokens): ${content}\nResponse: ${reply}`
  );
  return reply;
}

/**
 * Ask the model to score whether a reply opportunity exists.
 * Returns an object with shouldReply, reason, and score fields.
 */
export async function scoreReplyOpportunity(
  recentHistory: string
): Promise<ScoreReplyOpportunityResult> {
  if (!ollamaConfig.enabled) throw new Error('Ollama is not enabled.');

  const { botName } = ollamaConfig;
  const instructions = ollamaConfig.systemPrompts.scoreReplyOpportunity;
  const taskPrompt = `[Instructions]\n${instructions}\n\nShould ${botName} reply to [Recent chat]? Respond with JSON only.`;
  const raw = await ollamaChat(recentHistory, taskPrompt);

  try {
    const clean = raw.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(clean) as ScoreReplyOpportunityResponse;

    return {
      score: parsed.score ?? 0,
      shouldReply: parsed.should_reply === true,
      // shouldReply: (parsed.score ?? 0) >= 7,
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
export async function generateReply(recentHistory: string): Promise<string> {
  if (!ollamaConfig.enabled) throw new Error('Ollama is not enabled.');

  const { botName } = ollamaConfig;
  const instructions = ollamaConfig.systemPrompts.generateReply;
  const taskPrompt = `[Instructions]\n${instructions}\n\nWrite your reply to the last message in [Recent chat] as ${botName}. One short message only.`;

  return await ollamaChat(recentHistory, taskPrompt);
}
