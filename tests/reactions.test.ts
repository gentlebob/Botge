/** @format */

import { describe, expect, test, vi } from 'vitest';

import {
  allowedReactions,
  canReact,
  customEmojiIds,
  markReacted,
  renderAnswer,
  renderEmojis,
  resolveReaction
} from 'src/modules/chat/reactions.ts';

const standard = ['😂', '❤️', '🔥'];
const guild = [
  ['pog', '111'],
  ['sadge', '222']
] as const;

test('allowedReactions lists custom names first, then standard emoji', () => {
  expect(allowedReactions(standard, guild)).toEqual([':pog:', ':sadge:', '😂', '❤️', '🔥']);
});

describe('customEmojiIds', () => {
  const cache = [
    { id: '1', name: 'om2' },
    { id: '2', name: 'wtf' },
    { id: '3', name: 'WTF' },
    { id: '4', name: 'Classic' },
    { id: '5', name: null }
  ];

  test('matches the exact name first, then case-insensitively, and warns once per guild', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const ids = customEmojiIds('g1', ['om2', 'WTF', 'classic', 'catSigh'], cache);
    expect(ids).toEqual([
      ['om2', '1'],
      ['WTF', '3'],
      ['classic', '4']
    ]);
    customEmojiIds('g1', ['catSigh'], cache);
    customEmojiIds('g2', ['om2'], cache);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.join(' ')).toMatch(/g1.*catSigh/);
    warn.mockRestore();
  });
});

describe('resolveReaction', () => {
  test.each([
    ['🔥', '🔥'],
    ['❤', '❤️'],
    [':pog:', '111'],
    ['sadge', '222'],
    [':PoG:', '111'],
    ['🤡', undefined],
    [':nope:', undefined],
    ['  ', undefined],
    [null, undefined],
    [5, undefined]
  ])('%s gives %s', (suggestion, expected) => {
    expect(resolveReaction(suggestion, standard, guild)).toBe(expected);
  });
});

describe('canReact', () => {
  test('blocks within the cooldown, per channel', () => {
    markReacted('a', 1_000_000);
    expect(canReact('a', 1_050_000, 120, 1)).toBe(false);
    expect(canReact('a', 1_120_000, 120, 1)).toBe(true);
    expect(canReact('b', 1_050_000, 120, 1)).toBe(true);
  });

  test('applies the chance roll, and a failed roll does not start the cooldown', () => {
    expect(canReact('c', 0, 120, 0.5, () => 0.4)).toBe(true);
    expect(canReact('c', 0, 120, 0.5, () => 0.6)).toBe(false);
    expect(canReact('c', 1_000, 120, 1)).toBe(true);
  });
});

describe('renderAnswer', () => {
  const emojis = [
    { id: '111', name: 'pog', animated: false },
    { id: '222', name: 'dance', animated: true }
  ];

  test('renders the guild emoji and keeps unknown names, which a chat reply drops', () => {
    const text = 'They posted :pog: :dance: and :other:';
    expect(renderAnswer(text, emojis)).toBe('They posted <:pog:111> <a:dance:222> and :other:');
    expect(renderEmojis(text, emojis)).toBe('They posted <:pog:111> <a:dance:222> and');
  });

  test('cuts to the message limit, never through an emoji', () => {
    expect(renderAnswer('x'.repeat(2000), emojis)).toHaveLength(2000);
    expect(renderAnswer('x'.repeat(2001), emojis)).toBe(`${'x'.repeat(1995)} ...`);

    // Every place the cut can fall within and around the emoji.
    for (let before = 1980; before <= 1996; before += 1) {
      const answer = renderAnswer(`${'x'.repeat(before)} :dance: ${'y'.repeat(50)}`, emojis);
      expect(answer.length).toBeLessThanOrEqual(2000);
      expect(answer.replace('<a:dance:222>', '')).toMatch(/^x+ *y* \.\.\.$/);
    }
  });
});
