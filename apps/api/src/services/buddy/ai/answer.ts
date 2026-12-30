/** What a model answered, checked. null: of no use. Nothing here trusts it: numbers of messages it was not given are dropped, and texts go through marks.ts. PURE. */
import { BUDDY_AI_LIMITS } from "@timesheet/shared";
import { z } from "zod";
import type { Marks } from "./marks.js";

type Raw = Record<string, unknown> | null;
const POINT_LETTERS = 600;
const TITLE_LETTERS = 160;
/** A translation can be longer than its text, and not by much more than this. */
const TEXT_LETTERS = 24_000;
const DESCRIPTION_LETTERS = 8_000;

const cut = (text: string, most: number): string => {
  const letters = [...text];
  return letters.length > most ? `${letters.slice(0, most - 1).join("")}…` : text;
};
const pointSchema = z.object({ text: z.string(), messages: z.array(z.union([z.number(), z.string().regex(/^\d{1,6}$/).transform(Number)])) });

/** `numbers`: the ones that were sent. */
export function readPoints(raw: Raw, marks: Marks, numbers: ReadonlySet<number>): { text: string; messages: number[] }[] | null {
  const list = Array.isArray(raw?.points) ? raw.points : [];
  const points = list.flatMap((item: unknown) => {
    const point = pointSchema.safeParse(item);
    if (!point.success) return [];
    const text = cut(marks.restore(point.data.text, false), POINT_LETTERS);
    const messages = [...new Set(point.data.messages)].filter((n) => numbers.has(n)).slice(0, BUDDY_AI_LIMITS.messagesPerPoint).sort((a, b) => a - b);
    return text === "" || messages.length === 0 ? [] : [{ text, messages }];
  });
  return points.length > 0 ? points.slice(0, BUDDY_AI_LIMITS.summaryPoints) : null;
}

export function readText(raw: Raw, marks: Marks): string | null {
  const said = typeof raw?.text === "string" ? marks.restore(raw.text, true) : "";
  return said === "" || said.length > TEXT_LETTERS ? null : said;
}

export function readTicket(raw: Raw, marks: Marks): { title: string; description: string } | null {
  const title = typeof raw?.title === "string" ? cut(marks.restore(raw.title, false), TITLE_LETTERS) : "";
  const description = typeof raw?.description === "string" ? cut(marks.restore(raw.description, true), DESCRIPTION_LETTERS) : "";
  return title.length < 3 || description === "" ? null : { title, description };
}
