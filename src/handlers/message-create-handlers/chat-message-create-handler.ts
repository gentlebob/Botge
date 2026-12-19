/** @format */

import type { OmitPartialGroupDMChannel, Message } from 'discord.js';

import {
  scoreReplyOpportunity,
  generateReply,
  chatConfig,
  type ChatPrompt,
  type ChatRequestContext
} from '../../api/chat.ts';
import type { ChatService } from '../../modules/chat/chat-service.ts';
import { logError } from '../../utils/public/log-error.ts';
import type { ReadonlyOpenAI } from '../../types.ts';

type TextChannel = OmitPartialGroupDMChannel<Message>['channel'];

// Messages of context needed before chiming in.
const MIN_HISTORY_SIZE = 3;

const lastReplyTime = new Map<string, number>();

function isOnCooldown(channelId: string): boolean {
  const last = lastReplyTime.get(channelId) ?? 0;
  return (Date.now() - last) / 1000 < chatConfig().behavior.cooldownSeconds;
}
function setLastReplyTime(channelId: string): void {
  lastReplyTime.set(channelId, Date.now());
}

/**
 * Ask the model whether to chime in.
 */
async function evaluateReply(
  context: ChatRequestContext,
  prompt: ChatPrompt,
  channelName: string
): Promise<boolean> {
  console.log(`🎲 Evaluating reply in #${channelName}...`);
  const scoring = await scoreReplyOpportunity(context, prompt).catch((err: unknown) => {
    console.error('❌ Scoring failed:', err instanceof Error ? err.message : String(err));
    return null;
  });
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
  chat: Readonly<ChatService>,
  openai: ReadonlyOpenAI
): Promise<void> {
  const { activeChatChannels, behavior, botName } = chatConfig();
  if (!activeChatChannels.includes(message.channel.id)) return;

  const { channel, channelId } = message;
  const self = { id: message.client.user.id, name: botName };
  // A mention, or a reply to one of the bot's messages
  const directMention = message.mentions.has(self.id, { ignoreEveryone: true, ignoreRoles: true });

  // 1. Add to the history, once its link previews and image captions are in.
  //    That can take a few seconds, so a mention shows typing already.
  const ingest = async (): Promise<unknown> => chat.ingest(message);
  try {
    await (directMention ? withTyping(channel, ingest) : ingest());
  } catch (error) {
    logError(error, 'Adding message to chat history failed:');
    return;
  }

  // 2. Need a few messages of context before chiming in
  if (chat.historySize(channelId) < MIN_HISTORY_SIZE) return;

  // 3. Check per-channel cooldown / direct mention
  if (!directMention && isOnCooldown(channelId)) return;
  setLastReplyTime(channelId);

  // 4. Random gate — skip most messages to avoid being annoying
  if (!directMention && Math.random() > behavior.evaluationChance) return;

  // 5. A mention always gets a reply; anything else is scored first. The
  //    history is read when each request starts, so it includes messages
  //    that came in meanwhile.
  const channelName = 'name' in channel ? channel.name : channelId;
  const context: ChatRequestContext = { openai, userId: message.author.id, channelId };
  const prompt = (): ReturnType<ChatService['prompt']> =>
    chat.prompt(channelId, message.guild, self);
  // The shared links that went into the reply prompt, to count as brought up once it is sent.
  let sharedIds: readonly number[] = [];
  const reply = async (): Promise<string> =>
    withTyping(channel, async () => {
      const replyPrompt = prompt();
      ({ sharedIds } = replyPrompt);
      return generateReply(context, replyPrompt);
    });

  let replyText: string | undefined;
  try {
    replyText =
      directMention ? await reply()
      : (await evaluateReply(context, prompt(), channelName)) ? await reply()
      : undefined;
  } catch (error) {
    logError(error, 'Reply generation failed:');
    return;
  }

  if (replyText === undefined || replyText === '') return;

  // 6. Send the message. The model writes names, never pings.
  try {
    const sent = await message.reply({
      content: replyText,
      allowedMentions: { parse: [], repliedUser: true }
    });
    console.log(`✅ Sent: "${replyText}"`);

    await chat.ingest(sent, false);
    chat.markMentioned(channelId, sharedIds);
  } catch (error) {
    logError(error, 'Failed to send');
  }
}
