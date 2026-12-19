/** @format */

const MAX_REDIRECTS = 4;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const PRIVATE_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa'] as const;

function isPrivateIpv4(host: string): boolean {
  const octets = host.split('.').map(Number);
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n))) return false;

  const [a = 0, b = 0] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/**
 * Whether the bot may request a link on a user's behalf. Only dotted DNS names and public
 * IPv4 literals pass; a name that resolves to a private address is not caught here.
 */
export function isSafeUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;

  const { protocol, username, password, hostname } = new URL(url);
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return (
    (protocol === 'http:' || protocol === 'https:') &&
    username === '' &&
    password === '' &&
    host !== '' &&
    // A name without a dot is a container or LAN hostname (http://chromadb:8000).
    host.includes('.') &&
    // IPv6 literals are not worth parsing.
    !host.startsWith('[') &&
    host !== 'localhost' &&
    !PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix)) &&
    !isPrivateIpv4(host)
  );
}

type SafeFetchOptions = {
  readonly timeoutMs: number;
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly maxBytes?: number;
};

/**
 * Fetch a body from a safe URL, re-checking every redirect hop. It stops reading at `maxBytes`,
 * so a body longer than that comes back cut.
 *
 * @throws On an unsafe URL, a non-2xx status, a network error or the timeout.
 */
export async function safeFetchBytes(
  url: string,
  { timeoutMs, maxBytes = MAX_BODY_BYTES, ...init }: Readonly<SafeFetchOptions>
): Promise<{ readonly contentType: string; readonly bytes: Buffer }> {
  const signal = AbortSignal.timeout(timeoutMs);
  let target = url;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isSafeUrl(target)) throw new Error(`Unsafe URL: ${target}`);

    const response = await fetch(target, { ...init, redirect: 'manual', signal });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location !== null) {
      target = new URL(location, target).href;
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${target}`);

    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      if (reader === undefined || size >= maxBytes) break;
      const { done, value } = (await reader.read()) as {
        readonly done: boolean;
        readonly value: Uint8Array;
      };
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
    await reader?.cancel();

    return {
      contentType: response.headers.get('content-type') ?? '',
      bytes: Buffer.concat(chunks).subarray(0, maxBytes)
    };
  }
  throw new Error(`Too many redirects from ${url}`);
}

/** Like `safeFetchBytes`, decoded as text; the body is cut at 2 MB. */
export async function safeFetch(
  url: string,
  options: Readonly<SafeFetchOptions>
): Promise<{ readonly contentType: string; readonly text: string }> {
  const { contentType, bytes } = await safeFetchBytes(url, options);
  return { contentType, text: new TextDecoder().decode(bytes) };
}

export const JSON_HEADERS = { 'User-Agent': 'botge/1.0', 'Accept': 'application/json' } as const;

export async function fetchJson<T>(url: string, timeoutMs: number): Promise<T> {
  return JSON.parse((await safeFetch(url, { timeoutMs, headers: JSON_HEADERS })).text) as T;
}

/** The first source's result that is not undefined; a source that throws hands over to the next. */
export async function firstOf<T>(
  label: string,
  ...sources: readonly (() => Promise<T | undefined>)[]
): Promise<T | undefined> {
  for (const source of sources) {
    try {
      const result = await source();
      if (result !== undefined) return result;
    } catch (error) {
      console.log(`🔗 ${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return undefined;
}
