/** @format */

import { existsSync, readFileSync } from 'node:fs';

import type { RepostDetectionConfig, RepostDetectionEnabledConfig } from '../../types.ts';
import {
  compileRepostSites,
  type CompiledRepostSite
} from '../../modules/repost-detection/link-key.ts';

export type LoadedRepostDetectionConfig =
  | { readonly enabled: false }
  | (Omit<RepostDetectionEnabledConfig, 'sites'> & {
      readonly sites: readonly CompiledRepostSite[];
    });

type BotgeConfigJson = { readonly repostDetection?: RepostDetectionConfig };

function loadRepostDetectionConfig(): LoadedRepostDetectionConfig {
  const BOTGE_CONFIG_PATH = 'botge.config.json' as const;
  if (!existsSync(BOTGE_CONFIG_PATH)) throw new Error(`No ${BOTGE_CONFIG_PATH} found.`);

  const { repostDetection } = JSON.parse(
    readFileSync(BOTGE_CONFIG_PATH, 'utf8')
  ) as BotgeConfigJson;

  // Missing section: off, so existing configs keep working.
  if (repostDetection?.enabled !== true) return { enabled: false };
  if (repostDetection.replies.length === 0)
    throw new Error('repostDetection.replies must not be empty.');

  return { ...repostDetection, sites: compileRepostSites(repostDetection.sites) };
}

export const repostDetectionConfig: LoadedRepostDetectionConfig = loadRepostDetectionConfig();
