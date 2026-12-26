/** @format */

import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { Message, OmitPartialGroupDMChannel } from 'discord.js';
import { describe, expect, test, vi } from 'vitest';

import { TMP_DIR } from 'src/directory-paths.ts';
import { emotesHandler } from 'src/handlers/command-handlers/emote.ts';
import type { CachedUrl } from 'src/api/cached-url.ts';
import type { Guild } from 'src/modules/discord/guild.ts';

describe('Emote not found', () => {
  test('reacts and leaves no temporary directory behind', async () => {
    const id = 'emote-not-found-test';
    const react = vi.fn();
    const guild = {
      id: '1',
      emoteMatcher: { matchSingle: () => undefined, matchMulti: () => [undefined] }
    } as unknown as Readonly<Guild>;
    const message = {
      id,
      content: '+nosuchemote',
      author: { id: '2' },
      react
    } as unknown as OmitPartialGroupDMChannel<Message>;

    await emotesHandler({} as unknown as CachedUrl)(guild, [], false, undefined, message);

    expect(react).toHaveBeenCalledExactlyOnceWith('❌');
    expect(existsSync(join(TMP_DIR, id))).toBe(false);
  });
});
