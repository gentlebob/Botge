/** @format */

import type { OmitPartialGroupDMChannel, Message } from 'discord.js';

import {
  scoreReplyOpportunity,
  generateReply,
  chatConfig,
  type ChatPrompt,
  type ChatRequestContext,
  type ScoreReplyOpportunityResult
} from '../../api/chat.ts';
import type { ChatEntry } from '../../modules/chat/chat-entry.ts';
import type { ChatService } from '../../modules/chat/chat-service.ts';
import {
  allowedReactions,
  canReact,
  customEmojiIds,
  isRateLimited,
  markReacted,
  renderEmojis,
  resolveReaction
} from '../../modules/chat/reactions.ts';
import { isRepeat, trimReply } from '../../modules/chat/repetition.ts';
import { logError } from '../../utils/public/log-error.ts';
import type { ReadonlyOpenAI } from '../../types.ts';

const RECENT_OWN_MESSAGES = 10;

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
 * Ask the model whether to chime in, and, when it won't, whether to react instead.
 */
async function evaluateReply(
  context: ChatRequestContext,
  prompt: ChatPrompt,
  channelName: string,
  allowed: readonly string[]
): Promise<ScoreReplyOpportunityResult | undefined> {
  console.log(`🎲 Evaluating reply in #${channelName}...`);
  const scoring = await scoreReplyOpportunity(context, prompt, allowed).catch((err: unknown) => {
    console.error('❌ Scoring failed:', err instanceof Error ? err.message : String(err));
    return undefined;
  });
  if (scoring === undefined) return undefined;

  console.log(`📊 Score: ${scoring.score}/10 | Reply: ${scoring.shouldReply} | ${scoring.reason}`);
  return scoring;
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
  const { activeChatChannels, behavior, botName, reactions } = chatConfig();
  if (!activeChatChannels.includes(message.channel.id)) return;

  const { channel, channelId } = message;
  const self = { id: message.client.user.id, name: botName };
  // A mention, or a reply to one of the bot's messages
  const directMention = message.mentions.has(self.id, { ignoreEveryone: true, ignoreRoles: true });

  // 1. Add to the history, once its link previews and image captions are in.
  //    That can take a few seconds, so a mention shows typing already.
  const ingest = async (): Promise<ChatEntry> => chat.ingest(message);
  const entry = await (directMention ? withTyping(channel, ingest) : ingest()).catch(
    (error: unknown) => {
      logError(error, 'Adding message to chat history failed:');
      return undefined;
    }
  );
  if (entry === undefined) return;
  if (directMention && message.guildId !== null)
    chat.tags.count(message.guildId, message.author.id);
  // A successfully read link gets a reaction, not a reply (a direct mention still replies).
  const linkPost =
    !directMention && entry.linkContents?.some((c) => c.unavailable !== true) === true;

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
  // Custom emoji name → id: names go in the scoring prompt, ids go to message.react.
  const guildEmojis =
    reactions.enabled && message.guild ?
      customEmojiIds(message.guild.id, reactions.customEmojis, [
        ...message.guild.emojis.cache.values()
      ])
    : [];
  // Decided before scoring, so a message that cannot react does not pay for reaction tokens.
  const mayReact =
    reactions.enabled
    && (directMention ?
      !entry.text.includes('?') || Math.random() < 0.2
    : canReact(channelId, Date.now(), reactions.cooldownSeconds, reactions.chance));
  if (linkPost && !mayReact) return;
  const allowed = mayReact ? allowedReactions(reactions.emojis, guildEmojis) : [];

  const prompt = (pick?: Parameters<ChatService['prompt']>[3]): ReturnType<ChatService['prompt']> =>
    chat.prompt(channelId, message.guild, self, pick);
  // The shared links that went into the reply prompt, to count as brought up once it is sent.
  let sharedIds: readonly number[] = [];
  const reply = async (): Promise<string> =>
    withTyping(channel, async () => {
      // A tag is answered as of that tag, not whatever came in after it.
      const replyPrompt = prompt((all) =>
        directMention ? all.filter(({ seq }) => seq <= entry.seq) : all
      );
      ({ sharedIds } = replyPrompt);
      const text = await generateReply(
        context,
        replyPrompt,
        directMention ? allowed : [],
        directMention
      );
      return trimReply(text, behavior.maxReplyChars ?? 1900);
    });

  let scoring: ScoreReplyOpportunityResult | undefined = undefined;
  let replyText: string | undefined;
  let emoji: string | undefined;
  try {
    if (directMention) {
      replyText = await reply();
      if (mayReact) emoji = resolveReaction(replyText, reactions.emojis, guildEmojis);
      if (emoji !== undefined) replyText = undefined;
    } else {
      // Scores on the whole history, like the reply, so both requests share a cacheable prefix.
      scoring = await evaluateReply(context, prompt(), channelName, allowed);
      if (mayReact && (linkPost || scoring?.shouldReply === true))
        emoji = resolveReaction(scoring?.react, reactions.emojis, guildEmojis);
      if (
        !linkPost
        && scoring?.shouldReply === true
        && scoring.score >= behavior.replyScoreThreshold
      )
        replyText = await reply();
    }

    // No repeats: regenerate once if too close to the bot's own recent messages, else drop it.
    const threshold = behavior.repeatThreshold;
    if (threshold !== undefined && replyText !== undefined && replyText !== '') {
      const recent = chat.recentOwnMessages(channelId, self.id, RECENT_OWN_MESSAGES);
      if (isRepeat(replyText, recent, threshold)) {
        const retry = await reply();
        replyText = isRepeat(retry, recent, threshold) ? undefined : retry;
        if (replyText === undefined) console.log(`🔁 Suppressed a repeat reply in #${channelName}`);
      }
    }
  } catch (error) {
    logError(error, 'Reply generation failed:');
    // Out of LLM quota: say so with the configured emote instead of staying silent.
    const { rateLimitEmoji } = behavior;
    if (rateLimitEmoji !== undefined && isRateLimited(error)) {
      const name = rateLimitEmoji.toLowerCase();
      const limitEmoji = message.guild?.emojis.cache.find(
        (guildEmoji) => guildEmoji.name.toLowerCase() === name
      );
      if (limitEmoji === undefined)
        console.warn(`⚠️  No :${rateLimitEmoji}: emoji to react with in #${channelName}`);
      else
        await message.react(limitEmoji.id).catch((reactError: unknown) => {
          logError(reactError, 'Failed to react');
        });
    }
    return;
  }

  if (replyText !== undefined)
    replyText = renderEmojis(replyText, [...(message.guild?.emojis.cache.values() ?? [])]);

  // 6. Not replying: react instead, when the model suggested one and the gate allows it.
  if (replyText === undefined || replyText === '') {
    if (emoji !== undefined) {
      try {
        await message.react(emoji);
        markReacted(channelId, Date.now());
        console.log(`👍 Reacted ${emoji} in #${channelName}`);
      } catch (error) {
        logError(error, 'Failed to react');
      }
    }
    return;
  }

  // 7. Send the message. The model writes names, never pings.
  try {
    const sent = await message.reply({
      content: replyText,
      allowedMentions: { parse: [], repliedUser: true }
    });
    console.log(`✅ Sent: "${replyText}"`);

    await chat.ingest(sent, false);
    chat.markMentioned(channelId, sharedIds);

    if (!directMention || message.guildId === null || !chat.tags.due(channelId)) return;
    await channel.send({
      content: await chat.tags.show(message.guildId, channelId),
      allowedMentions: { parse: [] }
    });
  } catch (error) {
    logError(error, 'Failed to send');
  }
}
