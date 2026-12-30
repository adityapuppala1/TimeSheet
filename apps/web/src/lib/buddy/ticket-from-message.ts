/** WHAT: the texts of "Make a ticket": the message as plain text, the ticket's description, and the message with the link to the ticket. */
import type { BuddyMessageView } from "@timesheet/shared";
import { ticketPath } from "./item-links";

/** The most a description may hold (POST /api/tickets). */
export const DESCRIPTION_MAX = 20_000;
/** What still has to fit: "From a chat" and the link. */
const ROOM = 400;

const BLOCKS = new Set(["p", "li", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "div", "hr"]);

function write(node: Node, out: string[]) {
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) out.push(child.textContent!);
    else if (child.nodeType === Node.ELEMENT_NODE) {
      const name = (child as Element).localName;
      if (name === "br") out.push("\n");
      else {
        write(child, out);
        if (BLOCKS.has(name)) out.push("\n");
      }
    }
  }
}

/** A message as somebody would type it: one line for each paragraph. */
export function plainText(html: string | null): string {
  if (!html) return "";
  const out: string[] = [];
  write(new DOMParser().parseFromString(html, "text/html").body, out);
  return out.join("").split("\n").map((line) => line.trimEnd()).filter(Boolean).join("\n").trim();
}

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Opens for members of the chat only (pages/BuddyChat.tsx, ?message=). */
export function messagePath({ chatId, seq, threadSeq }: Pick<BuddyMessageView, "chatId" | "seq" | "threadSeq">): string {
  const thread = threadSeq === null ? "" : `thread=${threadSeq}&`;
  return `/app/chat/${chatId}?${thread}message=${seq}`;
}

/** Text as typed, so nothing in it can be markup. The chat is not named: only the link says which one it is. */
export function descriptionOf(text: string, message: Pick<BuddyMessageView, "chatId" | "seq" | "threadSeq">, origin = window.location.origin): string {
  const paragraphs = text.split("\n").filter((line) => line.trim()).map((line) => `<p>${escaped(line)}</p>`);
  const link = escaped(`${origin}${messagePath(message)}`);
  return `${paragraphs.join("")}<p>From a chat: <a href="${link}">${link}</a></p>`;
}
export const fits = (text: string) => descriptionOf(text, { chatId: 0, seq: 0, threadSeq: null }).length <= DESCRIPTION_MAX - ROOM;

export function linkMessage(ticketId: string, origin = window.location.origin): string {
  const link = `${origin}${ticketPath(ticketId)}`;
  return `<p><a href="${link}">${link}</a></p>`;
}
