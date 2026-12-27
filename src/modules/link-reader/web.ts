/** @format */

import { clip } from '../chat/chat-entry.ts';
import type { LinkRead } from './link-reader.ts';
import { firstOf, safeFetch } from './safe-url.ts';

// Media and CDN hosts have nothing to read; the X, YouTube and Reddit readers own their hosts.
const SKIPPED_HOST =
  /^(?:cdn|media|i|images?|static)\.|(?:^|\.)(?:x|twitter|fxtwitter|vxtwitter|fixupx|fixvx|youtube|youtu|discord|discordapp|tenor|giphy|reddit|redd)\.(?:com|be|gg|it)$/;
const FILE_PATH =
  /\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|mp4|webm|mov|mkv|mp3|ogg|wav|flac|zip|gz|exe|pdf)$/i;
const DROPPED_TAGS = /<(script|style|noscript|svg|template|nav|header|footer|aside|form|iframe)\b/g;
const PARAGRAPH = /<p\b[^>]{0,500}>([^]*?)(?=<\/p|<p\b|$)/gi;
const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
};
// Under this much article text the page is probably a shell that needs JavaScript.
const MIN_ARTICLE = 200;
const MIN_TEXT = 50;
const MAX_TEXT = 1500;

/** The page's URL without its fragment, or undefined when the link is not an ordinary page. */
export function webRef(link: string): string | undefined {
  const { hostname, pathname, origin, search } = new URL(link);
  const skipped = SKIPPED_HOST.test(hostname.toLowerCase()) || FILE_PATH.test(pathname);
  return skipped ? undefined : `${origin}${pathname}${search}`;
}

const decode = (text: string): string =>
  text.replace(
    /&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi,
    (entity, dec?: string, hex?: string, name?: string) =>
      dec !== undefined ? String.fromCodePoint(Number(dec))
      : hex !== undefined ? String.fromCodePoint(parseInt(hex, 16))
      : (ENTITIES[(name ?? '').toLowerCase()] ?? entity)
  );

// Unlike toLowerCase it keeps every index, so offsets found in the copy fit the original.
const lowerAscii = (text: string): string => text.replace(/[A-Z]/g, (char) => char.toLowerCase());

const toText = (html: string): string =>
  decode(html.replace(/<[^>]{0,500}>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

// Scans with indexOf so a page full of unclosed tags stays linear.
function stripBlocks(html: string, lower: string): string {
  let kept = '';
  let pos = 0;
  for (const match of lower.matchAll(DROPPED_TAGS)) {
    if (match.index < pos) continue;
    kept += html.slice(pos, match.index);
    const close = lower.indexOf(`</${match[1]}`, match.index);
    pos = close === -1 ? html.length : lower.indexOf('>', close) + 1 || html.length;
  }
  return kept + html.slice(pos);
}

function between(html: string, lower: string, tag: string): string | undefined {
  const open = lower.indexOf(`<${tag}`);
  const start = open === -1 ? -1 : lower.indexOf('>', open) + 1;
  if (start <= 0) return undefined;

  const close = lower.indexOf(`</${tag}`, start);
  return html.slice(start, close === -1 ? undefined : close);
}

export function metaTags(html: string): Map<string, string> {
  const tags = new Map<string, string>();
  for (const [tag] of html.matchAll(/<meta\s[^>]{0,1000}>/gi)) {
    const key = /(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const content = /content\s*=\s*"([^"]*)"|content\s*=\s*'([^']*)'/i.exec(tag);
    if (key !== undefined && content !== null)
      tags.set(key.toLowerCase(), decode(content.at(1) ?? content.at(2) ?? ''));
  }
  return tags;
}

function page(title: string | undefined, text: string): LinkRead | undefined {
  return text.trim().length < MIN_TEXT ?
      undefined
    : {
        lines: [
          `[page] ${title === undefined || title === '' ? '' : `${title} | `}${clip(text, MAX_TEXT)}`
        ]
      };
}

function fromHtml(html: string): LinkRead | undefined {
  const meta = metaTags(html);
  const lowerHtml = lowerAscii(html);
  const body = stripBlocks(html, lowerHtml);
  const lowerBody = lowerAscii(body);
  const scope = between(body, lowerBody, 'article') ?? between(body, lowerBody, 'main') ?? body;
  const paragraphs: string[] = [];
  for (const [, inner] of scope.matchAll(PARAGRAPH)) {
    const text = toText(inner);
    if (text.length >= 25) paragraphs.push(text);
  }
  const article = paragraphs.join(' ');

  const read = page(
    meta.get('og:title') ?? toText(between(html, lowerHtml, 'title') ?? ''),
    article.length >= MIN_ARTICLE ?
      article
    : (meta.get('og:description') ?? meta.get('description') ?? '')
  );
  const video = meta.get('og:video:secure_url') ?? meta.get('og:video');
  const poster = meta.get('og:image');
  const isMp4 = meta.get('og:video:type') === 'video/mp4' || /\.mp4(?:\?|$)/i.test(video ?? '');
  return read === undefined || video === undefined || poster === undefined || !isMp4 ?
      read
    : { ...read, media: [{ label: 'web video', url: poster, video }] };
}

// Jina Reader answers "Title: …\n\nURL Source: …\n\nMarkdown Content:\n…".
function fromJina(reply: string): LinkRead | undefined {
  const [head = '', ...rest] = reply.split('Markdown Content:');
  const text = rest
    .join('')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#+\s*|[*`]/gm, '');
  return page(/^Title:\s*(.+)$/m.exec(head)?.[1], text);
}

/**
 * Title and main text of a page: its own HTML first, Jina Reader when the page is blocked or
 * has too little text. No lines means the link is not a page (an image, a PDF).
 */
export async function readWeb(url: string, timeoutMs: number): Promise<LinkRead | undefined> {
  let gone = false;
  return firstOf(
    `page ${url}`,
    async () => {
      try {
        const { contentType, text } = await safeFetch(url, {
          timeoutMs,
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; botge/1.0)',
            'Accept': 'text/html,*/*;q=0.5'
          }
        });
        return /html/i.test(contentType) ? fromHtml(text) : { lines: [] };
      } catch (error) {
        gone = error instanceof Error && /^HTTP (?:404|410) /.test(error.message);
        throw error;
      }
    },
    async () =>
      gone ? undefined : (
        fromJina(
          (
            await safeFetch(`https://r.jina.ai/${url}`, {
              timeoutMs,
              headers: { Accept: 'text/plain' }
            })
          ).text
        )
      )
  );
}
