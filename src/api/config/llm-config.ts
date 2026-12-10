/** @format */

import { existsSync, readFileSync } from 'node:fs';

import type { LlmConfig, LlmCommandConfig } from '../../types.ts';

const DEFAULT_COMMAND_CONFIG: LlmCommandConfig = {
  apiKeyEnv: 'OPENAI_API_KEY',
  baseUrl: 'https://opencode.ai/inference/go/openai/v1',
  model: 'grok-4.7',
  options: { max_output_tokens: 400 },
  headers: { 'User-Agent': 'botge/1.0' },
  sessionHeader: 'x-opencode-session',
  sendSafetyIdentifier: false,
  emojis: [],
  emojiInstruction: 'You use {emojis} frequently at the end of your sentences.',
  instructions: 'Be concise.',
  imageDetail: 'auto'
};

const DEFAULT_LLM_CONFIG: LlmConfig = {
  chatgpt: DEFAULT_COMMAND_CONFIG,
  explain: { ...DEFAULT_COMMAND_CONFIG, prompt: 'Explain {content}', imageDetail: 'low' }
};

type BotgeConfigJson = {
  readonly llm?: { readonly [K in keyof LlmConfig]?: Partial<LlmConfig[K]> };
};

// Missing fields fall back to the defaults; options and headers are merged so
// setting one option keeps the other defaults.
function mergeCommandConfig<T extends LlmCommandConfig>(defaults: T, config: Partial<T> = {}): T {
  return {
    ...defaults,
    ...config,
    options: { ...defaults.options, ...config.options },
    headers: { ...defaults.headers, ...config.headers }
  };
}

function loadLlmConfig(): LlmConfig {
  const BOTGE_CONFIG_PATH = 'botge.config.json' as const;
  if (!existsSync(BOTGE_CONFIG_PATH)) throw new Error(`No ${BOTGE_CONFIG_PATH} found.`);

  const { llm } = JSON.parse(readFileSync(BOTGE_CONFIG_PATH, 'utf8')) as BotgeConfigJson;

  return {
    chatgpt: mergeCommandConfig(DEFAULT_LLM_CONFIG.chatgpt, llm?.chatgpt),
    explain: mergeCommandConfig(DEFAULT_LLM_CONFIG.explain, llm?.explain)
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
