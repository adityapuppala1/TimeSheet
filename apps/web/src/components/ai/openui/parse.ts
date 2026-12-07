/**
 * Splits an Ask AI answer into markdown and OpenUI programs, and decides which programs are fit to
 * draw. Pure and React-free so the fallback rule is unit-testable.
 *
 * THE FALLBACK RULE: a program is rendered only if it parses with NO errors and has a root. A
 * half-valid program could draw a chart with a missing series, which reads as a real number; plain
 * markdown of the same text is always honest. Anything else goes back to the markdown renderer.
 */
import { createParser } from "@openuidev/react-lang";
import { OPENUI_FENCE } from "@timesheet/shared";

export type AnswerSegment = { kind: "markdown"; text: string } | { kind: "openui"; program: string; raw: string };

const OPEN = "```" + OPENUI_FENCE;

/** Fast path: most answers have no program, and the Ask AI feed renders every past answer. */
export function mayContainOpenUi(answer: string): boolean {
  return answer.includes(OPEN);
}

export function splitOpenUi(answer: string): AnswerSegment[] {
  const out: AnswerSegment[] = [];
  let cursor = 0;
  while (cursor < answer.length) {
    const start = answer.indexOf(OPEN, cursor);
    if (start === -1) break;
    const bodyStart = answer.indexOf("\n", start);
    const end = bodyStart === -1 ? -1 : answer.indexOf("```", bodyStart);
    // An unterminated fence is not a program yet; leave it to markdown.
    if (end === -1) break;
    if (start > cursor) out.push({ kind: "markdown", text: answer.slice(cursor, start) });
    out.push({ kind: "openui", program: answer.slice(bodyStart + 1, end).trim(), raw: answer.slice(start, end + 3) });
    cursor = end + 3;
  }
  if (cursor < answer.length) out.push({ kind: "markdown", text: answer.slice(cursor) });
  return out;
}

type Parser = { parse: (text: string) => { root: unknown; meta: { errors: unknown[] } } };

export type ProgramStatus = "ok" | "parse_error" | "no_root";

/** Why a program is or is not fit to draw. Never throws. */
export function programStatus(parser: Parser, program: string): ProgramStatus {
  if (!program) return "no_root";
  try {
    const result = parser.parse(program);
    if (result.meta.errors.length > 0) return "parse_error";
    return result.root == null ? "no_root" : "ok";
  } catch {
    return "parse_error";
  }
}

/** True when the program is safe to hand to the renderer. Never throws. */
export function isRenderable(parser: Parser, program: string): boolean {
  return programStatus(parser, program) === "ok";
}

export type RenderReport = { outcome: "rendered" } | { outcome: "fallback"; reason: "parse_error" | "no_root" };

/** What happened to an answer's programs, for the quality metrics. Null when it has none. */
export function renderReport(answer: string, parser: Parser): RenderReport | null {
  const programs = splitOpenUi(answer).filter((seg) => seg.kind === "openui");
  if (programs.length === 0) return null;
  for (const seg of programs) {
    const status = programStatus(parser, seg.program);
    if (status !== "ok") return { outcome: "fallback", reason: status };
  }
  return { outcome: "rendered" };
}

export function makeParser(library: { toJSONSchema(): unknown; root: string | undefined }): Parser {
  return createParser(library.toJSONSchema() as never, library.root) as unknown as Parser;
}

/** Markdown for the existing renderer: renderable programs removed, the rest left as-is. */
export function toSegments(answer: string, parser: Parser): AnswerSegment[] {
  if (!mayContainOpenUi(answer)) return [{ kind: "markdown", text: answer }];
  return splitOpenUi(answer).map((seg) =>
    seg.kind === "openui" && !isRenderable(parser, seg.program) ? { kind: "markdown", text: seg.raw } : seg
  );
}
