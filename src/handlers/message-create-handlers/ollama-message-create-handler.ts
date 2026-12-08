/** @format */

import type { OmitPartialGroupDMChannel, Message } from 'discord.js';

import {
  scoreReplyOpportunity,
  generateReply,
  enqueueOllama,
  estimateTokensRaw,
  calibrateTokens,
  PromptTooLongError,
  OllamaQueueExpiredError
} from '../../api/ollama.ts';
import { logError } from '../../utils/public/log-error.ts';
import { ollamaConfig } from '../../api/config/ollama-config.ts';

type BufferEntry = {
  readonly author: string;
  readonly content: string;
  readonly timestamp: string;
  readonly rawTokens: number; // uncalibrated estimate, see calibrateTokens()
};

type TextChannel = OmitPartialGroupDMChannel<Message>['channel'];

// A free-text evaluation that can't start within this long is dropped.
const EVALUATION_MAX_QUEUE_WAIT_MS = 60_000;

// Map of channelId → array of message objects
const buffers = new Map<string, BufferEntry[]>();
const lastReplyTime = new Map<string, number>();

function formatEntry(author: string, content: string): string {
  return `${author}: ${content}`;
}

/**
 * Format a channel's chat history as a readable string for the prompt.
 *
 * @param lastN - Only include the most recent N messages
 */
function getFormattedHistory(channelId: string, lastN?: number): string {
  const buffer = buffers.get(channelId) ?? [];
  const entries = lastN === undefined ? buffer : buffer.slice(-lastN);

  return entries.map((msg: BufferEntry) => formatEntry(msg.author, msg.content)).join('\n');
}

/**
 * Add a message to a channel's buffer.
 *
 * The buffer only grows until it passes the high watermark, then is cut down to
 * the low watermark in one go. Between cuts the prompt prefix stays identical,
 * so Ollama reuses its KV cache and only evaluates the newly appended messages.
 */
function addMessage(channelId: string, authorName: string, content: string): void {
  if (!ollamaConfig.enabled) throw new Error('Ollama is not enabled.');

  const buffer = buffers.get(channelId) ?? [];

  buffer.push({
    author: authorName,
    content,
    timestamp: new Date().toISOString(),
    rawTokens: estimateTokensRaw(formatEntry(authorName, content))
  });
  buffers.set(channelId, buffer);

  const { historyHighWatermarkTokens, historyLowWatermarkTokens } = ollamaConfig.behavior;
  if (bufferTokens(buffer) > historyHighWatermarkTokens)
    trimHistory(channelId, historyLowWatermarkTokens);
}

function bufferTokens(buffer: readonly BufferEntry[]): number {
  return calibrateTokens(buffer.reduce((sum: number, msg: BufferEntry) => sum + msg.rawTokens, 0));
}

/**
 * Drop the oldest messages until the history is at most targetTokens.
 * Always keeps the newest message, which is the one being replied to.
 *
 * Trimming in one big cut (rather than a message at a time) keeps the prompt
 * prefix stable afterwards, so Ollama can keep reusing its KV cache.
 */
function trimHistory(channelId: string, targetTokens: number): void {
  const buffer = buffers.get(channelId);
  if (buffer === undefined) return;

  let raw = buffer.reduce((sum: number, msg: BufferEntry) => sum + msg.rawTokens, 0);
  let drop = 0;
  while (drop < buffer.length - 1 && calibrateTokens(raw) > targetTokens) {
    raw -= buffer[drop].rawTokens;
    drop++;
  }
  if (drop === 0) return;

  buffer.splice(0, drop);
  console.log(
    `✂️  Trimmed ${drop} messages from ${channelId} history (~${bufferTokens(buffer)} tokens kept)`
  );
}

/**
 * Run a prompt with the channel's current history. If it wouldn't fit in
 * num_ctx, trim the history by the excess (and at least to the low watermark)
 * and retry once.
 */
async function withFittedHistory<T>(
  channelId: string,
  run: (history: string) => Promise<T>
): Promise<T> {
  if (!ollamaConfig.enabled) throw new Error('Ollama is not enabled.');

  try {
    return await run(getFormattedHistory(channelId));
  } catch (error) {
    if (!(error instanceof PromptTooLongError)) throw error;

    const current = bufferTokens(buffers.get(channelId) ?? []);
    const target = Math.min(
      current - error.excessTokens,
      ollamaConfig.behavior.historyLowWatermarkTokens
    );
    console.warn(`⚠️  ${error.message} Trimming history and retrying.`);
    trimHistory(channelId, target);

    return await run(getFormattedHistory(channelId));
  }
}

/**
 * How many messages are buffered for a channel.
 */
function getBufferSize(channelId: string): number {
  return buffers.get(channelId)?.length ?? 0;
}
function isOnCooldown(channelId: string): boolean {
  if (!ollamaConfig.enabled) throw new Error('Ollama is not enabled.');

  const last = lastReplyTime.get(channelId) ?? 0;
  return (Date.now() - last) / 1000 < ollamaConfig.behavior.cooldownSeconds;
}
function setLastReplyTime(channelId: string): void {
  lastReplyTime.set(channelId, Date.now());
}

/**
 * Ask the model whether to chime in. Must run inside enqueueOllama().
 */
async function evaluateReply(channelId: string, channelName: string): Promise<boolean> {
  if (!ollamaConfig.enabled) throw new Error('Ollama is not enabled.');

  console.log(`🎲 Evaluating reply in #${channelName}...`);
  const scoring = await withFittedHistory(channelId, scoreReplyOpportunity).catch((err: unknown) => {
    console.error('❌ Scoring failed:', err instanceof Error ? err.message : String(err));
    return null;
  });
  if (scoring === null) return false;

  console.log(`📊 Score: ${scoring.score}/10 | Reply: ${scoring.shouldReply} | ${scoring.reason}`);

  if (!scoring.shouldReply) return false;
  return scoring.score >= ollamaConfig.behavior.replyScoreThreshold;
}

/**
 * Show the typing indicator while `task` runs. sendTyping() expires after 10s,
 * so it is re-sent every 8s until the task settles.
 */
async function withTyping<T>(channel: TextChannel, task: () => Promise<T>): Promise<T> {
  const pulse = (): void => {
    // Missing Send Typing permission — not fatal
    channel.sendTyping().catch(() => undefined);
  };
  pulse();
  const timer = setInterval(pulse, 8000);
  try {
    return await task();
  } finally {
    clearInterval(timer);
  }
}

export async function ollamaMessageCreateHandler(
  message: OmitPartialGroupDMChannel<Message>,
  clientUserId: string
): Promise<void> {
  if (!ollamaConfig.enabled) throw new Error('Ollama is not enabled.');

  if (!ollamaConfig.activeChatChannels.includes(message.channel.id)) return;

  const channelId = message.channel.id;
  const authorName = message.author.displayName;
  const content = message.content.trim();

  // console.log('got message: ' + channelId + ' ' + content);

  // 1. Add to in-memory rolling buffer (fast, synchronous)
  addMessage(channelId, authorName, content);

  // 2. Need a few messages of context before chiming in
  if (getBufferSize(channelId) < 3) return;

  // 3. Check per-channel cooldown / direct mention
  const direct_mention = content.includes(`<@${clientUserId}>`);
  if (!direct_mention && isOnCooldown(channelId)) return;
  setLastReplyTime(channelId);

  // 4. Random gate — skip most messages to avoid being annoying
  if (!direct_mention && Math.random() > ollamaConfig.behavior.evaluationChance) return;

  // 5. Queue the work. Only one Ollama request runs at a time (see enqueueOllama).
  //    A mention always gets a reply, however long it waits. A free-text
  //    evaluation is dropped if it can't start within a minute — by then the
  //    conversation has moved on. Scoring and generation run as one queued task
  //    so the reply isn't stuck behind other evaluations and reuses the KV cache.
  const channelName = 'name' in message.channel ? message.channel.name : channelId;
  const { channel } = message;

  let reply: string | undefined;
  try {
    reply = direct_mention
      ? // Typing shows while queued too: a reply is guaranteed.
        await withTyping(channel, async () =>
          enqueueOllama(async () => withFittedHistory(channelId, generateReply))
        )
      : await enqueueOllama(async () => {
          if (!(await evaluateReply(channelId, channelName))) return undefined;

          return await withTyping(channel, async () => withFittedHistory(channelId, generateReply));
        }, EVALUATION_MAX_QUEUE_WAIT_MS);
  } catch (error) {
    if (error instanceof OllamaQueueExpiredError) {
      console.log(`🗑️  #${channelName} evaluation: ${error.message}`);
      return;
    }
    logError(error, 'Reply generation failed:');
    return;
  }

  if (!reply) return;

  // 6. Send the message
  try {
    await message.reply(reply);
    // console.log('OLLAMA: ' + reply);

    // Add own reply to the in-memory buffer
    addMessage(channelId, ollamaConfig.botName, reply);

    console.log(`✅ Sent: "${reply}"`);
  } catch (error) {
    logError(error, 'Failed to send');
  }
}
