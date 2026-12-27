/** @format */

import { existsSync, readFileSync } from 'node:fs';

import { weightedPicker } from '../../utils/public/weighted-picker.ts';
import type {
  Feature,
  LlmConfig,
  LlmCommandConfig,
  LlmEndpointConfig,
  LlmExplainConfig,
  LlmChatConfig,
  LlmChatConfigJson,
  LlmChatLinkMemorySettings,
  LlmChatLinkReadingSettings,
  LlmChatReactionsSettings,
  LlmChatTagLeaderboardSettings
} from '../../types.ts';

const DEFAULT_ENDPOINT_CONFIG: LlmEndpointConfig = {
  apiKeyEnv: 'OPENAI_API_KEY',
  baseUrl: 'https://opencode.ai/inference/go/openai/v1',
  model: 'grok-4.7',
  options: { max_output_tokens: 400 },
  headers: { 'User-Agent': 'botge/1.0' },
  sessionHeader: 'x-opencode-session',
  sendSafetyIdentifier: false
};

const DEFAULT_COMMAND_CONFIG: LlmCommandConfig = {
  ...DEFAULT_ENDPOINT_CONFIG,
  emojis: [],
  emojiInstruction: 'You use {emojis} frequently at the end of your sentences.',
  instructions: 'Be concise.',
  imageDetail: 'auto'
};

const DEFAULT_EXPLAIN_CONFIG: LlmExplainConfig = {
  ...DEFAULT_COMMAND_CONFIG,
  prompt: 'Explain {content}',
  imageDetail: 'low'
};

// Chat answers are short, but reasoning models also spend output tokens on thinking.
const DEFAULT_CHAT_ENDPOINT_CONFIG: LlmEndpointConfig = {
  ...DEFAULT_ENDPOINT_CONFIG,
  options: { max_output_tokens: 1024, temperature: 0.85, top_p: 0.9 }
};

const DEFAULT_LINK_PREVIEW_WAIT_SECONDS = 3;

const DEFAULT_IMAGE_CAPTIONS = {
  imageDetail: 'low',
  prompt: [
    'Describe this image for a group chat member who cannot see it, in one or two sentences.',
    'Transcribe any visible text exactly. If it is a known meme format, name it.',
    'Answer with the description only.'
  ],
  waitSeconds: 15,
  maxPerMessage: 4
} as const;

const DEFAULT_LINK_READING: LlmChatLinkReadingSettings = {
  sites: ['x', 'youtube', 'reddit', 'instagram', 'web'],
  timeoutSeconds: 6,
  maxLinksPerMessage: 3,
  watchVideos: true,
  videoPrompt: [
    'This image is a contact sheet of one video, read left to right, top to bottom.',
    'Describe the video itself in one or two plain sentences, for a chat member who cannot watch it: what happens, and any on-screen text exactly.',
    'Never mention frames, grids, panels or numbering, and use no lists.'
  ]
};

const DEFAULT_LINK_MEMORY: LlmChatLinkMemorySettings = {
  saveThreshold: 7,
  judgeCooldownSeconds: 30,
  pauseAfterMentions: 5,
  pauseForMessages: 5,
  prompt: [
    'Rate how worth remembering the link is for later talk on the same topic.',
    'Score low (1-3) for spam, low-effort, NSFW or hostile content that would kill the vibe, and high for informative or interesting posts, and for genuinely funny or meme-worthy ones, that the group would want back.'
  ]
};

const DEFAULT_REACTIONS: LlmChatReactionsSettings = {
  emojis: ['👀', '😂'],
  customEmojis: [],
  cooldownSeconds: 120,
  chance: 0.5,
  prompt: [
    "Prefer the :custom: emoji over the standard ones, and pick the one that fits how the last message and the group's reaction to it feel."
  ]
};

type BotgeConfigJson = {
  readonly llm?: {
    readonly fallbacks?: LlmConfig['fallbacks'];
    readonly chatgpt?: Partial<LlmCommandConfig>;
    readonly explain?: Partial<LlmExplainConfig>;
    readonly chat?: LlmChatConfigJson;
  };
};

// Missing fields fall back to the defaults; options and headers are merged so
// setting one option keeps the other defaults.
function mergeEndpointConfig<T extends LlmEndpointConfig>(defaults: T, config: Partial<T> = {}): T {
  return {
    ...defaults,
    ...config,
    options: { ...defaults.options, ...config.options },
    headers: { ...defaults.headers, ...config.headers }
  };
}

// Off unless configured: each of these costs outbound or model requests.
function feature<T extends object>(
  defaults: T,
  json: (Partial<T> & { readonly enabled: boolean }) | undefined
): Feature<T> {
  return json?.enabled === true ? { ...defaults, ...json, enabled: true } : { enabled: false };
}

function loadChatConfig(chat: LlmChatConfigJson | undefined): LlmChatConfig {
  if (chat?.enabled !== true) return { enabled: false };

  const prompt = (lines: readonly string[]): string =>
    lines.join('\n').replaceAll('{name}', () => chat.botName);

  const endpoint = mergeEndpointConfig(DEFAULT_CHAT_ENDPOINT_CONFIG, chat);
  const captions = chat.imageCaptions;

  return {
    ...endpoint,
    enabled: true,
    botName: chat.botName,
    behavior: { linkPreviewWaitSeconds: DEFAULT_LINK_PREVIEW_WAIT_SECONDS, ...chat.behavior },
    // Off unless configured: the model has to accept images, and each new image costs a request.
    imageCaptions: {
      enabled: captions?.enabled ?? false,
      model: captions?.model ?? endpoint.model,
      imageDetail: captions?.imageDetail ?? DEFAULT_IMAGE_CAPTIONS.imageDetail,
      prompt: (captions?.prompt ?? DEFAULT_IMAGE_CAPTIONS.prompt).join('\n'),
      waitSeconds: captions?.waitSeconds ?? DEFAULT_IMAGE_CAPTIONS.waitSeconds,
      maxPerMessage: captions?.maxPerMessage ?? DEFAULT_IMAGE_CAPTIONS.maxPerMessage
    },
    linkReading: feature(DEFAULT_LINK_READING, chat.linkReading),
    linkMemory: feature(DEFAULT_LINK_MEMORY, chat.linkMemory),
    reactions: feature(DEFAULT_REACTIONS, chat.reactions),
    tagLeaderboard: feature<LlmChatTagLeaderboardSettings>(
      { chance: 0.2, cooldownMessages: 50 },
      chat.tagLeaderboard
    ),
    replyOptions: chat.replyOptions ?? {},
    activeChatChannels: chat.activeChatChannels,
    systemPrompts: {
      scoreReplyOpportunity: prompt(chat.systemPrompts.scoreReplyOpportunity),
      generateReply: weightedPicker(
        chat.systemPrompts.generateReply.map(({ weight, prompt: lines }) => ({
          value: prompt(lines),
          weight
        }))
      )
    }
  };
}

function loadLlmConfig(): LlmConfig {
  const BOTGE_CONFIG_PATH = 'botge.config.json' as const;
  if (!existsSync(BOTGE_CONFIG_PATH)) throw new Error(`No ${BOTGE_CONFIG_PATH} found.`);

  const { llm } = JSON.parse(readFileSync(BOTGE_CONFIG_PATH, 'utf8')) as BotgeConfigJson;

  return {
    fallbacks: llm?.fallbacks ?? [],
    chatgpt: mergeEndpointConfig(DEFAULT_COMMAND_CONFIG, llm?.chatgpt),
    explain: mergeEndpointConfig(DEFAULT_EXPLAIN_CONFIG, llm?.explain),
    chat: loadChatConfig(llm?.chat)
  };
}

export const llmConfig: LlmConfig = loadLlmConfig();

/**
 * Appends the command's emoji instruction (when it has emojis) to the given instructions.
 */
export function withEmojiInstruction(
  config: Pick<LlmCommandConfig, 'emojis' | 'emojiInstruction'>,
  instructions: string
): string {
  const { emojis, emojiInstruction } = config;
  const emojiPart =
    emojis.length > 0 ? emojiInstruction.replaceAll('{emojis}', () => emojis.join(' or ')) : '';

  return `${instructions} ${emojiPart}`.trim();
}
