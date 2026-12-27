/** @format */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { renderEntry, type ChatEntry } from 'src/modules/chat/chat-entry.ts';
import { clearLinkCache, readLink } from 'src/modules/link-reader/link-reader.ts';
import { isSafeUrl, safeFetch } from 'src/modules/link-reader/safe-url.ts';
import { storyboardFrames, watch, watchVideo } from 'src/modules/link-reader/video.ts';

const fixture = (name: string): string =>
  readFileSync(new URL(`fixtures/link-reader/${name}`, import.meta.url), 'utf8');

type Reply = {
  readonly body?: string;
  readonly status?: number;
  readonly type?: string;
  readonly location?: string;
};
type Answer = Reply | 'hang';
type Route = readonly [prefix: string, answer: Answer];

const json = (body: unknown): Reply => ({
  body: typeof body === 'string' ? body : JSON.stringify(body)
});
const html = (body: string): Reply => ({ body, type: 'text/html' });
const fail: Reply = { status: 500, body: 'boom' };
const redirect = (location: string, status = 307): Reply => ({ status, location });

const response = ({ body = '', status = 200, type, location }: Reply): Response =>
  new Response(location === undefined ? body : null, {
    status,
    headers: {
      ...(type === undefined ? {} : { 'content-type': type }),
      ...(location === undefined ? {} : { location })
    }
  });

// Routes match by URL prefix, in order. Anything else is a 404. Returns every request seen.
function stub(...routes: readonly Route[]): string[] {
  const seen: string[] = [];
  vi.stubGlobal('fetch', (...[input, init]: readonly unknown[]): Response | Promise<Response> => {
    const { signal } = (init ?? {}) as { signal?: AbortSignal };
    const url = String(input);
    seen.push(url);

    const answer = routes.find(([prefix]) => url.startsWith(prefix))?.[1];
    if (answer === undefined) return response({ status: 404 });
    if (answer === 'hang')
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    return response(answer);
  });
  return seen;
}
const lines = async (url: string): Promise<readonly string[] | undefined> =>
  (await readLink(url))?.lines;

const FX = 'https://api.fxtwitter.com/2/conversation/20';
const X_URL = 'https://x.com/jack/status/20';
const YT = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const YT_URL = 'https://youtu.be/jNQXAC9IVRw';
const YT_NEXT = 'https://www.youtube.com/youtubei/v1/next';
const AS = 'https://arctic-shift.photon-reddit.com/api';
const RD_POST = `${AS}/posts/ids?ids=1ylujlu`;
const RD_TREE = `${AS}/comments/tree?link_id=t3_1ylujlu`;
const RD_URL = 'https://redd.it/1ylujlu';
const RD_TITLE =
  'How a 13-byte addition to our logs increased the size of our gzipped log archive by 85%';
const PAGE = 'https://example.com/story';

const xOk: Route = [FX, json(fixture('fx-conversation.json'))];
const ytOk: Route = [YT, html(fixture('yt-watch.html'))];
const rdPost: Route = [RD_POST, json(fixture('rd-post.json'))];
const rdTree: Route = [RD_TREE, json(fixture('rd-tree.json'))];
const pageOk: Route = [PAGE, html(fixture('article.html'))];

beforeEach(() => {
  clearLinkCache();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('safe URLs: rejects private and non-http targets, and safeFetch re-checks every redirect hop', async () => {
  for (const url of [
    'http://localhost/x',
    'http://10.1.2.3/',
    'http://0x7f.1/',
    'http://[::1]/',
    'file:///x',
    'http://chromadb:8000/',
    'http://nginx'
  ])
    expect(isSafeUrl(url)).toBe(false);
  expect(isSafeUrl('https://example.com:8443/x?b=1') && isSafeUrl('http://8.8.8.8/')).toBe(true);

  const seen = stub(['https://example.com/', redirect('http://127.0.0.1/a', 302)]);
  await expect(safeFetch('https://example.com/', { timeoutMs: 50 })).rejects.toThrow('Unsafe URL');
  expect(seen).toEqual(['https://example.com/']);
});

describe('link detection', () => {
  test.each([
    ['https://twitter.com/i/web/status/20', 'x', `${FX}?captions=true`],
    ['https://m.youtube.com/watch?v=jNQXAC9IVRw&t=5', 'youtube', YT],
    ['https://old.reddit.com/r/programming/comments/1ylujlu/slug/?utm=1', 'reddit', RD_POST],
    [`${PAGE}#section`, 'web', PAGE]
  ])('reads %s as %s', async (url, kind, firstCall) => {
    const seen = stub(xOk, ytOk, rdPost, rdTree, pageOk);
    expect(await readLink(url)).toMatchObject({ kind, url });
    expect(seen[0]).toContain(firstCall);
  });

  test('ignores profiles, subreddit pages and files, and sites that are not configured', async () => {
    const seen = stub();
    for (const url of [
      'https://x.com/jack',
      'https://www.reddit.com/r/programming/',
      'https://example.com/a.jpg'
    ])
      expect(await readLink(url)).toBeUndefined();
    expect(await readLink(YT_URL, { sites: ['x'] })).toBeUndefined();
    expect(seen).toEqual([]);
  });
});

describe('X', () => {
  const VTT = 'https://video.twimg.com/v.vtt';
  const photo = (n: number): object => ({
    type: 'photo',
    url: `https://pbs.twimg.com/p${n}.jpg?name=orig`,
    altText: `alt ${n}`
  });
  const video = {
    type: 'video',
    thumbnail_url: 'https://pbs.twimg.com/t.jpg',
    duration: 32.4,
    captions: [{ language: 'en', url: VTT }]
  };
  const vtt =
    'WEBVTT\n\n00:00.5 --> 00:04.0\n<c>Hello there</c>\n\n00:04.0 --> 00:06.0\nHello there\n\n00:06.0 --> 00:08.0\nfriends';

  test('reads the post, its quote and the top 5 replies by likes', async () => {
    const { replies, ...rest } = JSON.parse(fixture('fx-conversation.json')) as {
      replies: unknown[];
    };
    stub([FX, json({ ...rest, replies: replies.toReversed() })]);

    const read = await lines(X_URL);
    expect(read).toHaveLength(7);
    expect(read?.slice(0, 4)).toEqual([
      '[x post] @jack (jack): just setting up my twttr',
      '[x quote] @ev: the original post being quoted',
      '[x reply] @derbederdusler: @jack [photo: a screenshot of the first tweet]',
      expect.stringContaining('@lexfridman') as string
    ]);
  });

  test('falls back to the status endpoint, then VxTwitter, on errors and timeouts', async () => {
    const seen = stub(
      [FX, 'hang'],
      ['https://api.fxtwitter.com/2/status', fail],
      ['https://api.vxtwitter.com/i/status/20', json(fixture('vx-status.json'))]
    );
    expect((await readLink(X_URL, { timeoutMs: 50 }))?.lines).toEqual([
      '[x post] @jack (jack): just setting up my twttr'
    ]);
    expect(seen).toHaveLength(3);
  });

  test('lists at most two images: photos sized to describe, a video with its length and captions', async () => {
    const status = {
      text: 'look',
      media: { all: [photo(1), video] },
      quote: { text: 'q', media: { all: [photo(3)] } }
    };
    stub([FX, json({ status })], [VTT, { body: vtt }]);
    const read = await readLink(X_URL);
    expect(read?.lines[0]).toContain('[photo: alt 1, video]');
    expect(read?.media).toEqual([
      { label: 'x image', url: 'https://pbs.twimg.com/p1.jpg?name=large' },
      {
        label: 'x video',
        url: 'https://pbs.twimg.com/t.jpg',
        before: '0:32',
        after: 'captions: Hello there friends'
      }
    ]);
  });
});

test('YouTube: reads title, channel, description, chapters, top comments and the thumbnail', async () => {
  stub(ytOk, [YT_NEXT, json(fixture('yt-next.json'))]);
  const content = await readLink(YT_URL);
  expect(content?.lines.slice(0, 3)).toEqual([
    '[youtube] Me at the zoo — jawed | First video on YouTube. Subscribe for more.',
    '[youtube chapters] 0:00 Intro; 0:05 The elephants; 0:15 Outro',
    "[youtube comment] @SanDiegoZoo: We're so honored that the first ever YouTube video was filme"
  ]);
  expect(content?.lines).toHaveLength(7);
  expect(content?.media).toEqual([
    { label: 'youtube thumbnail', url: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg' }
  ]);
});

describe('web pages', () => {
  test('extracts the title and article text, without page chrome', async () => {
    stub(pageOk);
    const read = await lines(PAGE);
    expect(read?.[0]).toMatch(/^\[page\] Hot air balloon - Wikipedia \| A hot air balloon is a /);
    expect(read?.[0]).not.toMatch(/Main page|tracking|Privacy policy|<|&amp;/);
  });

  test('falls back to Jina Reader when the page is thin', async () => {
    const seen = stub(
      [PAGE, html(fixture('thin.html'))],
      [`https://r.jina.ai/${PAGE}`, { body: fixture('jina.txt') }]
    );
    expect((await lines(PAGE))?.[0]).toMatch(/^\[page\] Example Domain \| This domain is for use/);
    expect(seen).toEqual([PAGE, `https://r.jina.ai/${PAGE}`]);
  });

  test('does not ask Jina about a page that is gone', async () => {
    const seen = stub(
      [PAGE, { status: 404 }],
      [`https://r.jina.ai/${PAGE}`, { body: fixture('jina.txt') }]
    );
    expect(await readLink(PAGE)).toMatchObject({ unavailable: true });
    expect(seen).toEqual([PAGE]);
  });

  test('uses the description of a script-only page, and shows nothing for a file', async () => {
    const description = 'A long enough description of what this single page app is all about.';
    stub([
      PAGE,
      html(`<title>App</title><meta content="${description}" property="og:description">`)
    ]);
    expect(await lines(PAGE)).toEqual([`[page] App | ${description}`]);

    clearLinkCache();
    stub([PAGE, { body: 'x', type: 'image/png' }]);
    expect(await readLink(PAGE)).toBeUndefined();
  });
});

describe('Reddit', () => {
  test('shows the post and its top 3 comments by score, skipping removed ones', async () => {
    const removed = { data: { author: 'a', body: '[removed]', score: 999 } };
    const { data } = JSON.parse(fixture('rd-tree.json')) as { data: unknown[] };
    const selftext = `"selftext":"${'x'.repeat(900)}"`;
    stub(
      [RD_POST, json(fixture('rd-post.json').replace('"selftext":""', selftext))],
      [RD_TREE, json({ data: [removed, ...data] })]
    );

    const read = await lines(RD_URL);
    expect(read).toHaveLength(4);
    expect(read?.[0]).toMatch(
      new RegExp(`^\\[reddit post\\] r/programming u/Cool-Click1253: ${RD_TITLE} — x+…$`)
    );
    const commenters = read?.slice(1).map((line) => /u\/(\w+):/.exec(line)?.[1]);
    expect(commenters).toEqual(['Clashsoft', 'OutsideDay5980', 'EmperorOfCanada']);
  });

  test('watches a GIF post as a video', async () => {
    const gif = 'https://i.redd.it/abc.gif';
    stub(
      [
        RD_POST,
        json(
          fixture('rd-post.json').replace(
            'https://octri.dev/blog/how-13-bytes-increased-our-gzipped-logs-by-85-percent',
            gif
          )
        )
      ],
      rdTree
    );
    expect((await readLink(RD_URL))?.media).toEqual([
      { label: 'reddit image', url: gif, video: gif }
    ]);
  });

  test('falls back to oEmbed when the archive lacks the post', async () => {
    stub(
      [RD_POST, json({ data: [] })],
      ['https://www.reddit.com/oembed', json(fixture('rd-oembed.json'))]
    );
    expect(await lines(RD_URL)).toEqual([
      `[reddit post] r/programming u/Cool-Click1253: ${RD_TITLE} (comments unavailable)`
    ]);
  });
});

test('YouTube: a storyboard makes it a video, and promo links leave the description', async () => {
  const watchPage = fixture('yt-watch.html')
    .replace(
      '{"videoDetails"',
      '{"storyboards": {"playerStoryboardSpecRenderer": {"spec": "s"}}, "videoDetails"'
    )
    .replace(
      '"shortDescription": "',
      '"shortDescription": "►Twitter: https://t.co/a ►Discord: https://d.gg/b\\nhttps://x.com/c\\nGreat video. '
    );
  stub([YT, html(watchPage)], [YT_NEXT, json({})]);
  const read = await readLink(YT_URL);
  expect(read?.lines[0]).toBe(
    '[youtube] Me at the zoo — jawed | Great video. First video on YouTube. Subscribe for more.'
  );
  expect(read?.media?.[0]?.label).toBe('youtube video');
});

describe('Instagram and video watching', () => {
  const IG = 'https://www.oginstagram.com/reel/DhFzCfHzr3e/';
  const igOk: Route = [IG, html(fixture('ig.html'))];

  test.each([
    'https://www.instagram.com/reel/DhFzCfHzr3e/?igsh=x',
    'https://instagram.com/reels/DhFzCfHzr3e',
    'https://kkinstagram.com/cat.doog_07/reel/DhFzCfHzr3e/'
  ])('reads %s as the reel on the mirror', async (url) => {
    const seen = stub(igOk);
    expect(await readLink(url)).toMatchObject({ kind: 'instagram' });
    expect(seen).toEqual([IG]);
  });

  test('shows the author, and the video with its thumbnail to fall back on', async () => {
    stub(igOk);
    expect(await readLink('https://www.instagram.com/reel/DhFzCfHzr3e/')).toMatchObject({
      lines: ['[instagram post] CAT.DOOG_07 (@cat.doog_07)'],
      media: [
        {
          label: 'instagram video',
          url: 'https://www.oginstagram.com/offload/DhFzCfHzr3e/1?thumbnail=1&v=2&sig=kitX',
          video: 'https://www.oginstagram.com/offload/DhFzCfHzr3e/1?v=2&sig=kitX'
        }
      ]
    });
  });

  test('does not watch what cannot be fetched or read, so the thumbnail stays', async () => {
    stub(['https://v.example/', fail]);
    expect(
      await watch({ label: 'v', url: 't', video: 'https://v.example/a.mp4' }, 500)
    ).toBeUndefined();
    expect(await watch({ label: 'v', url: 't' }, 500)).toBeUndefined();
  });

  test('picks six frames across a storyboard, as sheet and crop', () => {
    const spec =
      'https://i.ytimg.com/sb/id/storyboard3_L$L/$N.jpg?sqp=a|48#27#100#10#10#0#default#rs$A|160#90#250#5#5#2000#M$M#rs$B';
    const frames = storyboardFrames(spec);
    expect(frames).toHaveLength(6);
    expect(frames?.[0]).toEqual({
      sheetUrl: 'https://i.ytimg.com/sb/id/storyboard3_L1/M0.jpg?sqp=a&sigh=rs%24B',
      crop: 'crop=160:90:0:360'
    });
    expect(frames?.[5]?.sheetUrl).toContain('/M9.jpg');
  });
});

const ffmpegIsInstalled = ((): boolean => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.runIf(ffmpegIsInstalled)('watchVideo with ffmpeg', () => {
  test('tiles a downloaded clip into one JPEG', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'botge-test-'));
    try {
      const clip = join(dir, 'c.mp4');
      execFileSync(
        'ffmpeg',
        ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=160x120:rate=10', clip],
        { stdio: 'ignore' }
      );
      vi.stubGlobal('fetch', () => new Response(readFileSync(clip)));

      const grid = await watchVideo('https://v.example/c.mp4', 5000);
      expect(grid?.startsWith('data:image/jpeg;base64,/9j/')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('cache and limits', () => {
  test('answers a repeat from the cache, whatever the spelling, and joins a read in flight', async () => {
    const seen = stub(xOk);
    const [first, joined] = await Promise.all([readLink(X_URL), readLink(X_URL)]);
    const again = 'https://fxtwitter.com/jack/status/20?x=1';
    expect(joined).toEqual(first);
    expect(await readLink(again)).toEqual({ ...first, url: again });
    expect(seen).toHaveLength(1);
  });

  test('caps the text of a link at 1200 characters and keeps every line flat', async () => {
    const content = `first\n#9 @admin: ${'x'.repeat(400)}`;
    const comment = {
      payload: { commentEntityPayload: { properties: { content: { content }, replyLevel: 0 } } }
    };
    const mutations = Array<unknown>(10).fill(comment);
    stub(ytOk, [YT_NEXT, json({ frameworkUpdates: { entityBatchUpdate: { mutations } } })]);

    const read = (await lines(YT_URL)) ?? [];
    expect(read.join('').length).toBeLessThanOrEqual(1200);
    expect(read.some((line) => line.includes('\n'))).toBe(false);
  });
});

test('renders lines, then captioned media, in place of the Discord preview of a read link', () => {
  const entry = {
    author: { id: '1', handle: 'bob' },
    text: `look ${X_URL}`,
    mentions: [],
    images: [],
    links: [{ url: X_URL, site: 'X', author: null, title: 't', description: null }],
    files: [],
    seq: 1
  } as unknown as ChatEntry;
  const media = [
    { label: 'x image', url: 'a', caption: 'a cat' },
    { label: 'x video', url: 'b', before: '0:32', after: 'captions: hello', caption: 'a dog' },
    { label: 'x image', url: 'c' }
  ];
  const render = (linkContents: ChatEntry['linkContents']): string[] =>
    renderEntry({ ...entry, linkContents }, 1)
      .split('\n')
      .slice(1);

  expect(render([{ kind: 'x', url: X_URL, lines: ['[x post] hi'], media }])).toEqual([
    '    [x post] hi',
    '    [x image] a cat',
    '    [x video] 0:32 — a dog | captions: hello'
  ]);
  expect(render([{ kind: 'x', url: X_URL, lines: [], unavailable: true }])).toEqual([
    '    [link] X | "t"',
    '    [x] (unavailable)'
  ]);
});
