/** @format */

import { describe, expect, test } from 'vitest';

import { weightedPicker } from 'src/utils/public/weighted-picker.ts';

/**
 * Count every (column, coin) outcome once. The grid is n columns by `total` coin values, so an
 * exact table gives each item exactly weight * n of them.
 */
function countOutcomes(weights: readonly number[]): number[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const rolls: number[] = [];
  const pick = weightedPicker(
    weights.map((weight, value) => ({ value, weight })),
    () => rolls.shift() ?? NaN
  );

  const counts = weights.map(() => 0);
  for (let column = 0; column < weights.length; column++) {
    for (let coin = 0; coin < total; coin++) {
      // Mid-cell, so float rounding cannot move a roll into the next cell.
      rolls.push((column + 0.5) / weights.length, (coin + 0.5) / total);
      counts[pick()]++;
    }
  }
  return counts;
}

describe('weightedPicker', () => {
  test.each([
    [[1]],
    [[5]],
    [[1, 1, 1]],
    [[1, 3]],
    [[3, 1]],
    [[1, 2, 3, 4]],
    [[10, 1, 1, 1, 7]],
    [[1, 100, 1]],
    [[0, 1]],
    [[2, 0, 0, 3, 0]],
    [[7, 7, 1, 9, 2, 13]]
  ])('picks in exact proportion to the weights %j', (weights) => {
    expect(countOutcomes(weights)).toEqual(weights.map((weight) => weight * weights.length));
  });

  test('stays in range at the ends of the random source', () => {
    const items = [
      { value: 'a', weight: 1 },
      { value: 'b', weight: 2 }
    ];
    for (const roll of [0, 1 - Number.EPSILON / 2])
      expect(['a', 'b']).toContain(weightedPicker(items, () => roll)());
  });

  test('never picks weight 0, even at the lowest roll', () => {
    const items = [
      { value: 'off', weight: 0 },
      { value: 'on', weight: 1 }
    ];
    expect(weightedPicker(items, () => 0)()).toBe('on');
  });

  test('rejects lists with nothing to pick and weights that are not integers of 0 or more', () => {
    for (const items of [[], [{ value: 'a', weight: 0 }]])
      expect(() => weightedPicker(items)).toThrow('at least one item');
    for (const weight of [-1, 1.5, NaN, undefined as unknown as number])
      expect(() => weightedPicker([{ value: 'a', weight }])).toThrow('integer of 0 or more');
  });
});
