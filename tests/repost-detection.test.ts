/** @format */

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { compileRepostSites, getLinkKey } from 'src/modules/repost-detection/link-key.ts';
import { RepostDatabase } from 'src/database/repost-database.ts';
import type { BotgeConfig, RepostEntry } from 'src/types.ts';

const exampleConfig = JSON.parse(readFileSync('botge.example.config.json', 'utf8')) as BotgeConfig;
const { repostDetection } = exampleConfig;
if (repostDetection?.enabled !== true)
  throw new Error('Example config should enable repostDetection.');
const sites = compileRepostSites(repostDetection.sites);

describe('getLinkKey', () => {
  const videoId = 'dQw4w9WgXcQ';

  test.each([
    `https://www.youtube.com/watch?v=${videoId}`,
    `https://www.youtube.com/watch?v=${videoId}&t=42s`,
    `https://youtube.com/watch?si=abc&v=${videoId}`,
    `https://m.youtube.com/watch?v=${videoId}`,
    `https://youtu.be/${videoId}`,
    `https://youtu.be/${videoId}?si=tracking123`,
    `https://www.youtube.com/shorts/${videoId}`,
    `https://www.youtube.com/shorts/${videoId}?feature=share`,
    `https://www.youtube.com/live/${videoId}`,
    `https://youtube.com/live/${videoId}?si=abc`,
    `  https://youtu.be/${videoId}  `,
    `<https://youtu.be/${videoId}>`
  ])('youtube: %s', (content) => {
    expect(getLinkKey(content, sites)).toBe(`youtube:${videoId}`);
  });

  const statusId = '2130150379124068744';

  test.each([
    `https://x.com/kissmeow6/status/${statusId}`,
    `https://fixupx.com/kissmeow6/status/${statusId}`,
    `https://girlcockx.com/kissmeow6/status/${statusId}`,
    `https://twitter.com/kissmeow6/status/${statusId}`,
    `https://x.com/kissmeow6/status/${statusId}?s=20`,
    `https://x.com/kissmeow6/status/${statusId}/video/1`,
    `https://fixupx.com/someoneelse/status/${statusId}/photo/2?t=abc`
  ])('x: %s', (content) => {
    expect(getLinkKey(content, sites)).toBe(`x:${statusId}`);
  });

  const postId = '1abc2de';

  test.each([
    `https://www.reddit.com/r/pathofexile/comments/${postId}/some_title/`,
    `https://reddit.com/r/pathofexile/comments/${postId}`,
    `https://old.reddit.com/r/pathofexile/comments/${postId}/some_title/?utm_source=share`,
    `https://www.reddit.com/r/pathofexile/comments/${postId}/some_title/kx9z0ab/`,
    `https://www.reddit.com/comments/${postId}`,
    `https://www.reddit.com/user/someone/comments/${postId}/title/`,
    `https://www.reddit.com/gallery/${postId}`,
    `https://www.rxddit.com/r/pathofexile/comments/${postId}/some_title/`,
    `https://redd.it/${postId}`
  ])('reddit: %s', (content) => {
    expect(getLinkKey(content, sites)).toBe(`reddit:${postId}`);
  });

  test('reddit share links only match the same share link', () => {
    const share = 'https://www.reddit.com/r/pathofexile/s/AbC123xYz';
    expect(getLinkKey(share, sites)).toBe('reddit:AbC123xYz');
    expect(getLinkKey(`${share}?utm=1`, sites)).toBe('reddit:AbC123xYz');
  });

  test.each([
    'https://www.pathofexile.com/forum/view-thread/4011278',
    'https://pathofexile.com/forum/view-thread/4011278/page/2',
    'https://www.pathofexile.com/forum/view-thread/4011278?foo=bar#p123'
  ])('pathofexile: %s', (content) => {
    expect(getLinkKey(content, sites)).toBe('pathofexile:4011278');
  });

  test.each([
    'https://pathofexile2.com/community/post/55',
    'https://www.pathofexile2.com/community/post/55?lang=en',
    'https://pathofexile2.com/community/post/55/'
  ])('pathofexile2: %s', (content) => {
    expect(getLinkKey(content, sites)).toBe('pathofexile2:55');
  });

  test('youtube live link from a stream', () => {
    expect(getLinkKey('https://www.youtube.com/live/mAy14T2-10U', sites)).toBe(
      getLinkKey('https://youtu.be/mAy14T2-10U', sites)
    );
  });

  test('youtube IDs are not assumed to be 11 characters', () => {
    expect(getLinkKey('https://youtu.be/abcdefghijkl', sites)).toBe('youtube:abcdefghijkl');
  });

  test.each([
    'https://www.pathofexile.com/forum/view-post/26919785',
    'https://pathofexile.com/forum/view-post/26919785?foo=bar#p1'
  ])('pathofexile-post: %s', (content) => {
    expect(getLinkKey(content, sites)).toBe('pathofexile-post:26919785');
  });

  test('a pathofexile post and thread with the same number are different links', () => {
    expect(getLinkKey('https://www.pathofexile.com/forum/view-post/4011278', sites)).not.toBe(
      getLinkKey('https://www.pathofexile.com/forum/view-thread/4011278', sites)
    );
  });

  test('pathofexile and pathofexile2 are different sites', () => {
    expect(getLinkKey('https://www.pathofexile.com/forum/view-thread/55', sites)).not.toBe(
      getLinkKey('https://pathofexile2.com/community/post/55', sites)
    );
  });

  test.each([
    `look at this https://youtu.be/${videoId}`,
    `https://youtu.be/${videoId} lol`,
    `lmao https://youtu.be/${videoId}.`,
    `(https://youtu.be/${videoId})`,
    `[this](https://youtu.be/${videoId}) is great`,
    `||https://youtu.be/${videoId}||`,
    `**https://youtu.be/${videoId}**, no?`,
    `see <https://youtu.be/${videoId}> and https://example.com/other`,
    `https://youtu.be/${videoId} https://www.youtube.com/watch?v=${videoId}&t=1`,
    `same link twice https://youtu.be/${videoId} https://youtu.be/${videoId}`
  ])('youtube link in text: %s', (content) => {
    expect(getLinkKey(content, sites)).toBe(`youtube:${videoId}`);
  });

  test.each([
    `https://youtu.be/${videoId} https://youtu.be/aaaaaaaaaaa`,
    `https://youtu.be/${videoId} and https://x.com/kissmeow6/status/2130150379124068744`,
    'https://example.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/channel/UCuAXFkgsw1L7xaCfnd5JJOw',
    'https://x.com/kissmeow6',
    'https://notx.com/kissmeow6/status/2130150379124068744',
    'https://x.com/kissmeow6/status/2130150379124068744abc',
    'https://www.reddit.com/r/pathofexile/',
    'https://www.reddit.com/r/pathofexile/wiki/index',
    'https://www.pathofexile.com/forum/view-forum/patch-notes',
    'https://www.pathofexile.com/forum/view-thread/4011278abc',
    'https://pathofexile2.com/community',
    'https://notpathofexile2.com/community/post/55',
    'just text'
  ])('ignored: %s', (content) => {
    expect(getLinkKey(content, sites)).toBeUndefined();
  });

  test('pattern without id group is rejected', () => {
    expect(() =>
      compileRepostSites([{ name: 'bad', patterns: ['^https://a\\.com/(\\d+)'] }])
    ).toThrow();
  });
});

describe('RepostDatabase', () => {
  const HOUR = 3_600_000;
  const entry = (messageId: string, postedAt: number): RepostEntry => ({
    messageId,
    url: `https://discord.com/channels/1/2/${messageId}`,
    authorName: 'someone',
    postedAt
  });

  test('finds the earliest post within the window', () => {
    const tracker = new RepostDatabase(':memory:', 24 * HOUR);
    tracker.track('k', entry('a', 0));
    tracker.track('k', entry('b', HOUR));

    expect(tracker.findOriginal('k', 2 * HOUR)?.messageId).toBe('a');
    expect(tracker.findOriginal('other', 2 * HOUR)).toBeUndefined();
  });

  test('expired posts are ignored and pruned', () => {
    const tracker = new RepostDatabase(':memory:', 24 * HOUR);
    tracker.track('k', entry('a', 0));
    tracker.track('k', entry('b', 10 * HOUR));

    expect(tracker.findOriginal('k', 25 * HOUR)?.messageId).toBe('b');
    expect(tracker.findOriginal('k', 35 * HOUR)).toBeUndefined();
    tracker.prune(35 * HOUR);
    expect(tracker.size).toBe(0);
  });

  test('prune drops expired posts everywhere', () => {
    const tracker = new RepostDatabase(':memory:', 24 * HOUR);
    tracker.track('k1', entry('a', 0));
    tracker.track('k2', entry('b', 20 * HOUR));
    tracker.prune(30 * HOUR);

    expect(tracker.keyOf('a')).toBeUndefined();
    expect(tracker.keyOf('b')).toBe('k2');
  });

  test('deleted original falls back to the next post', () => {
    const tracker = new RepostDatabase(':memory:', 24 * HOUR);
    tracker.track('k', entry('a', 0));
    tracker.track('k', entry('b', HOUR));
    tracker.untrack('a');

    expect(tracker.findOriginal('k', 2 * HOUR)?.messageId).toBe('b');
    tracker.untrack('b');
    expect(tracker.findOriginal('k', 2 * HOUR)).toBeUndefined();
  });

  test('re-tracking a message moves it and keeps time order', () => {
    const tracker = new RepostDatabase(':memory:', 24 * HOUR);
    tracker.track('k1', entry('a', 0));
    tracker.track('k2', entry('b', 5 * HOUR));
    // 'a' edited to the link in k2; it was posted earlier, so it becomes the original
    tracker.track('k2', entry('a', 0));

    expect(tracker.keyOf('a')).toBe('k2');
    expect(tracker.findOriginal('k1', HOUR)).toBeUndefined();
    expect(tracker.findOriginal('k2', 6 * HOUR)?.messageId).toBe('a');
  });

  test('survives reopening the database file', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'botge-repost-')), 'repostDetection.sqlite');
    const before = new RepostDatabase(path, 24 * HOUR);
    before.track('k', entry('a', 0));
    before.close();

    const after = new RepostDatabase(path, 24 * HOUR);
    expect(after.findOriginal('k', HOUR)).toEqual(entry('a', 0));
    after.close();
  });

  test('repost counts are per guild and user, and are never pruned', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'botge-repost-')), 'repostDetection.sqlite');
    const before = new RepostDatabase(path, 24 * HOUR);
    expect(before.incrementRepostCount('g1', 'u1')).toBe(1);
    expect(before.incrementRepostCount('g1', 'u1')).toBe(2);
    expect(before.incrementRepostCount('g1', 'u2')).toBe(1);
    expect(before.incrementRepostCount('g2', 'u1')).toBe(1);
    before.prune(1000 * HOUR);
    before.close();

    const after = new RepostDatabase(path, 24 * HOUR);
    expect(after.incrementRepostCount('g1', 'u1')).toBe(3);
    after.close();
  });
});
