/** WHAT: AI help in Buddy Chat, without the screens: what to say when it fails, the language kept in this browser, and the text of the box. */
import type { JSONContent } from "@tiptap/react";
import { BUDDY_AI_RECEIVER_CHANGED, buddyLanguages, type BuddyAiReceiver, type BuddyLanguage } from "@timesheet/shared";
import { canRetry, codeOf, retryAfterOf, sayError, statusOf } from "./errors";
import { timeOf } from "./format";

export interface AiProblem {
  /** Said in bold. */
  title: string;
  text: string;
  /** Asking again can help. */
  again: boolean;
  gone: boolean;
}

function whenAgain(seconds: number, now: Date): string {
  const at = new Date(now.getTime() + seconds * 1000);
  // To the next minute: at the minute itself the limit still holds.
  at.setMinutes(at.getMinutes() + 1, 0, 0);
  return `Try again after ${timeOf(at.toISOString())}${at.toDateString() === now.toDateString() ? "" : " tomorrow"}.`;
}

/** `failed`: "The summary didn't work." `removed`: "The summary was removed." */
export function aiProblem(error: unknown, failed: string, removed: string, now = new Date()): AiProblem {
  const wait = retryAfterOf(error);
  if (statusOf(error) === 429 && wait !== undefined && codeOf(error) === "BUDDY_TOO_MANY") return { title: sayError(error), text: whenAgain(wait, now), again: false, gone: false };
  if (codeOf(error) === "BUDDY_AI_GONE") return { title: removed, text: "A message in it was changed or deleted, or you can no longer open it. This still counts towards your limit.", again: true, gone: true };
  return { title: failed, text: sayError(error), again: canRetry(error) || ["BUDDY_AI_RUNNING", BUDDY_AI_RECEIVER_CHANGED].includes(codeOf(error) ?? ""), gone: false };
}
/** Of a refusal because the screen named another receiver: the one there is now. */
export function newReceiverOf(error: unknown): BuddyAiReceiver | undefined {
  if (codeOf(error) !== BUDDY_AI_RECEIVER_CHANGED) return undefined;
  return (error as { response?: { data?: { details?: { receiver?: BuddyAiReceiver } } } }).response?.data?.details?.receiver;
}

const KEY = "timesheet.buddy.language";
/** Only the name of a language, never a text. */
export function keptLanguage(): BuddyLanguage | null {
  try {
    return buddyLanguages.find((language) => language === localStorage.getItem(KEY)) ?? null;
  } catch {
    return null;
  }
}
export function keepLanguage(language: BuddyLanguage) {
  try {
    localStorage.setItem(KEY, language);
  } catch {
    // Asked again next time.
  }
}

type Node = JSONContent;
const all = (node: Node): Node[] => [node, ...(node.content ?? []).flatMap(all)];
const PLAIN = new Set(["doc", "paragraph", "text", "mention", "hardBreak"]);
/** Bold text, a link, a list: what a suggestion, which is plain text, does not keep. */
export const hasStyles = (doc: object): boolean => all(doc as Node).some((node) => !PLAIN.has(node.type ?? "") || Boolean(node.marks?.length));

export type Mentions = ReadonlyMap<number, Node["attrs"]>;
type TextOptions = { blockSeparator: string; textSerializers?: Record<string, (props: { node: { attrs: Record<string, unknown> } }) => string> };
/** The text of the box, with "@[#1]" for a mention: a number for each person, so that two of the same name stay two. No number that the text itself has. */
export function markedText(editor: { getText: (options: TextOptions) => string }): { text: string; mentions: Mentions } {
  const plain = editor.getText({ blockSeparator: "\n" });
  const mentions = new Map<number, Node["attrs"]>();
  const numbers = new Map<unknown, number>();
  let last = 0;
  const numberOf = (attrs: Record<string, unknown>) => {
    const known = numbers.get(attrs.id);
    if (known !== undefined) return known;
    do last += 1;
    while (plain.includes(`[#${last}]`));
    numbers.set(attrs.id, last);
    mentions.set(last, attrs);
    return last;
  };
  return { text: editor.getText({ blockSeparator: "\n", textSerializers: { mention: ({ node }) => `@[#${numberOf(node.attrs)}]` } }), mentions };
}

/** A suggestion for the box. It is text and nothing else: only somebody who was mentioned in the old text is a mention again. */
export function suggestionDoc(text: string, mentions: Mentions) {
  const inline = (line: string): Node[] => {
    const nodes: Node[] = [];
    let done = 0;
    for (const mark of line.matchAll(/@?\[#(\d+)\]/g)) {
      const attrs = mentions.get(Number(mark[1]));
      if (!attrs) continue;
      if (mark.index > done) nodes.push({ type: "text", text: line.slice(done, mark.index) });
      nodes.push({ type: "mention", attrs });
      done = mark.index + mark[0].length;
    }
    if (done < line.length) nodes.push({ type: "text", text: line.slice(done) });
    return nodes;
  };
  const lines = text.split("\n").map((line) => line.trimEnd()).filter(Boolean);
  return { type: "doc", content: lines.map((line) => ({ type: "paragraph", content: inline(line) })) };
}
