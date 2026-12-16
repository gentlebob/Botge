/** @format */

import { describe, expect, test } from 'vitest';

import { RepostDatabase } from 'src/database/repost-database.ts';
import {
  parseUserMention,
  formatReposterCount,
  formatTopReposters
} from 'src/modules/repost-detection/reposter-messages.ts';

describe('parseUserMention', () => {
  test.each([
    ['<@123456789012345678>', '123456789012345678'],
    ['<@!123456789012345678>', '123456789012345678'],
    ['  <@123456789012345678> ', '123456789012345678']
  ])('%s', (text, userId) => {
    expect(parseUserMention(text)).toBe(userId);
  });

  test.each([
    'someone',
    '@someone',
    '123456789012345678',
    '<@abc>',
    '<@&123456789012345678>',
    '<#123456789012345678>',
    '<@123> <@456>',
    '<@123> hi'
  ])('malformed: %s', (text) => {
    expect(parseUserMention(text)).toBeUndefined();
  });
});

describe('formatReposterCount', () => {
  test('tags the user with the count', () => {
    expect(formatReposterCount('1', 1)).toBe('<@1> has reposted 1 time.');
    expect(formatReposterCount('1', 7)).toBe('<@1> has reposted 7 times.');
  });

  test('zero reposts', () => {
    expect(formatReposterCount('1', 0)).toContain('<@1> has never reposted');
  });
});

describe('formatTopReposters', () => {
  test('medals for the top 3, numbers after', () => {
    const message = formatTopReposters([
      { userId: '1', count: 9 },
      { userId: '2', count: 5 },
      { userId: '3', count: 3 },
      { userId: '4', count: 2 },
      { userId: '5', count: 1 }
    ]);

    expect(message).toContain('🥇 <@1> — 9 reposts');
    expect(message).toContain('🥈 <@2> — 5 reposts');
    expect(message).toContain('🥉 <@3> — 3 reposts');
    expect(message).toContain('4. <@4> — 2 reposts');
    expect(message).toContain('5. <@5> — 1 repost');
  });

  test('nobody has reposted', () => {
    expect(formatTopReposters([])).toContain('Nobody has reposted');
  });
});

describe('RepostDatabase repost counts', () => {
  test('getRepostCount and getTopReposters', () => {
    const database = new RepostDatabase(':memory:', 0);
    for (const [userId, count] of [
      ['a', 1],
      ['b', 4],
      ['c', 2],
      ['d', 6],
      ['e', 3],
      ['f', 5]
    ] as const)
      for (let i = 0; i < count; i++) database.incrementRepostCount('g1', userId);
    database.incrementRepostCount('g2', 'a');

    expect(database.getRepostCount('g1', 'b')).toBe(4);
    expect(database.getRepostCount('g1', 'nobody')).toBe(0);
    expect(database.getTopReposters('g1', 5)).toEqual([
      { userId: 'd', count: 6 },
      { userId: 'f', count: 5 },
      { userId: 'b', count: 4 },
      { userId: 'e', count: 3 },
      { userId: 'c', count: 2 }
    ]);
    expect(database.getTopReposters('g2', 5)).toEqual([{ userId: 'a', count: 1 }]);
    expect(database.getTopReposters('g3', 5)).toEqual([]);
  });
});
