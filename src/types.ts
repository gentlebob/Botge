/** @format */

import type { DeepReadonly } from 'ts-essentials';
import type OpenAI from 'openai';
import type { Hit, RecordAny } from 'meilisearch';
import type { DeepLClient } from 'deepl-node';

import type { LinkSite } from './modules/link-reader/link-reader.ts';

import type {
  SlashCommandOptionsOnlyBuilder,
  SlashCommandStringOption,
  SlashCommandBooleanOption,
  SlashCommandAttachmentOption,
  SlashCommandIntegerOption,
  EmbedBuilder,
  ActionRowBuilder,
  MessageActionRowComponentBuilder,
  ModalBuilder,
  ApplicationCommandOptionChoiceData,
  ContextMenuCommandBuilder
} from 'discord.js';

export type ReadonlyOpenAI = DeepReadonly<OpenAI>;
export type ReadonlyDeepLClient = DeepReadonly<DeepLClient>;
export type ReadonlyHit = DeepReadonly<Hit>;
export type ReadonlyRecordAny = DeepReadonly<RecordAny>;
export type ReadonlyRegExpExecArray = DeepReadonly<RegExpExecArray>;
export type ReadonlySlashCommandStringOption = DeepReadonly<SlashCommandStringOption>;
export type ReadonlySlashCommandBooleanOption = DeepReadonly<SlashCommandBooleanOption>;
export type ReadonlySlashCommandAttachmentOption = DeepReadonly<SlashCommandAttachmentOption>;
export type ReadonlySlashCommandIntegerOption = DeepReadonly<SlashCommandIntegerOption>;
export type ReadonlySlashCommandOptionsOnlyBuilder = DeepReadonly<SlashCommandOptionsOnlyBuilder>;
export type ReadonlyContextMenuCommandBuilder = DeepReadonly<ContextMenuCommandBuilder>;
export type ReadonlyEmbedBuilder = DeepReadonly<EmbedBuilder>;
export type ReadonlyActionRowBuilderMessageActionRowComponentBuilder = DeepReadonly<
  ActionRowBuilder<MessageActionRowComponentBuilder>
>;
export type ReadonlyModalBuilder = DeepReadonly<ModalBuilder>;
export type ReadonlyApplicationCommandOptionChoiceDataString = DeepReadonly<
  ApplicationCommandOptionChoiceData<string>
>;

export type BotgeConfig = {
  readonly general: {
    readonly updateClipsOnStartup: boolean;
    readonly joinVoiceChannels: boolean;
    readonly autoCompleteOnly7TVPersonal: boolean;
    readonly load7TVGlobalEmotes: boolean;
    readonly loadBTTVEmotes: boolean;
    readonly loadFFZEmotes: boolean;
    readonly loadTwitchEmotes: boolean;
    readonly activeSlashCommands: readonly string[];
    readonly activeContextMenuCommands: readonly string[];
  };
  readonly repostDetection?: RepostDetectionConfig;
  readonly llm?: {
    readonly webSearch?: FeatureJson<LlmWebSearchSettings>;
    readonly chatgpt?: Partial<LlmCommandConfig>;
    readonly explain?: Partial<LlmExplainConfig>;
    readonly chat?: LlmChatConfigJson;
  };
};

// Extra Responses API parameters (max_output_tokens, temperature, reasoning, ...)
// sent with every request. The bot itself sets model, input and instructions.
export type LlmRequestOptions = Readonly<
  Omit<
    OpenAI.Responses.ResponseCreateParamsNonStreaming,
    'model' | 'input' | 'instructions' | 'stream'
  >
>;

export type LlmImageDetail = 'auto' | 'low' | 'high';

// Endpoint and request settings shared by every LLM-backed feature.
export type LlmEndpointConfig = {
  readonly apiKeyEnv: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly options: LlmRequestOptions;
  readonly headers: Readonly<Record<string, string>>;
  readonly sessionHeader: string | null;
  readonly sendSafetyIdentifier: boolean;
};

export type LlmFallbackConfig = Pick<LlmEndpointConfig, 'apiKeyEnv' | 'baseUrl' | 'model'>;

// Web search by the Claude in fallbacks, for /answer and messages that address the bot.
export type LlmWebSearchSettings = {
  // Searches per UTC day; past it the model answers without searching.
  readonly maxPerDay: number;
};

// Endpoint, request and prompt settings of one LLM-backed command.
export type LlmCommandConfig = LlmEndpointConfig & {
  readonly emojis: readonly string[];
  readonly emojiInstruction: string;
  readonly instructions: string;
  readonly imageDetail: LlmImageDetail;
};

export type LlmExplainConfig = LlmCommandConfig & { readonly prompt: string };

type LlmChatBehavior = {
  readonly replyScoreThreshold: number;
  readonly historyHighWatermarkTokens: number;
  readonly historyLowWatermarkTokens: number;
  readonly evaluationChance: number;
  readonly cooldownSeconds: number;
  readonly linkPreviewWaitSeconds: number;
  // Similarity to the bot's own recent messages at or above which a reply is a repeat; unset = no check.
  readonly repeatThreshold?: number;
  // Replies are cut to this many characters; unset = sent as generated.
  readonly maxReplyChars?: number;
  // Guild emoji name (case-insensitive) to react with when reply generation hits a 429; unset = no reaction.
  readonly rateLimitEmoji?: string;
};

// Describing the images posted in chat, so the chat model can follow them.
export type LlmChatImageCaptions = {
  readonly enabled: boolean;
  // Must accept image input. Defaults to the chat model.
  readonly model: string;
  readonly imageDetail: LlmImageDetail;
  readonly prompt: string;
  readonly waitSeconds: number;
  readonly maxPerMessage: number;
};

// An opt-in feature: its settings exist only when it is enabled.
export type Feature<T> = { readonly enabled: false } | (T & { readonly enabled: true });
export type FeatureJson<T> = Partial<T> & { readonly enabled: boolean };

export type LlmChatLinkReadingSettings = {
  readonly sites: readonly LinkSite[];
  // How long a message waits for its links; each request gets half, so a slow source falls back.
  readonly timeoutSeconds: number;
  readonly maxLinksPerMessage: number;
  // Turn one video per message into a frame grid for the captioner (needs ffmpeg); else only its poster is captioned.
  readonly watchVideos: boolean;
  // Caption prompt for a video's frame grid, as lines.
  readonly videoPrompt: readonly string[];
};

export type LlmChatLinkMemorySettings = {
  // Importance (1-10) plus the poster's bonus must reach this to save a link.
  readonly saveThreshold: number;
  // Least time between two judge calls in a channel.
  readonly judgeCooldownSeconds: number;
  // A memory brought up this often in a channel is paused until this many messages came in.
  readonly pauseAfterMentions: number;
  readonly pauseForMessages: number;
  // How the judge rates a link, as lines; fills {criteria} in systemPrompts.judgeLink.
  readonly prompt: readonly string[];
};

export type LlmChatTagLeaderboardSettings = {
  // Chance the board follows a reply to a mention.
  readonly chance: number;
  readonly cooldownMessages: number;
};

export type LlmChatReactionsSettings = {
  // Standard (unicode) emoji offered to the model.
  readonly emojis: readonly string[];
  // Names of the guild's custom emoji offered too; names the guild lacks are skipped.
  readonly customEmojis: readonly string[];
  readonly cooldownSeconds: number;
  // Chance a valid suggestion is acted on.
  readonly chance: number;
  // How to pick a reaction, as lines; sent after systemPrompts.scoreReaction or replyReaction.
  readonly prompt: readonly string[];
};

export type Weighted<T> = { readonly value: T; readonly weight: number };

// The chat prompts that have a default; botge.config.schema.json says what each one is for.
export type LlmChatTaskPrompt =
  | 'format'
  | 'sharedLinks'
  | 'scoreTask'
  | 'scoreReaction'
  | 'replyTask'
  | 'replyReaction'
  | 'replyOutput'
  | 'judgeLink'
  | 'roastTagger';

type LlmChatSettings = {
  readonly enabled: true;
  readonly botName: string;
  readonly activeChatChannels: readonly string[];
};

// Chat replies in active channels, with the prompts ready to send.
export type LlmChatEnabledConfig = LlmEndpointConfig
  & LlmChatSettings & {
    readonly behavior: LlmChatBehavior;
    readonly imageCaptions: LlmChatImageCaptions;
    readonly linkReading: Feature<LlmChatLinkReadingSettings>;
    readonly linkMemory: Feature<LlmChatLinkMemorySettings>;
    readonly reactions: Feature<LlmChatReactionsSettings>;
    readonly tagLeaderboard: Feature<LlmChatTagLeaderboardSettings>;
    // Merged over options when generating the reply (not when scoring).
    readonly replyOptions: LlmRequestOptions;
    readonly systemPrompts: Readonly<Record<LlmChatTaskPrompt, string>> & {
      readonly scoreReplyOpportunity: string;
      // Picks one of the configured prompts at random, by weight.
      readonly generateReply: () => string;
    };
  };

// llm.chat as written in botge.config.json: endpoint fields are optional
// (defaults apply) and prompts are arrays of lines where "{name}" is replaced
// by botName.
export type LlmChatConfigJson =
  | { readonly enabled: false }
  | (Partial<LlmEndpointConfig>
      & LlmChatSettings & {
        readonly behavior: Omit<LlmChatBehavior, 'linkPreviewWaitSeconds'>
          & Partial<Pick<LlmChatBehavior, 'linkPreviewWaitSeconds'>>;
        readonly imageCaptions?: Partial<Omit<LlmChatImageCaptions, 'prompt'>> & {
          readonly prompt?: readonly string[];
        };
        readonly linkReading?: FeatureJson<LlmChatLinkReadingSettings>;
        readonly linkMemory?: FeatureJson<LlmChatLinkMemorySettings>;
        readonly reactions?: FeatureJson<LlmChatReactionsSettings>;
        readonly tagLeaderboard?: FeatureJson<LlmChatTagLeaderboardSettings>;
        readonly replyOptions?: LlmRequestOptions;
        readonly systemPrompts: Readonly<Partial<Record<LlmChatTaskPrompt, readonly string[]>>> & {
          readonly scoreReplyOpportunity: readonly string[];
          readonly generateReply: readonly {
            readonly weight: number;
            readonly prompt: readonly string[];
          }[];
        };
      });

export type LlmChatConfig = { readonly enabled: false } | LlmChatEnabledConfig;

export type LlmConfig = {
  readonly fallbacks: readonly LlmFallbackConfig[];
  readonly webSearch: Feature<LlmWebSearchSettings>;
  readonly chatgpt: LlmCommandConfig;
  readonly explain: LlmExplainConfig;
  readonly chat: LlmChatConfig;
};

// One client per feature; undefined when its API key is not set.
export type LlmClients = {
  readonly chatgpt: ReadonlyOpenAI | undefined;
  readonly explain: ReadonlyOpenAI | undefined;
  readonly chat: ReadonlyOpenAI | undefined;
};

export type RepostDetectionConfig = { readonly enabled: false } | RepostDetectionEnabledConfig;

export type RepostDetectionEnabledConfig = {
  readonly enabled: true;
  readonly windowHours: number;
  readonly sites: readonly { readonly name: string; readonly patterns: readonly string[] }[];
  readonly replies: readonly string[];
  readonly activeChatChannels: readonly string[];
};

export type OpenAIResponseInput = OpenAI.Responses.ResponseInput;

export type Platform = 'sevenInSet' | 'sevenNotInSet' | 'bttv' | 'ffz' | 'twitch';

export type SevenTVEmoteFile = {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly frame_count: number;
  readonly format: string;
};
export type SevenTVEmoteInSet = {
  readonly id: string;
  readonly name: string;
  readonly flags: number;
  readonly timestamp: number;
  readonly data: {
    readonly animated: boolean;
    readonly flags: number;
    readonly host: { readonly url: string; readonly files: readonly SevenTVEmoteFile[] };
  };
};
export type SevenTVEmoteNotInSet = {
  readonly id: string;
  readonly name: string;
  readonly flags: number;
  readonly animated: boolean;
  readonly host: { readonly url: string; readonly files: readonly SevenTVEmoteFile[] };
  readonly error?: string;
};

export type BTTVEmote = { readonly id: string; readonly code: string; readonly animated: boolean };
export type FFZEmote = {
  readonly id: string;
  readonly name: string;
  readonly urls: Readonly<Record<string, string>>;
};
export type TwitchEmote = {
  readonly id: string;
  readonly name: string;
  readonly format: readonly string[];
  readonly theme_mode: readonly string[];
};

export type SevenTVEmotes = {
  readonly error?: string;
  readonly emotes: readonly SevenTVEmoteInSet[];
  readonly owner: { readonly username: string };
};
// A set as it is saved on disk.
export type SevenTVEmoteSet = Omit<SevenTVEmotes, 'owner'>;
export type BTTVPersonalEmotes = {
  readonly message?: string;
  readonly channelEmotes: readonly BTTVEmote[];
  readonly sharedEmotes: readonly BTTVEmote[];
};
export type FFZPersonalEmotes = {
  readonly error?: string;
  readonly room: { readonly set: number };
  readonly sets: Readonly<Record<string, { readonly emoticons: readonly FFZEmote[] }>>;
};
export type FFZGlobalEmotes = {
  readonly sets: Readonly<Record<string, { readonly emoticons: readonly FFZEmote[] }>>;
};
export type TwitchGlobalEmotes = { readonly data: readonly TwitchEmote[] };

export type AddedEmote = { readonly url: string; readonly alias: string | null };

export type AssetInfo = {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly zeroWidth: boolean;
  readonly animated: boolean;
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly frameCount: number | undefined;
  readonly platform: Platform;
  readonly timestamp: number | undefined;
  readonly isSevenTVPersonal: boolean;
  readonly resize?: (size: number) => AssetInfo;
};
export type DownloadedAsset = {
  readonly filename: string;
  readonly width: number;
  readonly height: number;
  // readonly duration: number;
  readonly frameCount: number;
  readonly animated: boolean;
};

export type TwitchClip = {
  readonly id: string;
  readonly url: string;
  readonly creator_name: string;
  readonly game_id: string;
  readonly title: string;
  readonly view_count: number;
  readonly created_at: string;
  readonly thumbnail_url: string;
};

export type TwitchClips = {
  readonly data: readonly TwitchClip[];
  readonly pagination: { readonly cursor?: string };
};

export type Ping = {
  readonly time: number;
  readonly days: number | null;
  readonly hours: number | null;
  readonly minutes: number | null;
  readonly userId: string;
  readonly channelId: string;
  readonly message: string | null;
  readonly userIds: readonly string[] | null;
  readonly userIdRemoved: boolean | null;
};

export type RepostEntry = {
  readonly messageId: string;
  readonly url: string;
  readonly authorName: string;
  readonly postedAt: number;
};

export type ReposterCount = { readonly userId: string; readonly count: number };

export type EmoteMessageBuilderTransformFunctionReturnType = {
  readonly embeds: readonly ReadonlyEmbedBuilder[];
  readonly components: readonly ReadonlyActionRowBuilderMessageActionRowComponentBuilder[];
};

export type TwitchClipMessageBuilderTransformFunctionReturnType = {
  readonly content: string;
  readonly components?: readonly ReadonlyActionRowBuilderMessageActionRowComponentBuilder[];
};

export type PingForPingMeMessageBuilderTransformFunctionReturnType = {
  readonly content: string;
  readonly components: readonly ReadonlyActionRowBuilderMessageActionRowComponentBuilder[];
};

export type PingForPingListMessageBuilderTransformFunctionReturnType = {
  readonly embeds: readonly ReadonlyEmbedBuilder[];
  readonly components: readonly ReadonlyActionRowBuilderMessageActionRowComponentBuilder[];
};

export type PingForPingMeMessageBuilderReplies = {
  readonly reply: PingForPingMeMessageBuilderTransformFunctionReturnType | undefined;
  readonly buttonReply: string | undefined;
  readonly deletionEvent: boolean;
};

// ! Needed for @twemoji/api.parse, but we only parse string.
declare module '@twemoji/api' {
  type HTMLElement = string;
}
