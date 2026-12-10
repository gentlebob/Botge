/** @format */

import type { OmitPartialGroupDMChannel, Message } from 'discord.js';

import {
  scoreReplyOpportunity,
  generateReply,
  enqueueOllama,
  runOllamaIfIdle,
  estimateTokensRaw,
  calibrateTokens,
  PromptTooLongError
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

// Map of channelId → array of message objects
const buffers = new Map<string, BufferEntry[]>();
const lastReplyTime = new Map<string, number>();

function formatEntry(author: string, content: string): string {
  return `${author}: ${content}`;
}

/**
 * Format chat history entries as a readable string for the prompt.
 */
function formatHistory(entries: readonly BufferEntry[]): string {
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
 * Drop the oldest entries in place until they total at most targetTokens,
 * always keeping the newest one. Returns how many were dropped.
 */
function trimEntries(entries: BufferEntry[], targetTokens: number): number {
  let raw = entries.reduce((sum: number, msg: BufferEntry) => sum + msg.rawTokens, 0);
  let drop = 0;
  while (drop < entries.length - 1 && calibrateTokens(raw) > targetTokens) {
    raw -= entries[drop].rawTokens;
    drop++;
  }
  entries.splice(0, drop);

  return drop;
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

  const drop = trimEntries(buffer, targetTokens);
  if (drop === 0) return;

  console.log(
    `✂️  Trimmed ${drop} messages from ${channelId} history (~${bufferTokens(buffer)} tokens kept)`
  );
}

/**
 * Copy of a channel's history as it is right now, for a prompt that runs later
 * but must see the conversation up to this point (e.g. the message to reply to
 * must stay the last one). It shares its prefix with the live history, so the
 * KV cache still applies.
 */
function snapshotHistory(channelId: string): BufferEntry[] {
  return [...(buffers.get(channelId) ?? [])];
}

/**
 * Run a prompt with the channel's history: the live one, or `snapshot` if
 * given. If it wouldn't fit in num_ctx, trim the history by the excess (and at
 * least to the low watermark) and retry once. The live history is always
 * trimmed too, so later prompts fit.
 */
async function withFittedHistory<T>(
  channelId: string,
  run: (history: string) => Promise<T>,
  snapshot?: BufferEntry[]
): Promise<T> {
  if (!ollamaConfig.enabled) throw new Error('Ollama is not enabled.');

  const entries = (): readonly BufferEntry[] => snapshot ?? buffers.get(channelId) ?? [];

  try {
    return await run(formatHistory(entries()));
  } catch (error) {
    if (!(error instanceof PromptTooLongError)) throw error;

    const target = Math.min(
      bufferTokens(entries()) - error.excessTokens,
      ollamaConfig.behavior.historyLowWatermarkTokens
    );
    console.warn(`⚠️  ${error.message} Trimming history and retrying.`);
    trimHistory(channelId, target);
    if (snapshot !== undefined) trimEntries(snapshot, target);

    return await run(formatHistory(entries()));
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
 * Ask the model whether to chime in. Must run inside the Ollama queue.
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

  // 5. Run the work. Only one Ollama request runs at a time (see enqueueOllama).
  //    A mention is queued and always gets a reply, however long it waits. A
  //    free-text evaluation only runs if Ollama is idle, otherwise it's skipped:
  //    it's optional, and by the time a queue drained the conversation would
  //    have moved on. Scoring and generation run as one task so nothing gets in
  //    between them and the reply reuses the KV cache.
  const channelName = 'name' in message.channel ? message.channel.name : channelId;
  const { channel } = message;

  // A mention is answered with the history as of the mention, so the tagged
  // message stays the last one even if more arrive while it waits in the queue.
  const mentionHistory = direct_mention ? snapshotHistory(channelId) : undefined;

  let reply: string | undefined;
  try {
    reply = direct_mention
      ? // Typing shows while queued too: a reply is guaranteed.
        await withTyping(channel, async () =>
          enqueueOllama(async () => withFittedHistory(channelId, generateReply, mentionHistory))
        )
      : await runOllamaIfIdle(async () => {
          if (!(await evaluateReply(channelId, channelName))) return undefined;

          return await withTyping(channel, async () => withFittedHistory(channelId, generateReply));
        });
  } catch (error) {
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
