/**
 * WHAT: the links to tickets, projects and sprints of THIS workspace in the text of a message, and nothing else: same address of the app, exact
 * path, exactly the expected parameters, valid ids, at most three in a message. Any other link stays a plain link.
 *
 * WHY in the browser: the text is already on this screen. The server never looks for links in messages.
 */
import { BUDDY_CARD_LIMITS, BUDDY_ITEM_ID, type BuddyCardItem } from "@timesheet/shared";

export interface ItemLink extends BuddyCardItem {
  /** Built from the ids, not taken from the message. */
  path: string;
}

export const ticketPath = (id: string) => `/app/tickets?open=${id}`;
export const projectPath = (id: string) => `/app/tickets?project=${id}`;
export const sprintPath = (projectId: string, id: string) => `/app/sprints?project=${projectId}&sprint=${id}`;

/** What an address leads to, or null. */
export function itemOf(address: string, origin = window.location.origin): ItemLink | null {
  // Compared as written: no other host, port or scheme, no name or password in front of the host.
  if (!address.startsWith(`${origin}/app/`)) return null;
  const path = address.slice(origin.length);
  const [id, second] = path.match(/[0-9a-f-]{36}/g) ?? [];
  if (!id || !BUDDY_ITEM_ID.test(id)) return null;
  if (path === ticketPath(id)) return { kind: "ticket", id, path };
  if (path === projectPath(id)) return { kind: "project", id, path };
  if (second && BUDDY_ITEM_ID.test(second) && path === sprintPath(id, second)) return { kind: "sprint", id: second, path };
  return null;
}

const WRITTEN = /https?:\/\/[^\s<>"']+/g;
/** A full stop or a bracket after an address belongs to the sentence. */
const AFTER = ".,;:!?)]}";
function withoutEnd(address: string): string {
  let end = address.length;
  while (AFTER.includes(address[end - 1] ?? " ")) end -= 1;
  return address.slice(0, end);
}

/** Every address in the text, in order: of links, and written out without being one. Not in code. */
function addressesIn(node: Node, found: string[]) {
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) found.push(...(child.textContent!.match(WRITTEN) ?? []).map(withoutEnd));
    else if (child.nodeType === Node.ELEMENT_NODE) {
      const element = child as Element;
      if (element.localName === "a") found.push(element.getAttribute("href") ?? "");
      else if (element.localName !== "code" && element.localName !== "pre") addressesIn(element, found);
    }
  }
}

/** The items a message shows cards for: each once, the first three. */
export function itemLinks(html: string | null, origin = window.location.origin): ItemLink[] {
  if (!html?.includes("/app/")) return [];
  const addresses: string[] = [];
  addressesIn(new DOMParser().parseFromString(html, "text/html").body, addresses);
  const links = new Map<string, ItemLink>();
  for (const address of addresses) {
    const link = itemOf(address, origin);
    if (link && !links.has(`${link.kind}:${link.id}`)) links.set(`${link.kind}:${link.id}`, link);
    if (links.size === BUDDY_CARD_LIMITS.perMessage) break;
  }
  return [...links.values()];
}
