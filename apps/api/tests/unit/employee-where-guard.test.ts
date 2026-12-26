/**
 * Who is an employee has ONE answer: EMPLOYEE_WHERE / EMPLOYEE_SQL (services/people-visibility.service.ts). This test reads the HR,
 * attendance, leave, work-from-home, payroll, probation, report and Ask AI code and lists every place that picks people and names
 * neither one of the constants (nor a helper or variable made from one) nor somebody's id:
 *  - `user.findMany`, `user.count` and `user.groupBy`;
 *  - a relation filter `user: { ... }`;
 *  - raw SQL that reads the User table;
 *  - a filter on `isAgent` or "@system.local" written by hand. That is how an intake account ended up in the payroll export.
 *
 * A place that is not about who is an employee gets a line in ALLOWED: the file, a piece of its text, and the reason. Better is a constant.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
/** The code this rule is for. */
const IN_SCOPE =
  /^(services\/(hr-|hrms|attendance|leave|payroll|probation|work-from-home|wfh|comp-off|celebrations|absence|holiday|admin-summary|timesheet-analytics|workload|weekly-digest|data-transfer|exit-|missed-day|mcp-tools|ai-chat-|team-scope|practice-analytics)|controllers\/(hr|attendance|leave|payroll|team\.|timesheet|resource|dashboard)|workers\/(daily-reminder|deadline-reminder|weekly-digest|leave|attendance|hr|payroll|probation))/;

const CONSTANT = /\b(?:ACTIVE_)?EMPLOYEE_(?:WHERE|SQL)\b|\b(?:ACTIVE_)?PERSON_WHERE\b|\bCOUNTED_PEOPLE\b|\bEXTERNAL_PEOPLE\b|accountType: "EXTERNAL"/;
/** Constants for who holds a role, decides, owns or is asked: any active person. */
const ROLE_HOLDERS = /\bHR_ORG_PERSON_WHERE\b|\bHR_CHECKLIST_ACTIVE_HUMAN_WHERE\b|\bhold(?:er|ers|sRole)Where\(/;
const BY_HAND = /isAgent:\s*false|isAgent\s*=\s*(?:0|false)|@system\.local|\bSYSTEM_ACCOUNT_DOMAIN\b/;
const BY_ID = /\bid: (?:\{ in:|[A-Za-z(])|\{ id[ ,]/;

const HOLDERS = "who holds a role (approves, pays, is told): they may be external";
const ONE_PERSON = "one person by a key of theirs: what they may do is checked after";
const NAMES = "names to take out of a text before the AI reads it: everybody's";
const FORMER = "people who left, whatever their tag: retention and erasure must still reach them";
const NAME_SEARCH = "a search among rows the reader sees already";
const EVERY_CODE = "an employee code is unique over every account";

const ALLOWED: ReadonlyArray<readonly [file: string, snippet: string, reason: string]> = [
  ["controllers/attendance-settings.controller.ts", ": { id: body.managerId, ...NOT_DEACTIVATED, isAgent: false }", "the manager whose team works a shift may be external"],
  ["controllers/timesheet.controller.ts", "user: { name: { contains: search } }", NAME_SEARCH],
  ["controllers/timesheet.controller.ts", "user: { email: { contains: search } }", NAME_SEARCH],
  ["services/attendance-team.service.ts", "{ where: { holidayCalendarId: null, OR: [{ siteId: { not: null } }", "which holiday calendar an account follows: a lookup, nobody is listed"],
  ["services/data-transfer.service.ts", "{ where: { deletedAt: null }, select: { id: true, name: true, email: true, employeeCode: true", "the import reads the account type itself, to say why a row about an External person is refused"],
  ["services/hr-assets/views.ts", "{ where: { name: { contains: q } }, select: { id: true }, take: 500 }", NAME_SEARCH],
  ["services/hr-assets/views.ts", "{ id: userId, isAgent: false }", ONE_PERSON],
  ["services/hr-change/hr-change.service.ts", "return opts.includeDeleted ? { isAgent: false } : { deletedAt: null, isAgent: false };", ONE_PERSON],
  ["services/hr-change/hr-change.service.ts", "{ id: subjectUserId, isAgent: false, deletedAt: null }", ONE_PERSON],
  ["services/hr-exit-work/handover-draft.ts", "{ where: { isAgent: false }, select: { name: true } }", NAMES],
  ["services/hr-exit-work/themes.ts", "{ where: { isAgent: false }, select: { name: true } }", NAMES],
  ["services/hr-performance/ai/index.ts", "{ where: { isAgent: false }, select: { name: true } }", NAMES],
  ["services/hr-surveys/results.ts", "{ where: { isAgent: false }, select: { name: true } }", NAMES],
  ["services/hr-expenses/claim-views.ts", "{ where: { name: { contains: q } }, select: { id: true }, take: 200 }", NAME_SEARCH],
  ["services/hr-interviews/access.ts", "u.status = 'ACTIVE' AND u.deletedAt IS NULL AND u.isAgent = 0", "interviewers: they may be external"],
  ["services/hr-joining/shared.ts", "{ id: userId, deletedAt: null, isAgent: false }", ONE_PERSON],
  ["services/hr-offboarding/exit-deactivation.ts", "{ where: { ...holder, id: { not: userId } } }", HOLDERS],
  ["services/hr-offboarding/exit.service.ts", "{ where: { ...holder, id: { not: userId } } }", HOLDERS],
  ["services/hr-offboarding/exit.service.ts", "{ id: actor.id, deletedAt: null, isAgent: false }", ONE_PERSON],
  ["services/hr-organisation/number-series.service.ts", "{ employeeCode: { startsWith:", EVERY_CODE],
  ["services/hr-organisation/number-series.service.ts", "{ employeeCode: { in: candidates", EVERY_CODE],
  ["services/hr-organisation/org-shared.ts", "export const HR_ORG_PERSON_WHERE = ", "owners, heads and committee members: role holders, never a service account"],
  ["services/hr-pay/access.ts", "{ id: userId, deletedAt: null, isAgent: false, NOT:", ONE_PERSON],
  ["services/hr-pay/round-access.ts", "{ where: { managerId, deletedAt: null }, select: { id: true } }", "which lines of a pay round a manager may read: a line exists already"],
  ["services/hr-payroll/payroll-lock-flow.ts", "{ id: actor.id, status: \"ACTIVE\", deletedAt: null, isAgent: false }", HOLDERS],
  ["services/hr-payroll/payroll-self.ts", "{ id: userId, deletedAt: null, isAgent: false }", ONE_PERSON],
  ["services/hr-performance/lists.ts", "u.status = 'ACTIVE' AND u.deletedAt IS NULL AND u.isAgent = 0", "entries that are in a cycle already"],
  ["services/hr-positions/positions.service.ts", "{ id, isAgent: false }", ONE_PERSON],
  ["services/hr-private-cases/reports.service.ts", "{ id: { in: [...aboutIds] }, isAgent: false }", ONE_PERSON],
  ["services/hr-probation/review.service.ts", "{ id: userId, isAgent: false, deletedAt: null }", ONE_PERSON],
  ["services/hr-profile/email-swap.ts", "{ email: address.trim(), deletedAt: null, id: { not: userId } }", "an address is unique over every account"],
  ["services/hr-profile/profile-request.service.ts", "{ id: subjectUserId, isAgent: false, deletedAt: null }", ONE_PERSON],
  ["services/hr-profile/profile.service.ts", "const HR_PERSON = { isAgent: false, deletedAt: null }", ONE_PERSON],
  ["services/hr-profile/profile.service.ts", "q.includeInactive ? HR_PERSON : { ...NOT_DEACTIVATED, isAgent: false }", "the directory, which adds EMPLOYEE_WHERE unless other accounts are asked for"],
  ["services/hr-retention/retention-cases.ts", "{ where: await needsExitDateWhere(prisma) }", FORMER],
  ["services/hr-retention/retention-cases.ts", "{ isAgent: false, OR: [{ status: \"INACTIVE\" }", FORMER],
  ["services/hr-retention/retention-exit-date.ts", "user.findMany({ where, select: { id: true, name: true, employeeCode: true", FORMER],
  ["services/hr-retention/retention-exit-date.ts", "user.count({ where })", FORMER],
  ["services/hr-retention/retention-exit-date.ts", "const FORMER: Prisma.UserWhereInput = ", FORMER],
  ["services/hr-retention/retention-exit-date.ts", "{ id: userId, isAgent: false }", FORMER],
  ["services/team-scope.service.ts", "{ where: { managerId: user.id, deletedAt: null }, select: { id: true } }", "whose entries a manager may open: an External person's entries are theirs to approve"]
];

/* ---------- Reading the code ---------- */

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]));
}
/** Comments may name the old filter. */
const codeOf = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const OPEN = "([{";
const CLOSE = ")]}";
/** The text from an opening bracket to the one that closes it. */
function bracketed(text: string, from: number): string {
  let depth = 0;
  for (let i = from; i < text.length; i += 1) {
    if (OPEN.includes(text[i])) depth += 1;
    else if (CLOSE.includes(text[i])) depth -= 1;
    if (depth === 0) return text.slice(from, i + 1);
  }
  return text.slice(from);
}
/** An expression: up to the comma, bracket or semicolon that ends it. */
function expression(text: string, from: number, ends: string): string {
  let depth = 0;
  for (let i = from; i < text.length; i += 1) {
    if (depth === 0 && ends.includes(text[i])) return text.slice(from, i);
    if (OPEN.includes(text[i])) depth += 1;
    else if (CLOSE.includes(text[i])) depth -= 1;
    if (depth < 0) return text.slice(from, i);
  }
  return text.slice(from);
}

/** The `where` of a Prisma call: its value, or the variable of that name. "" when there is none. */
function whereOf(call: string): string {
  const at = /\bwhere\b(:?)/.exec(call);
  if (!at) return "";
  return at[1] ? expression(call, at.index + at[0].length, ",") : "where";
}

const code = new Map<string, string>();
for (const file of filesUnder(SRC)) if (file.endsWith(".ts")) code.set(relative(SRC, file).replaceAll("\\", "/"), codeOf(readFileSync(file, "utf8")));

/** Every definition of a name in a text: `const x = ...;` or `function x(...) {...}`, and what is given to it later (`x = ...;`). */
function definitions(text: string, name: string): string[] {
  const found = [...text.matchAll(new RegExp(String.raw`\bfunction ${name}\(|(?:^|[\s(])${name}(?:: [^=;\n]+)? = `, "g"))];
  return found.map((m) => {
    if (!m[0].endsWith("(")) return expression(text, m.index + m[0].length, ";");
    const args = m.index + m[0].length - 1;
    return bracketed(text, text.indexOf("{", args + bracketed(text, args).length));
  });
}
const exported = new Map<string, string>();
for (const text of code.values()) {
  for (const m of text.matchAll(/^export (?:async )?(?:const|function) (\w+)/gm)) if (!exported.has(m[1])) exported.set(m[1], definitions(text, m[1])[0] ?? "");
}

/** Does this text name a constant, itself or through the variables and helpers in it? */
function namesConstant(text: string, file: string, depth = 3): boolean {
  if (CONSTANT.test(text) || ROLE_HOLDERS.test(text)) return true;
  if (depth === 0) return false;
  const names = new Set(text.replace(/"[^"]*"/g, "").match(/(?<!\w)(?<!(?<!\.\.)\.)[A-Za-z]\w+(?!\w*:)/g) ?? []);
  return [...names].some((name) => {
    const own = definitions(code.get(file)!, name);
    const texts = own.length > 0 ? own : [exported.get(name) ?? ""];
    return texts.some((t) => t !== "" && t !== text && namesConstant(t, file, depth - 1));
  });
}
const withoutOr = (where: string) => where.replace(/\bOR: \[[^\]]*\]/g, "");
const picksPeople = (where: string, file: string) => !BY_ID.test(withoutOr(oneLine(where))) && !namesConstant(where, file);

function findingsIn(file: string, text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\.user\.(findMany|count|groupBy)\(/g)) {
    const call = bracketed(text, m.index + m[0].length - 1);
    if (picksPeople(whereOf(call), file)) out.push(`user.${m[1]}${oneLine(call)}`);
  }
  for (const m of text.matchAll(/\buser: (\{|(?!\w*SELECT)[A-Z][A-Z_]+\b)/g)) {
    const filter = m[1] === "{" ? bracketed(text, m.index + m[0].length - 1) : m[1];
    const isFilter = !/^\{\s*(?:select|include|connect|create)\b/.test(filter) && !filter.includes(";") && /\b(?:where|AND|OR|NOT|some|every|none)\b/.test(text.slice(Math.max(0, m.index - 300), m.index));
    if (isFilter && picksPeople(filter, file)) out.push(`user: ${oneLine(filter)}`);
  }
  for (const m of text.matchAll(/\b(?:FROM|JOIN) `?User`?\s[^`]*/g)) {
    if (!namesConstant(m[0], file, 0) && !/\bWHERE (?:u\.)?id = /.test(m[0])) out.push(oneLine(m[0]));
  }
  for (const line of text.split(/\r?\n/)) if (BY_HAND.test(line) && !/^\s*import\b/.test(line)) out.push(oneLine(line));
  return out;
}

const found = [...code].filter(([file]) => IN_SCOPE.test(file)).flatMap(([file, text]) => findingsIn(file, text).map((snippet) => ({ file, snippet })));
const allowed = (f: { file: string; snippet: string }) => ALLOWED.some(([file, snippet]) => f.file === file && f.snippet.includes(snippet));

describe("who is an employee is asked in one place", () => {
  it("reads the code it is about, and finds each way of picking people", () => {
    for (const file of ["services/payroll-export.service.ts", "services/mcp-tools.ts", "services/ai-chat-tools.ts", "services/team-scope.service.ts", "services/practice-analytics.service.ts"]) {
      expect(code.has(file) && IN_SCOPE.test(file), file).toBe(true);
    }
    const sample = (text: string) => findingsIn("services/leave.service.ts", text);
    expect(sample("prisma.user.findMany({ where: { deletedAt: null }, select: { id: true } })")).toHaveLength(1);
    expect(sample("prisma.user.count({ where: { deletedAt: null, OR: [{ id: me }, { managerId: me }] } })")).toHaveLength(1);
    expect(sample("prisma.user.groupBy({ by: [\"status\"] })")).toHaveLength(1);
    expect(sample("prisma.leaveRequest.count({ where: { user: { status: \"ACTIVE\" } } })")).toHaveLength(1);
    expect(sample("prisma.leaveRequest.count({ where: { user: NOT_DEACTIVATED } })")).toHaveLength(1);
    expect(sample("prisma.$queryRaw`SELECT 1 FROM Timesheet t JOIN User u ON u.id = t.userId`")).toHaveLength(1);
    expect(sample("const w = { isAgent: false };")).toHaveLength(1);

    expect(sample("prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true } })")).toEqual([]);
    expect(sample("prisma.user.findMany({ where: { managerId, ...COUNTED_PEOPLE } })")).toEqual([]);
    expect(sample("prisma.leaveRequest.findMany({ where: { userId }, include: { user: { select: { name: true } } } })")).toEqual([]);
    expect(sample("prisma.$queryRaw`SELECT 1 FROM Timesheet t JOIN User u ON u.id = t.userId WHERE ${EMPLOYEE_SQL}`")).toEqual([]);
  });

  it("no file in scope picks people without a constant, an id or a line in the list", () => {
    const wrong = found.filter((f) => !allowed(f)).map((f) => `${f.file}: ${f.snippet.slice(0, 240)}`);
    expect(wrong, "Use a constant of people-visibility.service.ts, or add a line to ALLOWED with its reason").toEqual([]);
  });

  it("the list has no line that is not needed any more", () => {
    const stale = ALLOWED.filter(([file, snippet]) => !found.some((f) => f.file === file && f.snippet.includes(snippet))).map(([file, snippet]) => `${file}: ${snippet}`);
    expect(stale).toEqual([]);
  });
});
