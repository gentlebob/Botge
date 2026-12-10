/** @format */

export type RepostSiteConfig = { readonly name: string; readonly patterns: readonly string[] };

export type CompiledRepostSite = { readonly name: string; readonly patterns: readonly RegExp[] };

// A message counts only if it is a single URL, optionally wrapped in <> to suppress the embed.
const LINK_ONLY_REGEX = /^<?(https?:\/\/\S+?)>?$/i;

/**
 * Compile the configured site patterns. Every pattern must capture the part
 * that identifies the content (video ID, status ID, ...) in a group named `id`.
 */
export function compileRepostSites(
  sites: readonly RepostSiteConfig[]
): readonly CompiledRepostSite[] {
  return sites.map((site) => ({
    name: site.name,
    patterns: site.patterns.map((pattern) => {
      if (!pattern.includes('(?<id>'))
        throw new Error(`Repost pattern for ${site.name} has no (?<id>...) group: ${pattern}`);

      return new RegExp(pattern, 'i');
    })
  }));
}

/**
 * Normalize a link-only message to a key that is the same for every URL form
 * of the same content (e.g. youtu.be/ID and youtube.com/watch?v=ID both give
 * "youtube:ID"). Returns undefined if the message is not just a single link or
 * the link is not from a configured site.
 */
export function getLinkKey(
  content: string,
  sites: readonly CompiledRepostSite[]
): string | undefined {
  const url = LINK_ONLY_REGEX.exec(content.trim())?.[1];
  if (url === undefined) return undefined;

  for (const site of sites) {
    for (const pattern of site.patterns) {
      const id = pattern.exec(url)?.groups?.['id'];
      if (id !== undefined && id !== '') return `${site.name}:${id}`;
    }
  }

  return undefined;
}
