/**
 * Good news is acted out only for a change seen now, once per item. What was last seen is kept in this browser, per person, so an approval
 * that came while the app was closed still counts, and a list opened for the first time says nothing.
 */
export interface NewsItem {
  id: string;
  /** The good thing has happened. */
  done: boolean;
}

/** `change`: it was seen waiting before. `arrival`: it is also new to a list seen before (a payslip). `day`: the first sight (an anniversary). */
export type NewsRule = "change" | "arrival" | "day";

export type Seen = Record<string, boolean>;

/** A week is sent when something of it waits for approval and nothing is left as a draft or returned. */
export function weekSent(rows: ReadonlyArray<{ status?: string | null }>): boolean {
  const statuses = rows.map((r) => r.status);
  return statuses.includes("SUBMITTED") && !statuses.includes("DRAFT") && !statuses.includes("REJECTED");
}

const KEPT = 300;

function isNews(rule: NewsRule, before: boolean | undefined, known: boolean): boolean {
  if (rule === "day") return before !== true;
  if (before === false) return true;
  return rule === "arrival" && known && before === undefined;
}

/** `news`: one of the items is good news now. `next`: what to keep. */
export function readNews(seen: Seen | null, items: readonly NewsItem[], rule: NewsRule): { news: boolean; next: Seen } {
  const next: Seen = { ...seen };
  let news = false;
  for (const { id, done } of items) {
    const before = seen?.[id];
    if (before === true) continue;
    if (done && isNews(rule, before, seen !== null)) news = true;
    next[id] = done;
  }
  return { news, next: Object.fromEntries(Object.entries(next).slice(-KEPT)) };
}

/** For a browser with closed storage: what was seen since the page was loaded. */
const memory = new Map<string, Seen>();

function load(key: string): Seen | null {
  try {
    const kept = localStorage.getItem(key);
    if (kept) return JSON.parse(kept) as Seen;
  } catch {
    // Closed or spoilt storage: what this page itself saw still holds.
  }
  return memory.get(key) ?? null;
}

function keep(key: string, seen: Seen): void {
  memory.set(key, seen);
  try {
    localStorage.setItem(key, JSON.stringify(seen));
  } catch {
    // The memory above holds it until the page is left.
  }
}

/** Reads the list against what was seen, keeps it, and says whether there is good news. */
export function seeNews(key: string, items: readonly NewsItem[], rule: NewsRule): boolean {
  const { news, next } = readNews(load(key), items, rule);
  keep(key, next);
  return news;
}
