/** @format */

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^\p{L}\p{N}\p{Extended_Pictographic}]+/u)
    .filter(Boolean);
}

function grams(tokens: readonly string[], size: number): Set<string> {
  return new Set(tokens.slice(size - 1).map((_, i) => tokens.slice(i, i + size).join(' ')));
}

/**
 * Whether `reply` is too close to one of `recent`: same words, or word-trigram Jaccard at or above
 * `threshold`. Texts under 4 words compare as word sets, since they have no useful trigrams.
 */
export function isRepeat(reply: string, recent: readonly string[], threshold: number): boolean {
  const a = words(reply);
  if (a.length === 0) return false;

  return recent.some((text) => {
    const b = words(text);
    if (a.join(' ') === b.join(' ')) return true;

    const size = Math.min(a.length, b.length) < 4 ? 1 : 3;
    const [x, y] = [grams(a, size), grams(b, size)];
    const shared = [...x].filter((g) => y.has(g)).length;
    return shared / (x.size + y.size - shared) >= threshold;
  });
}

/** Cut a reply to `max` characters at a word boundary, with "…" when cut. */
export function trimReply(text: string, max: number): string {
  if (text.length <= max) return text;

  const head = text.slice(0, max - 1);
  const lastSpace = head.search(/\s\S*$/);
  return `${(lastSpace > max / 2 ? head.slice(0, lastSpace) : head).trimEnd()}…`;
}
