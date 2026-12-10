/** @format */

import { existsSync, readFileSync } from 'node:fs';

import type { LlmConfig } from '../../types.ts';

const DEFAULT_LLM_CONFIG: LlmConfig = {
  baseUrl: 'https://opencode.ai/inference/go/openai/v1',
  model: 'grok-4.7',
  options: { max_output_tokens: 400 },
  headers: { 'User-Agent': 'botge/1.0' },
  sessionHeader: 'x-opencode-session',
  sendSafetyIdentifier: false
};

type BotgeConfigJson = { readonly llm?: Partial<LlmConfig> };

function loadLlmConfig(): LlmConfig {
  const BOTGE_CONFIG_PATH = 'botge.config.json' as const;
  if (!existsSync(BOTGE_CONFIG_PATH)) throw new Error(`No ${BOTGE_CONFIG_PATH} found.`);

  const { llm } = JSON.parse(readFileSync(BOTGE_CONFIG_PATH, 'utf8')) as BotgeConfigJson;

  // Missing section or fields fall back to the defaults; options and headers
  // are merged so setting one option keeps the other defaults.
  return {
    ...DEFAULT_LLM_CONFIG,
    ...llm,
    options: { ...DEFAULT_LLM_CONFIG.options, ...llm?.options },
    headers: { ...DEFAULT_LLM_CONFIG.headers, ...llm?.headers }
  };
}

export const llmConfig: LlmConfig = loadLlmConfig();
