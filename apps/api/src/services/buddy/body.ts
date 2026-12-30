/**
 * What somebody wrote, made safe before it is stored: a small allow-list of HTML (BUDDY_HTML in the shared contract), with the
 * mentions taken out and put back by the server. The name in a mention is the person's real one, never what the browser sent: a
 * message must not be able to show one person and mean another.
 *
 * Pure: no database, no keys. Never put a text from here in an error or a log line.
 */
import { BUDDY_EVERYONE, BUDDY_HTML, BUDDY_LIMITS, type BuddySettings } from "@timesheet/shared";
import sanitizeHtml from "sanitize-html";
import { AppError } from "../../middleware/error.js";
import { BUDDY_CONTENT_OVERHEAD, buddyWordsInOrder } from "../../utils/buddy-crypto.js";

/** A BLOB column. */
const COLUMN_BYTES = 65_535;
const MENTION_OPEN = '<span data-mention-id="';
const MENTION_ID = /^[\w-]{1,64}$/;
/** Around the number of a mention while its name is not known. Private-use characters, taken out of what was sent. */
const MARK = { from: "\uE000", to: "\uE001" } as const;
const MARKS = /[\uE000\uE001]/g;
const MARKED = /\uE000(\d+)\uE001/g;

/** A tag that is not allowed goes, and its text stays. */
const DROP = { tagName: "drop", attribs: {} };
const safeLink = /^(https?:\/\/|mailto:)/i;

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [...BUDDY_HTML.tags],
  allowedAttributes: { a: [...BUDDY_HTML.attributes.a], span: ["data-mention-id"], ul: [...BUDDY_HTML.attributes.ul], li: [...BUDDY_HTML.attributes.li] },
  allowedSchemes: ["http", "https", "mailto"],
  allowProtocolRelative: false,
  nestingLimit: 12,
  disallowedTagsMode: "discard",
  transformTags: {
    b: "strong",
    i: "em",
    del: "s",
    strike: "s",
    // Only whole addresses: one without a site would lead somewhere inside this app.
    a: (_tag, { href = "" }) => (safeLink.test(href.trim()) ? { tagName: "a", attribs: { href: href.trim(), rel: "noopener noreferrer nofollow", target: "_blank" } } : DROP),
    span: (_tag, attribs) => (MENTION_ID.test(attribs["data-mention-id"] ?? "") ? { tagName: "span", attribs: { "data-mention-id": attribs["data-mention-id"] } } : DROP),
    ul: (_tag, attribs) => ({ tagName: "ul", attribs: attribs["data-type"] === "taskList" ? { "data-type": "taskList" } : ({} as sanitizeHtml.Attributes) }),
    li: (_tag, attribs) => ({ tagName: "li", attribs: attribs["data-type"] === "taskItem" ? { "data-type": "taskItem", "data-checked": String(attribs["data-checked"] === "true") } : ({} as sanitizeHtml.Attributes) })
  }
};

const escape = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const unescape = (html: string): string => html.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
/** Every "<" in cleaned HTML begins a tag, and every ">" ends one: both are escaped in text and in attributes. */
const withoutTags = (html: string): string => html.replace(/<[^<>]*>/g, "");
const textOf = (html: string): string => unescape(withoutTags(html));

/** For a whole message as text: more than one can hold. */
export const BUDDY_EXPORT_LETTERS = 100_000;
/** Cleaned HTML as one line of text, for a preview. */
export function buddyPlainText(html: string, max: number): string {
  const text = textOf(html.replace(/<br \/>|<\/(?:p|li|blockquote|pre)>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  const letters = [...text];
  return letters.length > max ? `${letters.slice(0, max - 1).join("")}…` : text;
}

/** The same with its lines, for what works on the whole text. */
export const bodyLines = (html: string): string =>
  textOf(html.replace(/<br \/>|<\/(?:p|li|blockquote|pre)>/g, "\n"))
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[\n ]*/g, "\n")
    .trim();

export interface CleanBody {
  /** The HTML with a mark for each mention. */
  template: string;
  /** Who each mark stands for, and the text that was there. */
  mentions: { id: string; text: string }[];
}

/** Takes the mentions out, the innermost first, so that one inside another disappears with it. */
function markMentions(html: string): CleanBody {
  const mentions: CleanBody["mentions"] = [];
  let rest = html;
  for (let end = rest.indexOf("</span>"); end >= 0; end = rest.indexOf("</span>")) {
    const start = rest.lastIndexOf(MENTION_OPEN, end);
    if (start < 0) break;
    const idFrom = start + MENTION_OPEN.length;
    const id = rest.slice(idFrom, rest.indexOf('"', idFrom));
    const text = textOf(rest.slice(rest.indexOf(">", idFrom) + 1, end)).replace(MARKED, "");
    const mark = `${MARK.from}${mentions.push({ id, text }) - 1}${MARK.to}`;
    rest = rest.slice(0, start) + mark + rest.slice(end + "</span>".length);
  }
  return { template: rest, mentions };
}

/** The mentions whose marks are still there: the ones inside another mention are gone. */
const marked = ({ template, mentions }: CleanBody): CleanBody["mentions"] => [...template.matchAll(MARKED)].flatMap((m) => mentions[Number(m[1])] ?? []);

/** The marks are taken out twice: written as "&#xE000;" they are there only after cleaning. What can't be cleaned at all is refused: it is
 *  the sender's text that is wrong, not the server. */
export function cleanBuddyHtml(html: string): CleanBody {
  try {
    return markMentions(sanitizeHtml(html.replace(MARKS, ""), OPTIONS).replace(MARKS, "").trim());
  } catch {
    throw refuse("This message can't be saved as it is. Remove some formatting and try again.", "BUDDY_MESSAGE_INVALID");
  }
}
export const mentionedIds = (body: CleanBody): string[] => [...new Set(marked(body).map((mention) => mention.id))];

/** The HTML to store. `names`: of the people who may be mentioned; any other mention becomes plain text. */
export function renderBody({ template, mentions }: CleanBody, names: ReadonlyMap<string, string>): string {
  return template.replace(MARKED, (_mark, n: string) => {
    const mention = mentions[Number(n)];
    if (!mention) return "";
    const { id, text } = mention;
    const name = names.get(id);
    return name === undefined ? escape(text) : `${MENTION_OPEN}${id}" data-mention-label="${escape(name)}">@${escape(name)}</span>`;
  });
}

export const mentions = (html: string, userId: string): boolean => html.includes(`${MENTION_OPEN}${userId}"`) || html.includes(`${MENTION_OPEN}${BUDDY_EVERYONE}"`);

/** A stored text in which only these people are still named. Their mentions stay as they are; any other becomes "@someone". */
export const withOthersUnnamed = (html: string, named: readonly string[]): string => html.replace(/<span data-mention-id="([^"]*)"[^<>]*>[^<>]*<\/span>/g, (span, id: string) => (named.includes(id) ? span : "@someone"));

/* ---------- Refusals ---------- */

const refuse = (message: string, code: string) => new AppError(422, message, { code });
const visibleText = (body: CleanBody): string => textOf(renderBody(body, new Map()));
/** Nothing but spaces and characters nobody can see. */
const isBlank = (text: string): boolean => text.replace(/[\s\p{Cf}\p{Cc}\u2800\u3164]/gu, "") === "";
export const isEmptyBody = (body: CleanBody): boolean => isBlank(visibleText(body));

/** `withFiles`: the text of a message with files may be empty. */
export function assertBodyLength(body: CleanBody, withFiles = false): void {
  if (!withFiles && isEmptyBody(body)) throw refuse("Write a message first.", "BUDDY_MESSAGE_EMPTY");
  if ([...visibleText(body)].length > BUDDY_LIMITS.messageMaxChars) throw refuse(`Use ${BUDDY_LIMITS.messageMaxChars} characters or fewer.`, "BUDDY_MESSAGE_TOO_LONG");
}
/** Names of mentioned people as plain text: in another chat they mention nobody. */
export const plainMentions = (html: string): string => html.replace(/<span data-mention-id="[^"]*"[^<>]*>([^<>]*)<\/span>/g, "$1");
/** Many tags around a short text can still be too much for the column. */
export function assertFits(html: string): void {
  if (Buffer.byteLength(html, "utf8") + BUDDY_CONTENT_OVERHEAD > COLUMN_BYTES) throw refuse("This message has too much formatting. Make it shorter.", "BUDDY_MESSAGE_TOO_LONG");
}

/** Whatever could be a site's name. By splitting, which takes the same time for any text. */
const hostsIn = (text: string): string[] =>
  text.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}.-]|\.\./u).map((part) => (part.endsWith(".") ? part.slice(0, -1) : part)).filter((part) => part.includes("."));
/** The addresses of its links, as they were written. */
export const linksOf = (html: string): string[] => [...html.matchAll(/<a href="([^"]*)"/g)].map((m) => unescape(m[1]));
/** The site a link really opens, as a browser reads it: "https://good.example@bad.example" and encoded names included. */
function siteOfLink(link: string): string[] {
  try {
    return [new URL(link).hostname.toLowerCase().replace(/\.$/, "")];
  } catch {
    return [];
  }
}

/** The workspace's blocked words (whole words, in any spelling) and sites (their subdomains too). Which one it was is not said. */
export function assertNothingBlocked(settings: BuddySettings, html: string): void {
  const text = textOf(html.replace(/<\/(?:p|li|blockquote|pre)>|<br \/>/g, " "));
  if (settings.blockedWords.length > 0) {
    const said = ` ${buddyWordsInOrder(text).join(" ")} `;
    const found = settings.blockedWords.some((entry) => {
      const words = buddyWordsInOrder(entry);
      return words.length > 0 && said.includes(` ${words.join(" ")} `);
    });
    if (found) throw refuse("This contains a word that is not allowed in this workspace.", "BUDDY_WORD_BLOCKED");
  }
  if (settings.blockedSites.length > 0) {
    const links = linksOf(html);
    const hosts = [...links.flatMap(siteOfLink), ...links.flatMap(hostsIn), ...hostsIn(text)];
    if (settings.blockedSites.some((site) => hosts.some((host) => host === site || host.endsWith(`.${site}`)))) throw refuse("This contains a link to a site that is not allowed in this workspace.", "BUDDY_SITE_BLOCKED");
  }
}

/** A name, a description or a note: one kind of plain text, without line breaks (unless `lines`) and characters that turn or hide text. */
export function cleanLine(text: string, lines = false): string {
  const visible = text.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069\u200B\uFEFF]/gu, (c) => (c === "\n" && lines ? c : " "));
  return (lines ? visible.replace(/[^\S\n]+/g, " ").replace(/\n{3,}/g, "\n\n") : visible.replace(/\s+/g, " ")).trim();
}
export function cleanName(name: string): string {
  const cleaned = cleanLine(name);
  if (isBlank(cleaned)) throw refuse("Enter a name.", "BUDDY_NAME_EMPTY");
  return cleaned;
}
/** Blocked words and sites in plain text. */
export const assertLineAllowed = (settings: BuddySettings, text: string): void => assertNothingBlocked(settings, escape(text));
