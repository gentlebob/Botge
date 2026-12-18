/** @format */

import { llmConfig } from '../../api/config/llm-config.ts';
import { ImageCaptioner } from '../../api/image-captioner.ts';
import type { ChatDatabase } from '../../database/chat-database.ts';
import { ChatService } from '../../modules/chat/chat-service.ts';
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

  const { imageCaptions, behavior } = chat;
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

  return new ChatService(database, captioner, {
    watermarks: () => ({
      highTokens: behavior.historyHighWatermarkTokens,
      lowTokens: behavior.historyLowWatermarkTokens
    }),
    linkPreviewWaitMs: behavior.linkPreviewWaitSeconds * 1000,
    captionWaitMs: imageCaptions.waitSeconds * 1000,
    maxImagesPerMessage: imageCaptions.maxPerMessage
  });
}
