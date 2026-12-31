/** @format */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { TWITCH_ACCESS_TOKEN_PATH, TwitchApi } from '../../api/twitch-api.ts';

import { getTwitchAccessToken } from '../api/get-twitch-access-token.ts';

/**
 * Uses the saved access token without validating it, so that startup doesn't wait for Twitch.
 * Call validateAndGetNewAccessTokenIfInvalid() before relying on it.
 */
export async function newTwitchApi(
  twitchClientId: string,
  twitchSecret: string
): Promise<Readonly<TwitchApi>> {
  if (existsSync(TWITCH_ACCESS_TOKEN_PATH)) {
    const accessToken = readFileSync(TWITCH_ACCESS_TOKEN_PATH, 'utf-8');
    return new TwitchApi(twitchClientId, twitchSecret, accessToken);
  }

  const accessToken = await getTwitchAccessToken(twitchClientId, twitchSecret);
  writeFileSync(TWITCH_ACCESS_TOKEN_PATH, accessToken, { encoding: 'utf8', flag: 'w' });
  return new TwitchApi(twitchClientId, twitchSecret, accessToken);
}
