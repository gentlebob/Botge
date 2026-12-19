/** @format */

import type { ChatDatabase } from '../database/chat-database.ts';
import { clip } from '../modules/chat/chat-entry.ts';
import type { LlmEndpointConfig, LlmImageDetail, ReadonlyOpenAI } from '../types.ts';
import { requestLlm } from './llm.ts';

const MAX_CAPTION_LENGTH = 500;
// Caption requests share no context, so they all go in one provider session.
const CAPTION_SESSION = 'images' as const;

export type ImageToCaption = {
  readonly key: string;
  readonly url: string;
  // Replaces the configured prompt.
  readonly prompt?: string;
};

export type ImageCaptionerConfig = {
  readonly endpoint: LlmEndpointConfig;
  readonly prompt: string;
  readonly imageDetail: LlmImageDetail;
};

/**
 * Describes images with a vision model, once per image: captions are cached
 * on disk by the image's cache key, and concurrent requests for the same
 * image share one call.
 */
export class ImageCaptioner {
  readonly #openai: ReadonlyOpenAI;
  readonly #database: Readonly<ChatDatabase>;
  readonly #config: ImageCaptionerConfig;
  readonly #pending = new Map<string, Promise<string | null>>();

  public constructor(
    openai: ReadonlyOpenAI,
    database: Readonly<ChatDatabase>,
    config: ImageCaptionerConfig
  ) {
    this.#openai = openai;
    this.#database = database;
    this.#config = config;
  }

  /** The cached caption, without requesting one. */
  public cached(key: string): string | undefined {
    return this.#database.getCaption(key);
  }

  /**
   * The image's caption, from the cache or the model. Never rejects: resolves
   * to null when captioning fails (the failure isn't cached, so it's retried
   * next time the image comes up).
   *
   * @param userId - The Discord user who posted the image, for safety_identifier.
   */
  public async caption(image: ImageToCaption, userId: string): Promise<string | null> {
    const cached = this.cached(image.key);
    if (cached !== undefined) return cached;

    const pending = this.#pending.get(image.key);
    if (pending !== undefined) return pending;

    const request = this.#request(image, userId).finally(() => {
      this.#pending.delete(image.key);
    });
    this.#pending.set(image.key, request);
    return request;
  }

  async #request(image: ImageToCaption, userId: string): Promise<string | null> {
    const { endpoint, prompt, imageDetail } = this.#config;

    try {
      const { text } = await requestLlm(
        this.#openai,
        endpoint,
        [
          {
            role: 'user',
            content: [
              { type: 'input_text', text: image.prompt ?? prompt },
              { type: 'input_image', image_url: image.url, detail: imageDetail }
            ]
          }
        ],
        '',
        userId,
        'caption',
        CAPTION_SESSION
      );

      const caption = clip(text, MAX_CAPTION_LENGTH);
      if (caption === '') return null;

      this.#database.setCaption(image.key, caption);
      console.log(`🖼️  Captioned ${image.key}: ${caption}`);
      return caption;
    } catch (error) {
      console.warn(
        `⚠️  Captioning ${image.key} failed:`,
        error instanceof Error ? error.message : String(error)
      );
      return null;
    }
  }
}
