/** One open stream: what is known of its person, and writing to it. */
import { randomUUID } from "node:crypto";
import type { Response } from "express";
import type { BuddyByeReason, BuddyLiveEvent } from "@timesheet/shared";
import { countSlow } from "./health.js";

/** What may wait for a browser that does not read. About 1,000 events: more means it is asleep or its line is gone, and it catches up
 *  when it comes back. The operating system holds some more on top. */
export const MAX_WAITING_BYTES = 64 * 1024;
const LAST_WORDS_MS = 5_000;

export const eventLine = (event: BuddyLiveEvent): string => `data: ${JSON.stringify(event)}\n\n`;

export interface ConnectionPerson {
  userId: string;
  sessionId: string | null;
  /** The whole Authorization header, asked again and again until the token runs out. In memory only. */
  authorization: string;
  tokenEndsAt: number | null;
  presence: boolean;
}

export class Connection {
  readonly id = randomUUID();
  readonly userId: string;
  readonly sessionId: string | null;
  readonly authorization: string;
  readonly tokenEndsAt: number | null;
  presence: boolean;
  open = true;
  /** When the last check that said yes was begun. */
  allowedAt: number;
  /** Checks still to do, as times. */
  checksAt: number[] = [];
  checking = false;
  beatAt = 0;
  /** Nobody has used this browser for a while. Its own word, and only in memory. */
  idle = false;
  readonly view = { chats: new Set<number>(), asked: [] as string[], people: new Set<string>(), stale: false, shown: "|" };

  constructor(
    private readonly orgId: string,
    private readonly res: Response,
    person: ConnectionPerson,
    allowedAt: number
  ) {
    this.userId = person.userId;
    this.sessionId = person.sessionId;
    this.authorization = person.authorization;
    this.tokenEndsAt = person.tokenEndsAt;
    this.presence = person.presence;
    this.allowedAt = allowedAt;
  }

  tell(event: BuddyLiveEvent): void {
    this.write(eventLine(event));
  }

  /** Nothing is held back for a slow browser: past the limit it is cut off, and gets everything by catching up. */
  write(text: string): void {
    if (!this.open) return;
    this.res.write(text);
    if (this.res.writableLength <= MAX_WAITING_BYTES) return;
    countSlow(this.orgId);
    this.open = false;
    this.res.destroy();
  }

  close(reason: BuddyByeReason): void {
    if (!this.open) return;
    this.open = false;
    this.res.end(eventLine({ kind: "bye", reason }));
    setTimeout(() => this.res.destroy(), LAST_WORDS_MS).unref();
  }
}
