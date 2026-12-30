/** The keys and sealed texts of one chat: its key, its name and description, messages and drafts. */
import type { BuddySystemNote } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { BuddyKey, buddyMessageItem, buddySearchCode, buddySearchCodes, openBuddyText, openChatKey, openFileKey, sealBuddyText, sealChatKey, sealFileKey } from "../../utils/buddy-crypto.js";
import type { BuddyCaller } from "./gate.js";
import { isWrongKeys } from "./workspace-key.js";
import { blob } from "./tx.js";

export type KeyHolder = Pick<BuddyCaller, "orgId" | "workspaceKey">;

export interface ChatCipher {
  seal: (text: string, item: string, field: string) => Uint8Array<ArrayBuffer>;
  open: (stored: Uint8Array, item: string, field: string) => string;
  /** null when it does not open: one damaged text must not close the whole chat. A real fault still stops the request. */
  tryOpen: (stored: Uint8Array | null, item: string, field: string) => string | null;
  /** The key of a file of this chat, wrapped and opened. */
  sealFile: (key: BuddyKey, fileId: string) => string;
  openFile: (wrapped: string, fileId: string) => BuddyKey;
}

function cipher(key: BuddyKey, orgId: string, chatId: number): ChatCipher {
  const at = (item: string, field: string) => ({ orgId, chatId, item, field });
  const open: ChatCipher["open"] = (stored, item, field) => openBuddyText(stored, at(item, field), key);
  return {
    seal: (text, item, field) => blob(sealBuddyText(text, at(item, field), key)),
    open,
    tryOpen: (stored, item, field) => {
      if (stored === null) return null;
      try {
        return open(stored, item, field);
      } catch (error) {
        if (isWrongKeys(error)) return null;
        throw error;
      }
    },
    sealFile: (fileKey, fileId) => sealFileKey(fileKey, { orgId, chatId, fileId }, key),
    openFile: (wrapped, fileId) => openFileKey(wrapped, { orgId, chatId, fileId }, key)
  };
}

/** For the row of a chat as one request read it. It goes with the row: no key stays in memory after the request. */
const ciphers = new WeakMap<object, { workspaceKey: KeyHolder["workspaceKey"]; wrappedKey: string; cipher: ChatCipher }>();

export function chatCipher({ orgId, workspaceKey }: KeyHolder, chat: { id: number; wrappedKey: string | null }): ChatCipher {
  // access.ts lets nobody into a chat whose key is gone; this is for a caller that forgot to ask it.
  if (chat.wrappedKey === null) throw new AppError(404, "This chat was not found.", { code: "BUDDY_NOT_FOUND" });
  const known = ciphers.get(chat);
  if (known?.workspaceKey === workspaceKey && known.wrappedKey === chat.wrappedKey) return known.cipher;
  const opened = cipher(openChatKey(chat.wrappedKey, { orgId, chatId: chat.id }, workspaceKey), orgId, chat.id);
  ciphers.set(chat, { workspaceKey, wrappedKey: chat.wrappedKey, cipher: opened });
  return opened;
}

/** For the search table: the texts of a chat, and the code each word has in it. */
export function chatSearchCipher({ orgId, workspaceKey }: KeyHolder, chat: { id: number; wrappedKey: string }): { cipher: ChatCipher; codeOf: (form: string) => Buffer; codesOf: (text: string) => Buffer[] } {
  const key = openChatKey(chat.wrappedKey, { orgId, chatId: chat.id }, workspaceKey);
  return { cipher: cipher(key, orgId, chat.id), codeOf: (form) => buddySearchCode(key, form), codesOf: (text) => buddySearchCodes(key, text) };
}

/** A key for a chat that has just been stored: its number is part of what the key is bound to. */
export function newChatCipher({ orgId, workspaceKey }: KeyHolder, chatId: number): { wrappedKey: string; cipher: ChatCipher } {
  const key = BuddyKey.random();
  return { wrappedKey: sealChatKey(key, { orgId, chatId }, workspaceKey), cipher: cipher(key, orgId, chatId) };
}

export const CHAT_ITEM = "chat";
export const draftItem = (userId: string): string => `draft.${userId}`;
export const memberItem = (userId: string): string => `member.${userId}`;
export const messageItem = buddyMessageItem;
export const fileItem = (fileId: string): string => `file.${fileId}`;
export const pendingItem = (pendingId: string): string => `pending.${pendingId}`;

export function readNote(text: string | null): BuddySystemNote | null {
  if (text === null) return null;
  try {
    return JSON.parse(text) as BuddySystemNote;
  } catch {
    return null;
  }
}
