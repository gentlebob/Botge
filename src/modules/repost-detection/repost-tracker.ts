/** @format */

export type RepostEntry = {
  readonly messageId: string;
  readonly url: string;
  readonly authorName: string;
  readonly postedAt: number;
};

/**
 * In-memory record of recent link posts, keyed by scope key (where + which
 * link). Entries older than the window are dropped lazily on lookup and by
 * prune().
 */
export class RepostTracker {
  readonly #windowMs: number;
  // scope key → entries, oldest first
  readonly #entries = new Map<string, RepostEntry[]>();
  // message ID → scope key, to find a message's entry on edit/delete
  readonly #keyByMessageId = new Map<string, string>();

  public constructor(windowMs: number) {
    this.#windowMs = windowMs;
  }

  public get size(): number {
    return this.#keyByMessageId.size;
  }

  /** The scope key a message is tracked under, if any. */
  public keyOf(messageId: string): string | undefined {
    return this.#keyByMessageId.get(messageId);
  }

  /** The oldest post of this link still within the window. */
  public findOriginal(scopeKey: string, now: number): RepostEntry | undefined {
    const entries = this.#entries.get(scopeKey);
    if (entries === undefined) return undefined;

    this.#dropExpired(scopeKey, entries, now);
    return entries[0];
  }

  /** Track a post. A message already tracked under another key is moved. */
  public track(scopeKey: string, entry: RepostEntry): void {
    this.untrack(entry.messageId);

    const entries = this.#entries.get(scopeKey) ?? [];
    // Usually appended; an edited older message may need to go earlier.
    const index = entries.findIndex((entry_) => entry_.postedAt > entry.postedAt);
    entries.splice(index === -1 ? entries.length : index, 0, entry);

    this.#entries.set(scopeKey, entries);
    this.#keyByMessageId.set(entry.messageId, scopeKey);
  }

  /** Forget a message, e.g. because it was deleted or edited. */
  public untrack(messageId: string): void {
    const scopeKey = this.#keyByMessageId.get(messageId);
    if (scopeKey === undefined) return;
    this.#keyByMessageId.delete(messageId);

    const entries = this.#entries.get(scopeKey);
    if (entries === undefined) return;

    const index = entries.findIndex((entry) => entry.messageId === messageId);
    if (index !== -1) entries.splice(index, 1);
    if (entries.length === 0) this.#entries.delete(scopeKey);
  }

  /** Drop every expired entry. */
  public prune(now: number): void {
    for (const [scopeKey, entries] of [...this.#entries]) this.#dropExpired(scopeKey, entries, now);
  }

  #dropExpired(scopeKey: string, entries: RepostEntry[], now: number): void {
    let drop = 0;
    while (drop < entries.length && now - entries[drop].postedAt > this.#windowMs) {
      this.#keyByMessageId.delete(entries[drop].messageId);
      drop++;
    }
    entries.splice(0, drop);
    if (entries.length === 0) this.#entries.delete(scopeKey);
  }
}
