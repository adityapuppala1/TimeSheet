/**
 * The names of a message's files, or which sticker it is, stored with its text and encrypted with it: so a preview, a quote and the search need no other table, and whatever
 * happens to the text happens to them. After the HTML, as a comment: cleaned HTML never holds one, so nobody can write a trailer themselves.
 */
import { buddyFileKinds, buddyStickerName, isBuddySticker, type BuddyFileNote, type BuddyStickerId } from "@timesheet/shared";

const OPEN = "<!--files:";
const STICKER = /^(.*)<!--sticker:([a-z-]{1,40})-->$/s;
const CLOSE = "-->";
/** Without the characters that begin or end a tag or a comment. */
const plain = (json: string): string => json.replace(/[<>&-]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

export const withFileNotes = (html: string, files: readonly BuddyFileNote[]): string => (files.length === 0 ? html : `${html}${OPEN}${plain(JSON.stringify(files.map((f) => [f.kind, f.name])))}${CLOSE}`);

/** What a sticker is as text, for whatever reads or searches messages. */
export const stickerHtml = (id: BuddyStickerId): string => `<p>Sticker: ${buddyStickerName(id)}</p>`;
export const withSticker = (id: BuddyStickerId): string => `${stickerHtml(id)}<!--sticker:${id}-->`;

export function splitFileNotes(stored: string): { html: string; files: BuddyFileNote[]; sticker?: BuddyStickerId } {
  const picture = STICKER.exec(stored);
  // One that is no longer on the list stays readable as its text.
  if (picture) return { html: picture[1], files: [], ...(isBuddySticker(picture[2]) ? { sticker: picture[2] } : {}) };
  const at = stored.lastIndexOf(OPEN);
  if (at === -1 || !stored.endsWith(CLOSE)) return { html: stored, files: [] };
  const held = JSON.parse(stored.slice(at + OPEN.length, -CLOSE.length)) as [string, string][];
  return { html: stored.slice(0, at), files: held.flatMap(([kind, name]) => (buddyFileKinds.some((k) => k === kind) ? [{ kind, name } as BuddyFileNote] : [])) };
}
