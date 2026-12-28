/** @format */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';
import { withoutSource, withSource } from 'src/modules/chat/source-line.ts';
import { EmbedType } from 'discord.js';

import {
  embeddableUrls,
  fromAttachments,
  fromEmbeds,
  imageCacheKey,
  normalizeContent,
  type MentionLookup
} from 'src/modules/chat/message-to-entry.ts';
import {
  renderHistory,
  renderParticipants,
  type ChatEntry,
  type ChatEntryDraft
} from 'src/modules/chat/chat-entry.ts';
import { ChatHistory } from 'src/modules/chat/chat-history.ts';
import { ChatDatabase } from 'src/database/chat-database.ts';

const HOUR = 60 * 60 * 1000;

function draft(messageId: string, overrides: Partial<ChatEntryDraft> = {}): ChatEntryDraft {
  return {
    messageId,
    author: { id: '1', handle: 'bob_99' },
    replyToMessageId: null,
    replyToHandle: null,
    forwarded: false,
    text: `message ${messageId}`,
    mentions: [],
    images: [],
    links: [],
    files: [],
    postedAt: 0,
    ...overrides
  };
}

function entry(seq: number, overrides: Partial<ChatEntry> = {}): ChatEntry {
  return { ...draft(`m${seq}`), seq, replyToSeq: null, ...overrides };
}

function tempDatabase(): ChatDatabase {
  return new ChatDatabase(join(mkdtempSync(join(tmpdir(), 'botge-chat-')), 'chat.sqlite'));
}

describe('imageCacheKey', () => {
  const path = '/attachments/111/222/cat.png';

  test('drops the expiring signature of Discord attachments', () => {
    expect(imageCacheKey(`https://cdn.discordapp.com${path}?ex=1&is=2&hm=abc&`)).toBe(
      imageCacheKey(`https://cdn.discordapp.com${path}?ex=9&is=8&hm=def&`)
    );
  });

  test('treats the media proxy and resized copies as the same file', () => {
    expect(
      imageCacheKey(`https://media.discordapp.net${path}?ex=1&is=2&hm=abc&width=400&height=300`)
    ).toBe(imageCacheKey(`https://cdn.discordapp.com${path}`));
  });

  test('keeps the query of other hosts', () => {
    expect(imageCacheKey('https://example.com/img?id=1')).not.toBe(
      imageCacheKey('https://example.com/img?id=2')
    );
  });
});

describe('embeddableUrls', () => {
  test('finds distinct links, without trailing punctuation', () => {
    expect(
      embeddableUrls('look https://a.com/x, and (https://b.com/y). again https://a.com/x')
    ).toEqual(['https://a.com/x', 'https://b.com/y']);
  });

  test('skips suppressed links and links Discord never embeds', () => {
    expect(
      embeddableUrls('<https://a.com/x> https://discord.com/channels/1/2/3 https://discord.gg/abc')
    ).toEqual([]);
  });
});

describe('normalizeContent', () => {
  const lookup: MentionLookup = {
    user: (id) => (id === '42' ? 'alice' : undefined),
    role: (id) => (id === '7' ? 'mods' : undefined),
    channel: (id) => (id === '9' ? 'general' : undefined)
  };

  test('replaces mentions and emotes with names', () => {
    expect(normalizeContent('<@42> <@!42> <@&7> in <#9> <:catJAM:123> <a:wave:456>', lookup)).toBe(
      '@alice @alice @mods in #general :catJAM: :wave:'
    );
  });

  test('marks unknown mentions', () => {
    expect(normalizeContent('hi <@1>', lookup)).toBe('hi @unknown-user');
  });

  test('renders timestamps as dates', () => {
    expect(normalizeContent('at <t:0:R>', lookup)).toBe('at 1970-01-01T00:00Z');
  });
});

describe('fromAttachments', () => {
  test('captions images, names other files', () => {
    const { images, files } = fromAttachments([
      {
        url: 'https://cdn.discordapp.com/attachments/1/2/a.gif?ex=1',
        name: 'a.gif',
        contentType: 'image/gif',
        spoiler: false
      },
      { url: 'https://x/v.mp4', name: 'v.mp4', contentType: 'video/mp4', spoiler: false },
      { url: 'https://x/d.pdf', name: 'd.pdf', contentType: null, spoiler: false }
    ]);

    expect(images).toEqual([
      {
        key: 'discord-cdn:/attachments/1/2/a.gif',
        url: 'https://cdn.discordapp.com/attachments/1/2/a.gif?ex=1',
        animated: true,
        spoiler: false,
        caption: null
      }
    ]);
    expect(files).toEqual([
      { kind: 'video', name: 'v.mp4' },
      { kind: 'file', name: 'd.pdf' }
    ]);
  });
});

describe('fromEmbeds', () => {
  test('turns link embeds into previews and image embeds into images', () => {
    const { links, images } = fromEmbeds([
      {
        type: EmbedType.Video,
        url: 'https://youtu.be/x',
        provider: { name: 'YouTube' },
        author: { name: 'Some Channel' },
        title: 'Video title',
        thumbnail: { url: 'https://i.ytimg.com/x.jpg' }
      },
      {
        type: EmbedType.GIFV,
        url: 'https://tenor.com/view/x',
        thumbnail: { url: 'https://media.tenor.com/x.png', proxy_url: 'https://proxy/x.png' }
      },
      {
        type: EmbedType.Rich,
        url: 'https://x.com/a/status/1',
        description: 'tweet text',
        image: { url: 'https://pbs.twimg.com/1.jpg' }
      },
      // A second picture of the same post
      {
        type: EmbedType.Rich,
        url: 'https://x.com/a/status/1',
        image: { url: 'https://pbs.twimg.com/2.jpg' }
      }
    ]);

    expect(links).toEqual([
      {
        url: 'https://youtu.be/x',
        site: 'YouTube',
        author: 'Some Channel',
        title: 'Video title',
        description: null
      },
      {
        url: 'https://x.com/a/status/1',
        site: null,
        author: null,
        title: null,
        description: 'tweet text'
      }
    ]);
    expect(images.map((image) => [image.key, image.url, image.animated])).toEqual([
      ['https://media.tenor.com/x.png', 'https://proxy/x.png', true],
      ['https://pbs.twimg.com/1.jpg', 'https://pbs.twimg.com/1.jpg', false],
      ['https://pbs.twimg.com/2.jpg', 'https://pbs.twimg.com/2.jpg', false]
    ]);
  });
});

describe('renderHistory', () => {
  test('renders replies, previews, images, files and long pauses', () => {
    const history = renderHistory([
      entry(41, {
        text: 'check this https://youtu.be/x\nsecond line',
        links: [
          {
            url: 'https://youtu.be/x',
            site: 'YouTube',
            author: null,
            title: 'Video',
            description: 'A  video\nabout cats'
          }
        ],
        images: [
          { key: 'k', url: 'u', animated: false, spoiler: false, caption: 'a cat on a keyboard' },
          { key: 'k2', url: 'u2', animated: true, spoiler: true, caption: null }
        ],
        files: [{ kind: 'video', name: 'clip.mp4' }]
      }),
      entry(42, {
        author: { id: '2', handle: 'alice' },
        replyToMessageId: 'm41',
        replyToSeq: 41,
        replyToHandle: 'bob_99',
        text: 'lol',
        postedAt: 3 * HOUR
      }),
      entry(43, { replyToSeq: 12, replyToHandle: 'alice', text: 'old reply', postedAt: 3 * HOUR })
    ]);

    expect(history).toBe(
      [
        '#41 @bob_99: check this https://youtu.be/x',
        '    second line',
        '    [link] YouTube | "Video" | A video about cats',
        '    [image] a cat on a keyboard',
        '    [gif, spoiler] (no description)',
        '    [video] clip.mp4',
        '[3h later]',
        '#42 @alice ↪#41: lol',
        '#43 @bob_99 ↪@alice: old reply'
      ].join('\n')
    );
  });
});

describe('renderParticipants', () => {
  test('lists every handle once with its current name', () => {
    const entries = [
      entry(1, { mentions: [{ id: '3', handle: 'carol' }] }),
      entry(2, { author: { id: '2', handle: 'alice' } }),
      entry(3, { author: { id: '1', handle: 'bob_new' } })
    ];
    const names = new Map([
      ['1', 'Bobby'],
      ['2', 'Ali']
    ]);

    expect(renderParticipants(entries, (id) => names.get(id))).toBe(
      ['@bob_99 = Bobby', '@carol = carol', '@alice = Ali', '@bob_new = Bobby'].join('\n')
    );
  });
});

describe('ChatHistory', () => {
  const watermarks = { highTokens: 1_000_000, lowTokens: 500_000 };

  test('survives a restart', () => {
    const database = tempDatabase();
    const history = new ChatHistory(database, () => watermarks);
    history.append('c', draft('m1'));
    history.append('c', draft('m2', { replyToMessageId: 'm1' }));
    history.update('c', 'm1', (old) => ({ ...old, text: 'edited' }));

    const restored = new ChatHistory(database, () => watermarks);
    expect(restored.entries('c').map((e) => [e.seq, e.text, e.replyToSeq])).toEqual([
      [1, 'edited', null],
      [2, 'message m2', 1]
    ]);
    // Numbering continues after a restart.
    expect(restored.append('c', draft('m3')).seq).toBe(3);
  });

  test('trims to the low watermark in one cut, also on disk', () => {
    const database = tempDatabase();
    const text = 'x'.repeat(400); // ~100 tokens per entry
    const small = { highTokens: 1100, lowTokens: 500 };
    const history = new ChatHistory(database, () => small);
    for (let i = 1; i <= 10; i++) history.append('c', draft(`m${i}`, { text }));
    expect(history.size('c')).toBe(10);

    history.append('c', draft('m11', { text }));
    const kept = history.entries('c').map((e) => e.seq);
    expect(kept.length).toBeLessThan(6);
    expect(kept.at(-1)).toBe(11);

    expect(new ChatHistory(database, () => small).entries('c').map((e) => e.seq)).toEqual(kept);
  });

  test('update leaves unchanged entries alone', () => {
    const history = new ChatHistory(tempDatabase(), () => watermarks);
    const appended = history.append('c', draft('m1'));
    expect(history.update('c', 'm1', (e) => e)).toBe(appended);
    expect(history.update('c', 'missing', (e) => ({ ...e, text: 'x' }))).toBeUndefined();
  });
});

describe('ChatDatabase captions', () => {
  test('stores captions by key', () => {
    const database = tempDatabase();
    expect(database.getCaption('k')).toBeUndefined();
    database.setCaption('k', 'a cat');
    expect(database.getCaption('k')).toBe('a cat');
  });
});

test('keeps the source line of a searched answer out of the history', () => {
  const answer = withSource('Red won.', 'https://www.news.test/a?b=(1)');
  expect(answer).toBe('Red won.\n-# [news.test](<https://www.news.test/a?b=(1)>)');
  expect(withoutSource(answer)).toBe('Red won.');
  expect(withSource('', 'https://news.test')).toBe('');
});
