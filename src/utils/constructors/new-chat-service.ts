/** @format */

import { judgeLink, roastTagger } from '../../api/chat.ts';
import { llmConfig } from '../../api/config/llm-config.ts';
import { ImageCaptioner } from '../../api/image-captioner.ts';
import type { ChatDatabase } from '../../database/chat-database.ts';
import { renderEntry } from '../../modules/chat/chat-entry.ts';
import { ChatService } from '../../modules/chat/chat-service.ts';
import { readLink } from '../../modules/link-reader/link-reader.ts';
import type { ReadonlyOpenAI } from '../../types.ts';

/**
 * The chat service, when chat is enabled and has both its client and database.
 */
export function newChatService(
  database: Readonly<ChatDatabase> | undefined,
  openai: ReadonlyOpenAI | undefined
): Readonly<ChatService> | undefined {
  const { chat } = llmConfig;
  if (!chat.enabled || database === undefined || openai === undefined) return undefined;

  const { imageCaptions, behavior, linkReading, linkMemory, tagLeaderboard } = chat;
  const captioner =
    imageCaptions.enabled ?
      new ImageCaptioner(openai, database, {
        endpoint: { ...chat, model: imageCaptions.model },
        prompt: imageCaptions.prompt,
        imageDetail: imageCaptions.imageDetail
      })
    : undefined;
  console.log(
    imageCaptions.enabled ?
      `🖼️  Image captions on (model ${imageCaptions.model})`
    : '🖼️  Image captions off; set llm.chat.imageCaptions.enabled to describe images'
  );

  console.log(
    linkReading.enabled ?
      `🔗 Link reading on (${linkReading.sites.join(', ')})`
    : '🔗 Link reading off; set llm.chat.linkReading.enabled to read linked posts, videos and pages'
  );
  console.log(
    linkMemory.enabled ? '🧠 Link memory on' : (
      '🧠 Link memory off; set llm.chat.linkMemory.enabled to remember good links and bring them back'
    )
  );

  return new ChatService(database, captioner, {
    watermarks: () => ({
      highTokens: behavior.historyHighWatermarkTokens,
      lowTokens: behavior.historyLowWatermarkTokens
    }),
    linkPreviewWaitMs: behavior.linkPreviewWaitSeconds * 1000,
    captionWaitMs: imageCaptions.waitSeconds * 1000,
    maxImagesPerMessage: imageCaptions.maxPerMessage,
    linkReading:
      linkReading.enabled ?
        {
          read: async (url) =>
            readLink(url, {
              sites: linkReading.sites,
              timeoutMs: (linkReading.timeoutSeconds * 1000) / 2
            }),
          waitMs: linkReading.timeoutSeconds * 1000,
          maxLinks: linkReading.maxLinksPerMessage,
          videoPrompt: linkReading.watchVideos ? linkReading.videoPrompt.join('\n') : undefined
        }
      : undefined,
    tagLeaderboard: tagLeaderboard.enabled ? tagLeaderboard : undefined,
    roast: async (userId, channelId, history) =>
      roastTagger({ openai, userId, channelId }, history),
    linkMemory:
      linkMemory.enabled ?
        {
          ...linkMemory,
          judge: async (channelId, entry) =>
            judgeLink(
              { openai, userId: entry.author.id, channelId },
              renderEntry(entry, entry.seq),
              linkMemory.prompt.join('\n')
            )
        }
      : undefined
  });
}
