/**
 * Organisation rules without a database (programme phase 1 D3, D4, D6, D7): the department tree, grouping people's free text,
 * and the rule-based match suggestions that run before any AI.
 */
import { hrOrgTextKey } from "@timesheet/shared";

/* ---------- The tree ---------- */

export interface HrOrgNode {
  id: string;
  parentId: string | null;
}

/** `id` and its ancestors, nearest first. Ends on a loop, which only a hand-edited table could hold. */
function lineage<T extends HrOrgNode>(nodes: readonly T[], id: string | null): T[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const out: T[] = [];
  for (let node = id === null ? undefined : byId.get(id); node && !seen.has(node.id); node = node.parentId === null ? undefined : byId.get(node.parentId)) {
    seen.add(node.id);
    out.push(node);
  }
  return out;
}

/** Would `parentId` as the parent of `id` put a department under itself? */
export function wouldMakeHrOrgCycle(nodes: readonly HrOrgNode[], id: string, parentId: string): boolean {
  return id === parentId || lineage(nodes, parentId).some((n) => n.id === id);
}

/** The department's own head, else the nearest ancestor's. */
export function hrDepartmentHeadFor(nodes: readonly (HrOrgNode & { headId: string | null })[], departmentId: string | null): string | null {
  return lineage(nodes, departmentId).find((n) => n.headId !== null)?.headId ?? null;
}

/* ---------- People's text ---------- */

export interface HrOrgTextGroup {
  /** The most used spelling. */
  text: string;
  people: number;
}

/** One group per hrOrgTextKey. `blank` counts people with no text. */
export function groupHrOrgPeople(rows: readonly { text: string | null; people: number }[]): { byKey: Map<string, HrOrgTextGroup>; blank: number } {
  const byKey = new Map<string, HrOrgTextGroup & { top: number }>();
  let blank = 0;
  for (const row of rows) {
    const key = hrOrgTextKey(row.text);
    if (key === "") {
      blank += row.people;
      continue;
    }
    const text = (row.text ?? "").trim();
    const group = byKey.get(key);
    if (!group) byKey.set(key, { text, people: row.people, top: row.people });
    else {
      group.people += row.people;
      if (row.people > group.top) Object.assign(group, { text, top: row.people });
    }
  }
  return { byKey: new Map([...byKey].map(([key, { text, people }]) => [key, { text, people }])), blank };
}

/* ---------- Suggestions by rule ---------- */

export interface HrOrgMatchTarget {
  id: string;
  name: string;
  /** Departments only. */
  code?: string;
  aliases: readonly string[];
}

const FILLER = new Set(["department", "dept", "team", "division", "the"]);
const SHORT_FORMS: Record<string, string> = { sr: "senior", jr: "junior", mgr: "manager", asst: "assistant", engg: "engineering", ops: "operations", admin: "administration" };

function wordsOf(text: string): string[] {
  const words = hrOrgTextKey(text)
    .replace(/&/g, " and ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== "")
    .map((w) => SHORT_FORMS[w] ?? w);
  const kept = words.filter((w) => !FILLER.has(w));
  return kept.length > 0 ? kept : words;
}

const initialsOf = (words: readonly string[]) =>
  words
    .filter((w) => w !== "and")
    .map((w) => [...w][0])
    .join("");

/** Levenshtein distance, for single words. */
function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row.push(Math.min(row[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    previous = row;
  }
  return previous[b.length];
}

/** Short words must be equal: "I" and "II", or "1" and "2", are different levels, not typos. */
function sameButForTypos(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((word, i) => {
    if (word === b[i]) return true;
    const length = Math.min(word.length, b[i].length);
    if (length < 5 || Math.abs(word.length - b[i].length) > 2) return false;
    return distance(word, b[i]) <= (length >= 9 ? 2 : 1);
  });
}

const isShortFormOf = (short: string, full: string) => short.length >= 3 && short.length < full.length && full.startsWith(short);

type Rule = (text: readonly string[], name: readonly string[], code: string | undefined) => boolean;
/** Strongest first. */
const RULES: readonly Rule[] = [
  (text, name) => text.join(" ") === name.join(" "),
  (text, name, code) => {
    const joined = text.join("");
    if (code !== undefined && joined === code.toLowerCase()) return true;
    return (joined.length >= 2 && joined === initialsOf(name) && name.length > 1) || (text.length > 1 && name.join("").length >= 2 && name.join("") === initialsOf(text));
  },
  (text, name) => text.length === 1 && name.length === 1 && (isShortFormOf(text[0], name[0]) || isShortFormOf(name[0], text[0])),
  sameButForTypos
];

/** The one target the strongest matching rule finds, or null when none or more than one fits. A suggestion only. */
export function suggestHrOrgMatch<T extends HrOrgMatchTarget>(text: string, targets: readonly T[]): T | null {
  const words = wordsOf(text);
  if (words.length === 0) return null;
  const candidates = targets.map((target) => ({ target, names: [target.name, ...target.aliases].map(wordsOf).filter((n) => n.length > 0) }));
  for (const rule of RULES) {
    const hits = candidates.filter((c) => c.names.some((name) => rule(words, name, c.target.code)));
    if (hits.length > 0) return hits.length === 1 ? hits[0].target : null;
  }
  return null;
}
