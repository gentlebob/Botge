/** @format */

import type { Weighted } from '../../types.ts';

/**
 * Build a weighted random picker with the alias method: O(n) to set up, O(1) per pick.
 *
 * Every item gets a column of the same height (the total weight). A column shorter than that is
 * topped up by one taller item, its alias, so a pick is one fair roll for the column and one
 * biased coin for the item or its alias. Integer weights keep the table free of rounding errors.
 *
 * @param items - Items with integer weights; weight 0 is never picked, and at least one must be above 0
 * @param random - Source of numbers in [0, 1)
 */
export function weightedPicker<T>(
  items: readonly Weighted<T>[],
  random: () => number = Math.random
): () => T {
  for (const { weight } of items)
    if (!Number.isSafeInteger(weight) || weight < 0)
      throw new Error(`Weight must be an integer of 0 or more, got ${String(weight)}.`);

  const total = items.reduce((sum, { weight }) => sum + weight, 0);
  if (total === 0)
    throw new Error('Weighted choice needs at least one item with a weight above 0.');

  // Scaled by the item count, so that the average column is exactly `total` high.
  const columns = items.map(({ value, weight }) => ({
    value,
    height: weight * items.length,
    alias: value
  }));

  const short = columns.filter(({ height }) => height < total);
  const tall = columns.filter(({ height }) => height > total);
  for (let low = short.pop(); low !== undefined; low = short.pop()) {
    // The heights average to `total`, so a short column always leaves a tall one.
    const high = tall.at(-1);
    if (high === undefined) break;

    low.alias = high.value;
    high.height -= total - low.height;
    if (high.height <= total) tall.pop();
    if (high.height < total) short.push(high);
  }

  return () => {
    const column = columns[Math.floor(random() * columns.length)];
    return random() * total < column.height ? column.value : column.alias;
  };
}
