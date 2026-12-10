/** @format */

export type RepostSiteConfig = { readonly name: string; readonly patterns: readonly string[] };

export type CompiledRepostSite = { readonly name: string; readonly patterns: readonly RegExp[] };

// Every URL in a message. Stops at whitespace and at <> (Discord's embed suppression).
const URL_REGEX = /https?:\/\/[^\s<>]+/gi;
// Punctuation and markdown that can follow a URL in text (sentence end, closing
// parenthesis, ** bold, || spoiler, ...) but is not part of it.
const TRAILING_NON_URL_REGEX = /[.,:;!?'")\]}*_~|]+$/;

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

function getUrlKey(url: string, sites: readonly CompiledRepostSite[]): string | undefined {
  for (const site of sites) {
    for (const pattern of site.patterns) {
      const id = pattern.exec(url)?.groups?.['id'];
      if (id !== undefined && id !== '') return `${site.name}:${id}`;
    }
  }

  return undefined;
}

/**
 * The key of the one configured-site link in a message, normalized so every
 * URL form of the same content gives the same key (e.g. youtu.be/ID and
 * youtube.com/watch?v=ID both give "youtube:ID"). Other text and links to
 * unconfigured sites are ignored. Returns undefined if the message has no
 * configured-site link, or links to more than one distinct one.
 */
export function getLinkKey(
  content: string,
  sites: readonly CompiledRepostSite[]
): string | undefined {
  const keys = new Set<string>();
  for (const [url] of content.matchAll(URL_REGEX)) {
    const key = getUrlKey(url.replace(TRAILING_NON_URL_REGEX, ''), sites);
    if (key !== undefined) keys.add(key);
  }

  // The same link pasted twice still counts as one.
  return keys.size === 1 ? [...keys][0] : undefined;
}
