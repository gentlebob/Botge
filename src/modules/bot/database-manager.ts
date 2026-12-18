/** @format */

import type { BroadcasterNameAndPersonalEmoteSetsDatabase } from '../../database/broadcaster-name-and-personal-emote-sets-database.ts';
import type { PermittedRoleIdsDatabase } from '../../database/permitted-role-ids-database.ts';
import type { AddedEmotesDatabase } from '../../database/added-emotes-database.ts';
import type { QuotesDatabase } from '../../database/quotes-database.ts';
import type { RepostDatabase } from '../../database/repost-database.ts';
import type { PingsDatabase } from '../../database/pings-database.ts';
import type { UsersDatabase } from '../../database/users-database.ts';
import type { ChatDatabase } from '../../database/chat-database.ts';

export class DatabaseManager {
  readonly #broadcasterNameAndPersonalEmoteSetsDatabase: Readonly<BroadcasterNameAndPersonalEmoteSetsDatabase>;
  readonly #permittedRoleIdsDatabase: Readonly<PermittedRoleIdsDatabase>;
  readonly #addedEmotesDatabase: Readonly<AddedEmotesDatabase>;
  readonly #quoteDatabase: Readonly<QuotesDatabase>;
  readonly #repostDatabase: Readonly<RepostDatabase>;
  readonly #pingsDatabase: Readonly<PingsDatabase>;
  readonly #usersDatabase: Readonly<UsersDatabase>;
  readonly #chatDatabase: Readonly<ChatDatabase> | undefined;

  public constructor(
    broadcasterNameAndPersonalEmoteSetsDatabase: Readonly<BroadcasterNameAndPersonalEmoteSetsDatabase>,
    permittedRoleIdsDatabase: Readonly<PermittedRoleIdsDatabase>,
    addedEmotesDatabase: Readonly<AddedEmotesDatabase>,
    quoteDatabase: Readonly<QuotesDatabase>,
    repostDatabase: Readonly<RepostDatabase>,
    pingsDatabase: Readonly<PingsDatabase>,
    usersDatabase: Readonly<UsersDatabase>,
    chatDatabase: Readonly<ChatDatabase> | undefined
  ) {
    this.#broadcasterNameAndPersonalEmoteSetsDatabase = broadcasterNameAndPersonalEmoteSetsDatabase;
    this.#permittedRoleIdsDatabase = permittedRoleIdsDatabase;
    this.#addedEmotesDatabase = addedEmotesDatabase;
    this.#quoteDatabase = quoteDatabase;
    this.#repostDatabase = repostDatabase;
    this.#pingsDatabase = pingsDatabase;
    this.#usersDatabase = usersDatabase;
    this.#chatDatabase = chatDatabase;
  }

  public get broadcasterNameAndPersonalEmoteSetsDatabase(): Readonly<BroadcasterNameAndPersonalEmoteSetsDatabase> {
    return this.#broadcasterNameAndPersonalEmoteSetsDatabase;
  }
  public get permittedRoleIdsDatabase(): Readonly<PermittedRoleIdsDatabase> {
    return this.#permittedRoleIdsDatabase;
  }
  public get addedEmotesDatabase(): Readonly<AddedEmotesDatabase> {
    return this.#addedEmotesDatabase;
  }
  public get quoteDatabase(): Readonly<QuotesDatabase> {
    return this.#quoteDatabase;
  }
  public get repostDatabase(): Readonly<RepostDatabase> {
    return this.#repostDatabase;
  }
  public get pingsDatabase(): Readonly<PingsDatabase> {
    return this.#pingsDatabase;
  }
  public get usersDatabase(): Readonly<UsersDatabase> {
    return this.#usersDatabase;
  }
  // Undefined when chat is disabled.
  public get chatDatabase(): Readonly<ChatDatabase> | undefined {
    return this.#chatDatabase;
  }

  public closeDatabases(): void {
    this.#broadcasterNameAndPersonalEmoteSetsDatabase.close();
    this.#permittedRoleIdsDatabase.close();
    this.#addedEmotesDatabase.close();
    this.#quoteDatabase.close();
    this.#repostDatabase.close();
    this.#pingsDatabase.close();
    this.#usersDatabase.close();
    this.#chatDatabase?.close();
  }
}
