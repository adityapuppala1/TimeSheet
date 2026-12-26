/** Policies as sections, and which of them a question is about (programme phase 7 D30). PURE: code picks, the model only reads what was picked. */
import type { HrResumeLine } from "../hr-resume-text.js";

export interface PolicySection {
  heading: string;
  page: number | null;
  text: string;
}

const NUMBERED = /^(?:section |clause |article )?\d{1,3}(?:\.\d{1,3}){0,4}[.):]? +\p{L}/iu;
const HEADING_MAX = 120;
const SECTION_MAX = 3000;
const SECTIONS_MAX = 400;

function isHeading(text: string): boolean {
  if (text.length > HEADING_MAX || /[,;]$/.test(text)) return false;
  // A numbered sentence is a clause: it belongs to the heading above it.
  if (NUMBERED.test(text)) return !/[.!?]$/.test(text) && text.split(" ").length <= 14;
  const letters = text.replaceAll(/[^\p{L}]/gu, "");
  return letters.length >= 4 && letters === letters.toLocaleUpperCase("en") && letters !== letters.toLocaleLowerCase("en");
}

/** Headings start a section; a long one is cut, each part under the same heading. */
export function toPolicySections(lines: readonly HrResumeLine[]): PolicySection[] {
  const out: PolicySection[] = [];
  let open: PolicySection | null = null;
  const close = () => {
    if (open && open.text !== "") out.push(open);
    open = null;
  };
  for (const { text, page } of lines) {
    if (isHeading(text)) {
      close();
      open = { heading: text.slice(0, 200), page, text: "" };
      continue;
    }
    if (open && open.text.length + text.length > SECTION_MAX) {
      const heading: string = open.heading;
      close();
      open = { heading, page, text: "" };
    }
    open ??= { heading: page === null ? "Beginning" : `Page ${page}`, page, text: "" };
    open.text += open.text === "" ? text : `\n${text}`;
  }
  close();
  return out.slice(0, SECTIONS_MAX);
}

const COMMON = new Set(
  "a an the and or of to in on for with from at by is are am was were be been do does did can could may might will would shall should i my me we our you your it its this that these those what when where who how which why if not no any have has had get take there about as into than then so per much many please company policy policies employee employees".split(" ")
);
/** Endings off, so "leaves" finds "leave" and "claiming" finds "claim". */
function stem(word: string): string {
  const base = word.replace(/(?:ings?|ied|ies|ed|es|s)$/u, "");
  return (base.length >= 3 ? base : word).replace(/[ey]$/u, "");
}
const termsOf = (text: string) =>
  text
    .normalize("NFKC")
    .toLocaleLowerCase("en")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((w) => w.length > 1 && !COMMON.has(w))
    .map(stem);

const PICKED = 6;
const PICKED_CHARS = 12_000;

/** The sections that share the most words with the question, a rare word counting more and a word in the heading twice. Best first. */
export function pickSections<T extends PolicySection & { policyTitle: string }>(question: string, sections: readonly T[]): T[] {
  const asked = [...new Set(termsOf(question))];
  const read = sections.map((section) => ({ section, body: new Set(termsOf(section.text)), head: new Set(termsOf(`${section.policyTitle} ${section.heading}`)) }));
  const weight = new Map(asked.map((t) => [t, Math.log(1 + sections.length / (1 + read.filter((r) => r.body.has(t) || r.head.has(t)).length))]));
  const scored = read
    .map(({ section, body, head }) => ({ section, score: asked.reduce((sum, t) => sum + (weight.get(t) ?? 0) * (Number(body.has(t)) + 2 * Number(head.has(t))), 0) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  const out: T[] = [];
  let chars = 0;
  for (const { section } of scored.slice(0, PICKED)) {
    if (out.length > 0 && chars + section.text.length > PICKED_CHARS) break;
    out.push(section);
    chars += section.text.length;
  }
  return out;
}
