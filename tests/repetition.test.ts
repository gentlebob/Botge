/** @format */

import { describe, expect, test } from 'vitest';

import { isRepeat, trimReply } from 'src/modules/chat/repetition.ts';

describe('isRepeat', () => {
  const old = 'honestly the new patch made the boss way too easy for everyone in the raid';

  test.each([
    ['Lol, that is WILD!!', ['lol that is wild'], 0.6, true],
    ['💀💀', ['💀💀'], 0.6, true],
    ['💀', ['🔥'], 0.6, false],
    ['honestly the new patch made the boss way too easy for everyone in raid', [old], 0.6, true],
    ['i miss when bosses actually punished you for standing in fire', [old], 0.6, false],
    ['lol thats wild', ['thats wild lol'], 0.6, true],
    ['lol thats wild', ['lol thats crazy'], 0.6, false],
    ['nice one', ['hello there', 'nice one', 'what'], 0.6, true],
    ['one two three four five seven', ['one two three four five six'], 0.7, false],
    ['one two three four five seven', ['one two three four five six'], 0.4, true],
    ['', ['hello'], 0.6, false],
    ['hello', [], 0.6, false]
  ])('%j vs %j at %s: %s', (reply, recent, threshold, expected) => {
    expect(isRepeat(reply, recent, threshold)).toBe(expected);
  });
});

describe('trimReply', () => {
  test.each([
    ['hello there', 'hello there'],
    ['a'.repeat(300), 'a'.repeat(300)],
    ['a'.repeat(500), `${'a'.repeat(299)}…`],
    ['word '.repeat(100), `${'word '.repeat(58)}word…`]
  ])('cuts at 300 characters, at a word boundary when it can: %#', (text, expected) => {
    expect(trimReply(text, 300)).toBe(expected);
  });
});
