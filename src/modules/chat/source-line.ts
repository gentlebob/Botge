/** @format */

const SOURCE_LINE = /\n-# \[[^\]\n]+\]\(<[^>\s]+>\)$/;

/** Adds a small line that links the page an answer came from, without a preview. */
export function withSource(text: string, url: string | undefined): string {
  if (text === '' || url === undefined || !URL.canParse(url)) return text;
  const { hostname, href } = new URL(url);
  return `${text}\n-# [${hostname.replace(/^www\./, '')}](<${href}>)`;
}

/** Drops that line, so the chat model doesn't learn to write sources of its own. */
export function withoutSource(text: string): string {
  return text.replace(SOURCE_LINE, '');
}
