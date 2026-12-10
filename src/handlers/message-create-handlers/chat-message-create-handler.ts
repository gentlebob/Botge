/** @format */

import type { OmitPartialGroupDMChannel, Message } from 'discord.js';

import {
  scoreReplyOpportunity,
  generateReply,
  estimateTokensRaw,
  calibrateTokens,
  chatConfig,
  type ChatRequestContext
} from '../../api/chat.ts';
import { logError } from '../../utils/public/log-error.ts';
import type { ReadonlyOpenAI } from '../../types.ts';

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
 * prefix stable afterwards, so the provider can keep reusing its prompt cache.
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
 * Add a message to a channel's buffer.
 *
 * The buffer only grows until it passes the high watermark, then is cut down to
 * the low watermark in one go. Between cuts the prompt prefix stays identical,
 * so the provider's prompt cache covers everything but the newly appended messages.
 */
function addMessage(channelId: string, authorName: string, content: string): void {
  const buffer = buffers.get(channelId) ?? [];

  buffer.push({
    author: authorName,
    content,
    timestamp: new Date().toISOString(),
    rawTokens: estimateTokensRaw(formatEntry(authorName, content))
  });
  buffers.set(channelId, buffer);

  const { historyHighWatermarkTokens, historyLowWatermarkTokens } = chatConfig().behavior;
  if (bufferTokens(buffer) > historyHighWatermarkTokens)
    trimHistory(channelId, historyLowWatermarkTokens);
}

/**
 * How many messages are buffered for a channel.
 */
function getBufferSize(channelId: string): number {
  return buffers.get(channelId)?.length ?? 0;
}
function isOnCooldown(channelId: string): boolean {
  const last = lastReplyTime.get(channelId) ?? 0;
  return (Date.now() - last) / 1000 < chatConfig().behavior.cooldownSeconds;
}
function setLastReplyTime(channelId: string): void {
  lastReplyTime.set(channelId, Date.now());
}

function getHistory(channelId: string): string {
  return formatHistory(buffers.get(channelId) ?? []);
}

/**
 * Ask the model whether to chime in.
 */
async function evaluateReply(context: ChatRequestContext, channelName: string): Promise<boolean> {
  console.log(`🎲 Evaluating reply in #${channelName}...`);
  const scoring = await scoreReplyOpportunity(context, getHistory(context.channelId)).catch(
    (err: unknown) => {
      console.error('❌ Scoring failed:', err instanceof Error ? err.message : String(err));
      return null;
    }
  );
  if (scoring === null) return false;

  console.log(`📊 Score: ${scoring.score}/10 | Reply: ${scoring.shouldReply} | ${scoring.reason}`);

  if (!scoring.shouldReply) return false;
  return scoring.score >= chatConfig().behavior.replyScoreThreshold;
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

export async function chatMessageCreateHandler(
  message: OmitPartialGroupDMChannel<Message>,
  clientUserId: string,
  openai: ReadonlyOpenAI
): Promise<void> {
  const { activeChatChannels, behavior, botName } = chatConfig();
  if (!activeChatChannels.includes(message.channel.id)) return;

  const channelId = message.channel.id;
  const authorName = message.author.displayName;
  const content = message.content.trim();

  // 1. Add to in-memory rolling buffer (fast, synchronous)
  addMessage(channelId, authorName, content);

  // 2. Need a few messages of context before chiming in
  if (getBufferSize(channelId) < 3) return;

  // 3. Check per-channel cooldown / direct mention
  const directMention = content.includes(`<@${clientUserId}>`);
  if (!directMention && isOnCooldown(channelId)) return;
  setLastReplyTime(channelId);

  // 4. Random gate — skip most messages to avoid being annoying
  if (!directMention && Math.random() > behavior.evaluationChance) return;

  // 5. A mention always gets a reply; anything else is scored first. The
  //    history is read when each request starts, so a mention is answered
  //    with the tagged message as the last one.
  const channelName = 'name' in message.channel ? message.channel.name : channelId;
  const { channel } = message;
  const context: ChatRequestContext = { openai, userId: message.author.id, channelId };

  let reply: string | undefined;
  try {
    reply =
      directMention ?
        await withTyping(channel, async () => generateReply(context, getHistory(channelId)))
      : (await evaluateReply(context, channelName)) ?
        await withTyping(channel, async () => generateReply(context, getHistory(channelId)))
      : undefined;
  } catch (error) {
    logError(error, 'Reply generation failed:');
    return;
  }

  if (reply === undefined || reply === '') return;

  // 6. Send the message
  try {
    await message.reply(reply);

    // Add own reply to the in-memory buffer
    addMessage(channelId, botName, reply);

    console.log(`✅ Sent: "${reply}"`);
  } catch (error) {
    logError(error, 'Failed to send');
  }
}
