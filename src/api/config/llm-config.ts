/** @format */

import { existsSync, readFileSync } from 'node:fs';

import type {
  LlmConfig,
  LlmCommandConfig,
  LlmEndpointConfig,
  LlmExplainConfig,
  LlmChatConfig,
  LlmChatConfigJson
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

type BotgeConfigJson = {
  readonly llm?: {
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

function loadChatConfig(chat: LlmChatConfigJson | undefined): LlmChatConfig {
  if (chat?.enabled !== true) return { enabled: false };

  const prompt = (lines: readonly string[]): string =>
    lines.join('\n').replaceAll('{name}', () => chat.botName);

  return {
    ...mergeEndpointConfig(DEFAULT_CHAT_ENDPOINT_CONFIG, chat),
    enabled: true,
    botName: chat.botName,
    behavior: chat.behavior,
    activeChatChannels: chat.activeChatChannels,
    systemPrompts: {
      scoreReplyOpportunity: prompt(chat.systemPrompts.scoreReplyOpportunity),
      generateReply: prompt(chat.systemPrompts.generateReply)
    }
  };
}

function loadLlmConfig(): LlmConfig {
  const BOTGE_CONFIG_PATH = 'botge.config.json' as const;
  if (!existsSync(BOTGE_CONFIG_PATH)) throw new Error(`No ${BOTGE_CONFIG_PATH} found.`);

  const { llm } = JSON.parse(readFileSync(BOTGE_CONFIG_PATH, 'utf8')) as BotgeConfigJson;

  return {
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
