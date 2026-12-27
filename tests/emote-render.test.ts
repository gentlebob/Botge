/** @format */

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { ChatInputCommandInteraction } from 'discord.js';
import { describe, expect, test, vi } from 'vitest';

import { emotesHandler } from 'src/handlers/command-handlers/emote.ts';
import type { CachedUrl } from 'src/api/cached-url.ts';
import type { Guild } from 'src/modules/discord/guild.ts';

const guild = {
  id: '1',
  emoteMatcher: {
    matchSingle: () => undefined,
    matchMulti: (tokens: readonly string[]) => tokens.map(() => undefined)
  }
} as unknown as Readonly<Guild>;

async function render(emotes: string, editReply: ReturnType<typeof vi.fn>): Promise<void> {
  const interaction = {
    id: `emote-render-${emotes.length}`,
    user: { id: '2' },
    options: { get: vi.fn((name) => (name === 'emotes' ? { value: emotes } : null)) },
    deferReply: vi.fn(),
    editReply
  };
  await emotesHandler({} as unknown as CachedUrl)(
    guild,
    [],
    false,
    interaction as unknown as ChatInputCommandInteraction
  );
}

describe('Emote render', () => {
  test('does not fetch a private address', async () => {
    const hit = vi.fn();
    const server = createServer((_, response) => {
      hit();
      response.end('secret');
    }).listen(0);
    const reply = vi.fn();

    await render(`http://127.0.0.1:${(server.address() as AddressInfo).port}/a.png`, reply);
    server.close();

    expect(hit).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledExactlyOnceWith('failed to download gif(s)/png(s)');
  });

  test('says so when Discord refuses the file', async () => {
    const pixel =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Response(Buffer.from(pixel, 'base64')))
    );
    const reply = vi.fn().mockRejectedValueOnce(new Error('Request entity too large'));

    await render('https://example.com/a.png https://example.com/b.png', reply);
    await vi.waitFor(() => {
      expect(reply).toHaveBeenCalledTimes(2);
    });
    vi.unstubAllGlobals();

    expect(reply).toHaveBeenLastCalledWith('gif creation failed.');
  });
});
