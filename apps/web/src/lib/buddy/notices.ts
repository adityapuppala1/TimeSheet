/**
 * WHAT: the short notice for a direct message or a mention (packages/shared/src/buddy-notices.ts). Every open window of a person
 * hears of the message; ONE of them may speak. The window in use goes first and takes a browser lock named after the message, so
 * the others find it taken. When that window is reading the chat, it takes the lock and says nothing. A hidden window says nothing.
 */
import type { BuddyNotice, BuddyNoticeAnswer } from "@timesheet/shared";

export interface NoticeLocks {
  request(name: string, options: { ifAvailable: boolean }, callback: (lock: unknown) => Promise<void>): Promise<unknown>;
}

/** How long a window that is visible but not in use waits, so that the one in use comes first. */
export const NOTICE_WAIT_MS = 200;
/** How long the lock is kept, so that a slow window can't say it a second time. */
export const NOTICE_HOLD_MS = 8000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function considerNotice(options: {
  meId: string;
  chatId: number;
  seq: number;
  reading: () => boolean;
  fetch: (chatId: number, seq: number) => Promise<BuddyNoticeAnswer>;
  show: (notice: BuddyNotice) => void;
  locks?: NoticeLocks;
  holdMs?: number;
}): Promise<void> {
  const { meId, chatId, seq, reading, show, locks, holdMs = NOTICE_HOLD_MS } = options;
  if (document.visibilityState === "hidden") return;
  const inUse = document.hasFocus();
  // Without Web Locks the windows can't agree, so only the one in use speaks.
  if (!locks && !inUse) return;
  if (!inUse) await wait(NOTICE_WAIT_MS);
  const speak = async () => {
    if (reading()) return;
    const answer = await options.fetch(chatId, seq).catch(() => null);
    // Opened meanwhile: there is nothing to tell.
    if (answer?.notice && !reading()) show(answer.notice);
  };
  if (!locks) return speak();
  await locks.request(`buddy-notice:${meId}:${chatId}:${seq}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    await speak();
    await wait(holdMs);
  });
}

/** "Asha sent you a message", "Asha mentioned you in Launch". */
export function noticeTitle({ why, sender, chatName }: BuddyNotice): string {
  if (why === "DIRECT") return `${sender.name} sent you a message`;
  const where = chatName ? ` in ${chatName}` : "";
  return `${sender.name} mentioned you${where}`;
}
