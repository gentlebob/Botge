/** @format */

import { PermissionFlagsBits, type Guild, type Message } from 'discord.js';

import type { ChatDatabase } from '../../database/chat-database.ts';
import type { ChatPrompt } from '../../api/chat.ts';
import type { ImageCaptioner } from '../../api/image-captioner.ts';
import {
  renderHistory,
  renderParticipants,
  type ChatEntry,
  type ChatEntryDraft,
  type ChatImage
} from './chat-entry.ts';
import { ChatHistory, type HistoryWatermarks } from './chat-history.ts';
import { LinkMemory, renderShared, type LinkMemoryOptions, type Pause } from './link-memory.ts';
import { LEADERBOARD_SIZE, tagLeaderboard } from './tag-leaderboard.ts';
import type { LinkContent } from '../link-reader/link-reader.ts';
import { VIDEO_PROMPT, watch } from '../link-reader/video.ts';
import { logError } from '../../utils/public/log-error.ts';
import { draftFromMessage, embeddableUrls, embedCount, expectedEmbedCount, imageCacheKey } from './message-to-entry.ts';

export type ChatServiceOptions = {
  readonly watermarks: () => HistoryWatermarks;
  // How long a message with links waits for Discord to embed them.
  readonly linkPreviewWaitMs: number;
  // How long a message with images waits for their captions. Late captions
  // are filled in once they arrive.
  readonly captionWaitMs: number;
  readonly maxImagesPerMessage: number;
  // Undefined when link reading is off. A message waits up to `waitMs` for what its links say.
  readonly linkReading?:
    | { readonly read: (url: string) => Promise<LinkContent | undefined>; readonly waitMs: number }
    | undefined;
  // Undefined when link memory is off.
  readonly linkMemory?: LinkMemoryOptions | undefined;
  readonly roast?: ((userId: string, channelId: string, history: string) => Promise<string>) | undefined;
};

const MAX_LINKS_PER_MESSAGE = 3;
const LEADERBOARD_CHANCE = 0.05;
const LEADERBOARD_COOLDOWN_MESSAGES = 100;
const ROAST_MESSAGES = 60;
const MIN_CROWN_TAGS = 10;

// The fields of an entry that come from the message itself, and change when it's edited.
type MessageContent = Pick<ChatEntryDraft, 'text' | 'mentions' | 'images' | 'links' | 'files'>;

function contentOf(entry: MessageContent): string {
  const { text, mentions, images, links, files } = entry;
  return JSON.stringify({ text, mentions, images, links, files });
}

// Whether the link sits inside a ||spoiler||.
const isSpoilered = (text: string, url: string): boolean =>
  (text.match(/\|\|.+?\|\|/gs) ?? []).some((spoiler) => spoiler.includes(url));

// Rendering needs only the labels and captions, not the long sources a video was watched from.
function withoutWatchSources(content: LinkContent): LinkContent {
  return content.media === undefined
    ? content
    : {
        ...content,
        media: content.media.map(({ video: _video, storyboard: _storyboard, ...rest }) => rest)
      };
}

async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined = undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      resolve(fallback);
    }, ms);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Turns the messages of active chat channels into history entries, and the
 * history into prompt text.
 *
 * A message is added to its channel's history once Discord has embedded its
 * links and its images are captioned, or the waits for those ran out.
 * Messages still go in in the order they were posted: each waits in parallel,
 * then queues behind the ones before it. Whatever arrives later (a slow
 * caption, an embed, an edit) updates the stored entry.
 */
export class ChatService {
  readonly #history: ChatHistory;
  readonly #database: Readonly<ChatDatabase>;
  readonly #captioner: Readonly<ImageCaptioner> | undefined;
  readonly #options: ChatServiceOptions;
  readonly #linkMemory: LinkMemory | undefined;
  // Judging a link runs after the message is added, so it never delays a reply.
  readonly #background = new Set<Promise<void>>();

  // channel ID → the last append queued in that channel
  readonly #queues = new Map<string, Promise<unknown>>();
  // message ID → called on each update of a message still waiting for its embeds
  readonly #embedWaiters = new Map<string, (message: Readonly<Message>) => void>();
  // `${guildId}:${userId}` → last seen server nickname
  readonly #nicknames = new Map<string, string>();
  readonly #leaderboardShownAt = new Map<string, number>();
  readonly #roasts = new Map<string, { readonly key: string; readonly text: Promise<string | undefined> }>();

  public constructor(
    database: Readonly<ChatDatabase>,
    captioner: Readonly<ImageCaptioner> | undefined,
    options: ChatServiceOptions
  ) {
    this.#database = database;
    this.#captioner = captioner;
    this.#options = options;
    this.#history = new ChatHistory(database, options.watermarks);
    this.#linkMemory = options.linkMemory === undefined ? undefined : new LinkMemory(database, options.linkMemory);

    for (const { guildId, userId, nickname } of database.loadNicknames())
      this.#nicknames.set(`${guildId}:${userId}`, nickname);
  }

  public historySize(channelId: string): number {
    return this.#history.size(channelId);
  }

  /** The bot's own last `limit` messages in a channel, oldest first. */
  public recentOwnMessages(channelId: string, selfId: string, limit: number): readonly string[] {
    return this.#history
      .entries(channelId)
      .filter((entry) => entry.author.id === selfId)
      .slice(-limit)
      .map((entry) => entry.text);
  }

  /**
   * Add a message to its channel's history.
   *
   * @param waitForLinkPreviews - False for the bot's own messages, which are
   *   added right away.
   * @returns The stored entry.
   */
  public async ingest(message: Readonly<Message>, waitForLinkPreviews = true): Promise<ChatEntry> {
    const { channelId } = message;
    this.#rememberNicknames(message);

    // Started before queueing, so it runs while earlier messages still wait.
    const prepared = this.#prepare(message, waitForLinkPreviews);
    const entry = await this.#enqueue(channelId, async () =>
      this.#history.append(channelId, this.#withCachedCaptions(await prepared))
    );

    // Embeds or edits may have come in while the message waited in the queue.
    this.refresh(message);
    // Administrators pass has() too.
    const moderator = message.member?.permissions.has(PermissionFlagsBits.ManageMessages) === true;
    this.#remember(message.guildId, channelId, entry, moderator);
    return entry;
  }

  /** Resolves once the background work of the messages added so far is done. */
  public async idle(): Promise<void> {
    await Promise.all(this.#background);
  }

  /** Note that the memories `ids` went into a reply that was sent in the channel. */
  public markMentioned(channelId: string, ids: readonly number[]): void {
    this.#linkMemory?.mentioned(channelId, ids, this.#history.entries(channelId).at(-1)?.seq ?? 0);
  }

  public countTag(guildId: string, userId: string): string | undefined {
    const before = this.#database.topTaggers(guildId, 1).at(0);
    this.#database.countTag(guildId, userId);
    const [after] = this.#database.topTaggers(guildId, 1);
    return before === undefined || before.userId === after.userId || after.count < MIN_CROWN_TAGS
      ? undefined
      : before.userId;
  }

  public leaderboardDue(channelId: string, newLeader = false): boolean {
    const seq = this.#history.entries(channelId).at(-1)?.seq ?? 0;
    const shownAt = this.#leaderboardShownAt.get(channelId) ?? -Infinity;
    if (seq - shownAt < LEADERBOARD_COOLDOWN_MESSAGES) return false;
    if (!newLeader && Math.random() >= LEADERBOARD_CHANCE) return false;

    this.#leaderboardShownAt.set(channelId, seq);
    return true;
  }

  public async tagLeaderboard(guildId: string, channelIds: readonly string[]): Promise<string> {
    const top = this.#database.topTaggers(guildId, LEADERBOARD_SIZE);
    return tagLeaderboard(top, top.length === 0 ? undefined : await this.#roast(guildId, channelIds, top[0]));
  }

  public linkMemoryPauses(channelId: string): ReadonlyMap<number, Pause> {
    return this.#linkMemory?.pauses(channelId) ?? new Map();
  }

  /**
   * Bring a message's entry up to date after Discord updated the message: an
   * embed was generated for a link, or the message was edited.
   */
  public refresh(message: Readonly<Message>): void {
    const waiter = this.#embedWaiters.get(message.id);
    if (waiter !== undefined) {
      waiter(message);
      return;
    }

    const { channelId } = message;
    const updated = this.#history.update(channelId, message.id, (entry) => {
      const fresh = draftFromMessage(message, this.#options.maxImagesPerMessage);
      const images = fresh.images.map((image) => ({
        ...image,
        caption:
          entry.images.find((old) => old.key === image.key)?.caption ?? this.#captioner?.cached(image.key) ?? null
      }));
      const content: MessageContent = { ...fresh, images };
      if (contentOf(content) === contentOf(entry)) return entry;

      // An edit that changed the text may have dropped or swapped the link that was read.
      const { linkContents, ...rest } = entry;
      const kept = fresh.text === entry.text && linkContents !== undefined ? { linkContents } : {};
      return { ...rest, ...kept, ...content };
    });
    if (updated === undefined) return;

    for (const image of updated.images) void this.#captionInBackground(channelId, message, image);
  }

  /**
   * The prompt text of a channel: its rendered history, and the name to call
   * each person in it by.
   *
   * Also the earlier shared links that fit the talk, and their memory IDs.
   *
   * @param self - The bot's own user ID and the name it goes by.
   */
  public prompt(
    channelId: string,
    guild: Readonly<Guild> | null,
    self: { readonly id: string; readonly name: string },
    pick = (all: readonly ChatEntry[]): readonly ChatEntry[] => all
  ): ChatPrompt & { readonly sharedIds: readonly number[] } {
    const entries = pick(this.#history.entries(channelId));
    const history = renderHistory(entries);
    const memories = guild === null ? [] : (this.#linkMemory?.recall(guild.id, channelId, entries, history) ?? []);

    return {
      history,
      participants: renderParticipants(entries, (userId) =>
        userId === self.id ? `${self.name} (you)` : this.#nickname(guild, userId)
      ),
      shared: renderShared(memories),
      sharedIds: memories.map(({ id }) => id)
    };
  }

  async #roast(
    guildId: string,
    channelIds: readonly string[],
    { userId, count }: { readonly userId: string; readonly count: number }
  ): Promise<string | undefined> {
    const key = `${userId}:${count}`;
    const known = this.#roasts.get(guildId);
    if (known?.key === key) return known.text;

    const entries = channelIds
      .flatMap((id) => this.#history.entries(id))
      .filter(({ author }) => author.id === userId)
      .slice(-ROAST_MESSAGES);
    if (this.#options.roast === undefined || entries.length === 0) return undefined;

    const text = this.#options.roast(userId, channelIds[0], renderHistory(entries)).catch((error: unknown) => {
      logError(error, 'Roasting the top tagger failed:');
      this.#roasts.delete(guildId);
      return undefined;
    });
    this.#roasts.set(guildId, { key, text });
    return text;
  }

  #remember(guildId: string | null, channelId: string, entry: ChatEntry, moderator: boolean): void {
    if (this.#linkMemory === undefined || guildId === null) return;

    const task: Promise<void> = this.#linkMemory
      .consider({ guildId, channelId, entry, moderator, history: this.#history.entries(channelId) })
      .catch((error: unknown) => {
        logError(error, 'Remembering a shared link failed:');
      })
      .finally(() => {
        this.#background.delete(task);
      });
    this.#background.add(task);
  }

  async #enqueue<T>(channelId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(channelId) ?? Promise.resolve();
    const result = previous.then(task);
    this.#queues.set(
      channelId,
      result.catch(() => undefined)
    );
    return result;
  }

  async #prepare(message: Readonly<Message>, waitForLinkPreviews: boolean): Promise<ChatEntryDraft> {
    // Link reading needs only the message text, so it runs while the embeds are awaited.
    const posted = draftFromMessage(message, this.#options.maxImagesPerMessage);
    const reading = waitForLinkPreviews ? this.#readLinks(posted.text, message.author.id) : undefined;
    const started = new Map(
      posted.images.map((image) => [image.key, this.#captionInBackground(message.channelId, message, image)])
    );
    if (waitForLinkPreviews) await this.#waitForEmbeds(message);

    const draft = draftFromMessage(message, this.#options.maxImagesPerMessage);
    const [images, linkContents] = await Promise.all([
      Promise.all(
        draft.images.map(async (image) => {
          const caption = started.get(image.key) ?? this.#captionInBackground(message.channelId, message, image);
          return caption === undefined
            ? image
            : { ...image, caption: await withTimeout(caption, this.#options.captionWaitMs, null) };
        })
      ),
      // The bot's own messages are added right away, so their links are not read.
      reading ?? []
    ]);

    return { ...draft, images, ...(linkContents.length > 0 ? { linkContents } : {}) };
  }

  // Each link gets the one `waitMs` budget for reading it and captioning its images.
  async #readLinks(text: string, userId: string): Promise<readonly LinkContent[]> {
    const reading = this.#options.linkReading;
    if (reading === undefined) return [];

    const deadline = Date.now() + reading.waitMs;
    // Watching costs a download and a model call, so a message gets one video.
    const watching = { taken: false };
    const urls = embeddableUrls(text).slice(0, MAX_LINKS_PER_MESSAGE);
    const contents = await Promise.all(
      urls.map(async (url) => {
        const content = await withTimeout(reading.read(url), reading.waitMs, undefined);
        return content === undefined || isSpoilered(text, url)
          ? content
          : this.#captionMedia(content, userId, deadline, watching);
      })
    );
    return contents.filter((content) => content !== undefined).map(withoutWatchSources);
  }

  // Images a link shows, and the frames of its videos. A caption that is late or fails leaves
  // the link's own text as it was.
  async #captionMedia(
    content: LinkContent,
    userId: string,
    deadline: number,
    watching: { taken: boolean }
  ): Promise<LinkContent> {
    const captioner = this.#captioner;
    if (captioner === undefined || content.media === undefined) return content;

    const media = await Promise.all(
      content.media.map(async (item) => {
        const left = (): number => Math.max(0, deadline - Date.now());
        const key = `watched:${item.video ?? item.url}`;
        const watchable = (item.video ?? item.storyboard) !== undefined;
        const seen = watchable ? captioner.cached(key) : undefined;
        if (seen !== undefined) return { ...item, caption: seen };

        const canWatch = !watching.taken && watchable;
        watching.taken ||= canWatch;
        const grid = canWatch ? await withTimeout(watch(item, left()), left(), undefined) : undefined;
        const caption = await withTimeout(
          grid === undefined
            ? captioner.caption({ key: imageCacheKey(item.url), url: item.url }, userId)
            : captioner.caption({ key, url: grid, prompt: VIDEO_PROMPT }, userId),
          left(),
          null
        );
        return caption === null ? item : { ...item, caption };
      })
    );
    return { ...content, media };
  }

  /**
   * Discord sends a message first and its link embeds in an update shortly
   * after (unless it already had them). Resolves once there's an embed per
   * link, or the wait runs out.
   */
  async #waitForEmbeds(message: Readonly<Message>): Promise<void> {
    const expected = expectedEmbedCount(message);
    if (embedCount(message) >= expected) return;

    await new Promise<void>((resolve) => {
      let timer: NodeJS.Timeout | undefined = undefined;
      const done = (): void => {
        clearTimeout(timer);
        this.#embedWaiters.delete(message.id);
        resolve();
      };
      timer = setTimeout(done, this.#options.linkPreviewWaitMs);

      this.#embedWaiters.set(message.id, (updated) => {
        if (embedCount(updated) >= expected) done();
      });
    });
  }

  /**
   * Start captioning an image; once done, the caption is also written into
   * the message's entry if it's in the history by then. Returns undefined
   * when there's nothing to caption.
   */
  #captionInBackground(
    channelId: string,
    message: Readonly<Message>,
    image: ChatImage
  ): Promise<string | null> | undefined {
    if (this.#captioner === undefined || image.caption !== null || image.spoiler) return undefined;

    const caption = this.#captioner.caption(image, message.author.id);
    void caption.then((text) => {
      if (text !== null) this.#setCaption(channelId, message.id, image.key, text);
    });
    return caption;
  }

  #setCaption(channelId: string, messageId: string, key: string, caption: string): void {
    this.#history.update(channelId, messageId, (entry) =>
      entry.images.some((image) => image.key === key && image.caption === null)
        ? {
            ...entry,
            images: entry.images.map((image) => (image.key === key ? { ...image, caption } : image))
          }
        : entry
    );
  }

  // A caption may have landed in the cache after the wait for it ran out.
  #withCachedCaptions(draft: ChatEntryDraft): ChatEntryDraft {
    const captioner = this.#captioner;
    if (captioner === undefined) return draft;

    return {
      ...draft,
      images: draft.images.map((image) =>
        image.caption !== null || image.spoiler ? image : { ...image, caption: captioner.cached(image.key) ?? null }
      )
    };
  }

  #rememberNicknames(message: Readonly<Message>): void {
    const { guildId, member, mentions } = message;
    if (guildId === null) return;

    const members = [...(member !== null ? [member] : []), ...(mentions.members?.values() ?? [])];
    for (const { id, displayName } of members) {
      const key = `${guildId}:${id}`;
      if (this.#nicknames.get(key) === displayName) continue;

      this.#nicknames.set(key, displayName);
      this.#database.setNickname(guildId, id, displayName);
    }
  }

  #nickname(guild: Readonly<Guild> | null, userId: string): string | undefined {
    if (guild === null) return undefined;

    return guild.members.cache.get(userId)?.displayName ?? this.#nicknames.get(`${guild.id}:${userId}`);
  }
}
