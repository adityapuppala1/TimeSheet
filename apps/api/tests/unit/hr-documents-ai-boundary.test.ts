/**
 * HRMS phase 3a (plan 3a D8; spec section 7): no HR document reaches any AI, search or analytics
 * feature. Not only the medical ones: Ask AI gets no HR data in v1. A source read, so a new AI tool,
 * doc-index source, search provider or analytics query that starts reading HR documents fails here
 * until someone decides, on purpose, that it may.
 *
 * Two layers:
 *   - by name: every guarded file (any path segment that is `ai` between separators, so ai-*,
 *     *-ai-*, *-ai.*, ai/..., plus agent-run*, *analytics*, search.*, *capture*) never mentions HR
 *     documents in its own text;
 *   - plan 3b D18 and plan 4a D16 add the policy library and the checklist engine (services/hr-checklists/, its
 *     routes and its four tables) to both layers; plan 4b D15 adds the pre-joiners (services/hr-pre-joiners/, their
 *     routes and the HrPreJoiner table) to both layers, and keeps services/user-create.service.ts out of the graph; plan 5 D14
 *     adds probation (services/hr-probation/, services/probation.service.ts, the probation routes and the HrProbationReview
 *     table) to both layers; plan 7 D16 adds payroll (services/hr-payroll/, payroll-export.service.ts, payroll-lock.service.ts,
 *     the payroll routes and worker, and the PayrollMonthLock / PayrollMonthSnapshot tables) to both layers;
 *   - plan 8 D8 adds the data access log (services/hr-access-report/ and its route) to both layers: no guarded module names it
 *     (MENTIONS_HR_ACCESS_LOG) or reaches it through its imports;
 *   - by import graph: starting from every guarded file, the RELATIVE imports inside src/ are
 *     followed transitively (static, re-export and dynamic `import("...")`, type-only ones included,
 *     to stay conservative), and no file reached may live under services/hr-documents/ or read the
 *     HrDocument / HrDocumentType tables through a Prisma delegate (`.hrDocument.` /
 *     `.hrDocumentType.`). That catches the indirect route the name check cannot: an AI tool that
 *     imports a helper that imports the document service.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
const MENTIONS_HR_DOCUMENTS = /hrDocument|HrDocument|hr-documents/;
/** A Prisma delegate read or write of either table, on any client (`prisma.`, `tx.`, `db.`, ...). */
const READS_HR_DOCUMENT_TABLES = /\.hrDocument(?:Type)?\s*\.\s*[a-zA-Z]+\s*\(/;
/** Plan 3b D18: the policy library (its module folder and its three tables). Never a bare `hr-policy`: the leave-policy AI
 *  draft modules (hr-policy-ai-draft*) are unrelated and stay legal. */
const MENTIONS_HR_POLICY_LIBRARY = /hr-policy-library|HrCompanyPolic|hrCompanyPolic|HrPolicyAcknowledg|hrPolicyAcknowledg/;
/** A Prisma delegate read or write of a policy library table, on any client. */
const READS_HR_POLICY_TABLES = /\.(hrCompanyPolicy(?:Version)?|hrPolicyAcknowledgement)\s*\.\s*[a-zA-Z]+\s*\(/;
/** Plan 4a D16: the checklist engine (its module folder, its controller and its four tables). */
const MENTIONS_HR_CHECKLISTS = /hr-checklists|HrChecklist|hrChecklist/;
/** A Prisma delegate read or write of a checklist table (templates, template tasks, runs, tasks), on any client. */
const READS_HR_CHECKLIST_TABLES = /\.(hrChecklist(?:Template(?:Task)?|Run|Task))\s*\.\s*[a-zA-Z]+\s*\(/;
/** Plan 4b D15: the pre-joiners (their module folder, their controller and their table). A pre-joiner is a non-user's personal data. */
const MENTIONS_HR_PRE_JOINERS = /hr-pre-joiners|HrPreJoiner|hrPreJoiner/;
/** A Prisma delegate read or write of the pre-joiner table, on any client. */
const READS_HR_PRE_JOINER_TABLE = /\.(hrPreJoiner)\s*\.\s*[a-zA-Z]+\s*\(/;
/** Plan 5 D14: probation reviews and extension requests (the module folder, its routes and the review table). Review text,
 *  ratings, recommendations and extension reasons are HR-confidential (D4). */
const MENTIONS_HR_PROBATION = /hr-probation|HrProbationReview|hrProbationReview/;
/** A Prisma delegate read or write of the review table, on any client. */
const READS_HR_PROBATION_TABLE = /\.(hrProbationReview)\s*\.\s*[a-zA-Z]+\s*\(/;
/** The probation modules no guarded module may reach: the 7.6 service (confirm note, extend reason, outcomes) and phase 5's. */
/** Task 5 review SF1: the extension reason (D4) lives in HrChangeRequest.reason, so no guarded module may read that table
 *  or reach the 1b engine. */
const READS_HR_CHANGE_TABLE = /\.(hrChangeRequest)\s*\.\s*[a-zA-Z]+\s*\(/;
const isProbationModule = (path: string) =>
  path.startsWith("services/hr-probation/") || path === "services/probation.service.ts" || path === "controllers/hr-probation.controller.ts";
/** Plan 6 D15: offboarding (exits and their interview, retention and erasure, Download my data): the module folders, their
 *  routes and workers, and the HrExit / HrRetentionCase tables. Exit reasons and interview answers are sealed HR data (D6). */
const MENTIONS_HR_OFFBOARDING = /hr-offboarding|hr-retention|hr-export|HrExit|hrExit\b|HrRetentionCase|hrRetentionCase/;
/** A Prisma delegate read or write of an exit or retention table, on any client. */
const READS_HR_OFFBOARDING_TABLES = /\.(hrExit|hrRetentionCase)\s*\.\s*[a-zA-Z]+\s*\(/;
const OFFBOARDING_FILES = new Set([
  "controllers/hr-exits.controller.ts",
  "controllers/hr-exit-requests.controller.ts",
  "controllers/hr-retention.controller.ts",
  "controllers/hr-export.controller.ts",
  "workers/hr-exit.worker.ts",
  "workers/hr-retention.worker.ts",
  // D15: the access revocation at deactivation (sessions, the feed token, delegations).
  "services/user-access.service.ts"
]);
/** Plan 7 D16: payroll (the HRMS payroll folder, the month computation and the lock, their tables). A month's figures are
 *  every person's day counts, and the lock rows carry the requester's note and the send-back reason (D4). */
const MENTIONS_HR_PAYROLL = /hr-payroll|payroll-export|payroll-lock|PayrollMonthSnapshot|PayrollMonthLock/;
/** A Prisma delegate read or write of a payroll table, on any client. */
const READS_HR_PAYROLL_TABLES = /\.(payrollMonthSnapshot|payrollMonthLock)\s*\.\s*[a-zA-Z]+\s*\(/;
const PAYROLL_FILES = new Set([
  "services/payroll-export.service.ts",
  "services/payroll-lock.service.ts",
  "controllers/hr-payroll.controller.ts",
  "controllers/hr-payroll-export.controller.ts",
  "controllers/hr-my-payroll.controller.ts",
  "workers/hr-payroll.worker.ts"
]);
const isPayrollModule = (path: string) => path.startsWith("services/hr-payroll/") || PAYROLL_FILES.has(path);
/** The ONE allowed reader of a payroll table outside payroll: the month write guard every attendance, leave and timesheet
 *  write runs (an AI action that writes a timesheet must be refused on a locked month). It reads only which months are
 *  LOCKED (`select: { month: true }`), never a figure, a note or a reason; the test below pins that. */
const PAYROLL_MONTH_GUARD = "services/payroll-month-guard.service.ts";
const readsPayroll = (file: string) => rel(file) !== PAYROLL_MONTH_GUARD && READS_HR_PAYROLL_TABLES.test(source(file));
/** Plan 8 D8: the data access log (its service folder and its route). Who revealed, opened or exported whose personal data is
 *  itself personal data; no chat answer carries it. The action NAMES live in utils/hr-audit-visibility.ts (Ask AI's audit tool
 *  imports that file to EXCLUDE them), so the graph layer is by module path. */
const MENTIONS_HR_ACCESS_LOG = /hr-access-report|access_log_/;
const isAccessReportModule = (path: string) => path.startsWith("services/hr-access-report/") || path === "controllers/hr-access-report.controller.ts";
/** Programme phase 2: positions, requisitions and approval requests (their folders, routes and tables). A justification or an
 *  approval note is about people; the job description draft gets its few facts from the requisition service. */
const MENTIONS_HR_HIRING = /hr-positions|hr-requisitions|hr-approval-requests|HrRequisition|HrApprovalRequest|HrHeadcountPlan/;
const READS_HR_HIRING_TABLES = /\.(hrPosition|hrHeadcountPlan|hrRequisition|hrApprovalRequest|hrApprovalStep)\s*\.\s*[a-zA-Z]+\s*\(/;
const isHiringModule = (path: string) => /^services\/hr-(positions|requisitions|approval-requests)\//.test(path) || /^controllers\/hr-(positions|requisitions)\.controller\.ts$/.test(path);
/** Programme phases 3 and 4: jobs, candidates, applications, their files, the careers page, interviews, feedback and offers. */
const MENTIONS_HR_RECRUITING = /hr-(?:hiring\/|hiring\.controller|careers|interviews|offers)|Hr(?:Job|Candidate|CandidateFile|CandidateNotice|Interview|Interviewer|Scorecard|Offer|OfferVersion|OfferEvent)\b|HrApplication/;
const READS_HR_RECRUITING_TABLES = /\.(hrJob|hrJobTeam|hrCandidate|hrCandidateFile|hrResumeBatch|hrResumeBatchItem|hrCandidateNotice|hrApplication|hrApplicationEvent|hrHiringSettings|hrInterview|hrInterviewer|hrScorecard|hrOffer|hrOfferVersion|hrOfferEvent|hrInterviewOfferSettings)\s*\.\s*[a-zA-Z]+\s*\(/;
const isRecruitingModule = (path: string) => /^services\/hr-(hiring|interviews|offers)\//.test(path) || /^controllers\/hr-(hiring|resume-batches|careers-public|interviews-offers|offers-public)\.controller\.ts$/.test(path);
/** The one place in hiring that calls AI. It is HR's own caller, never the other way round, so it is no root of these checks;
 *  the phase 3 tests below pin what it may read, and that no AI module reaches it. */
const HIRING_AI = "services/hr-hiring/ai/";
/** Programme phase 6: the same for reviews. */
const PERFORMANCE_AI = "services/hr-performance/ai/";
/** Programme phase 7: the support modules' AI helpers, and the two services that hand them one case or one receipt. */
const SUPPORT_AI = "services/hr-support-ai/";
const SUPPORT_AI_CALLERS = new Set(["services/hr-helpdesk/case-ai.ts", "services/hr-expenses/receipt-ai.ts"]);
const isSupportAi = (path: string) => path.startsWith(SUPPORT_AI) || SUPPORT_AI_CALLERS.has(path);
const READS_HR_SUPPORT_TABLES = /\.(hrCase\w*|hrPrivate\w*|hrCommittee\w*|hrExpense\w*|hrHelpdeskSettings|hrPolicySection|hrPolicyText)\s*\.\s*[a-zA-Z]+\s*\(/;
const isSupportModule = (path: string) => /^services\/hr-(support|support-ai|helpdesk|private-cases|expenses)\//.test(path) || /^controllers\/hr-(help|private-cases|expenses)\.controller\.ts$/.test(path);
const READS_HR_PERFORMANCE_TABLES = /\.(hrPerf[A-Z]\w*|hrImprovementPlan\w*)\s*\.\s*[a-zA-Z]+\s*\(/;
const isPerformanceModule = (path: string) => path.startsWith("services/hr-performance/") || path === "controllers/hr-performance.controller.ts";
const isOffboardingModule = (path: string) =>
  path.startsWith("services/hr-offboarding/") || path.startsWith("services/hr-retention/") || path.startsWith("services/hr-export/") || OFFBOARDING_FILES.has(path);

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === "generated") return [];
    if (statSync(full).isDirectory()) return walk(full);
    return full.endsWith(".ts") ? [full] : [];
  });
const rel = (file: string) => relative(SRC, file).split(sep).join("/");
const cache = new Map<string, string>();
const source = (file: string) => {
  let text = cache.get(file);
  if (text === undefined) {
    text = readFileSync(file, "utf8");
    cache.set(file, text);
  }
  return text;
};
const ALL = walk(SRC);

/** The AI, doc-index, search, analytics, agent-run and capture modules (plan 3a D8's list, widened). */
const GUARDED_PATTERNS: RegExp[] = [
  // `ai` as a whole segment of the path: ai-chat-tools.ts, attendance-ai-summary.ts, platform-ai.service.ts, ai/x.ts, ai.controller.ts.
  /(^|[-/._])ai[-/._]/,
  /(^|\/)agent-run[^/]*\.ts$/,
  /analytics[^/]*\.ts$/,
  /(^|\/)search\.[^/]*\.ts$/,
  // The AI improvement loop's capture and datasets.
  /capture[^/]*\.ts$/
];

function guardedFiles(): string[] {
  return ALL.filter((file) => GUARDED_PATTERNS.some((p) => p.test(rel(file))) && !rel(file).startsWith(HIRING_AI) && !rel(file).startsWith(PERFORMANCE_AI) && !isSupportAi(rel(file)));
}

/** Every relative module specifier of a file: `from "..."`, `import "..."` and `import("...")`. */
function relativeImports(file: string): string[] {
  const text = source(file);
  const specs = new Set<string>();
  for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+)["']/g)) specs.add(m[1]);
  return [...specs];
}

/** A relative specifier to its .ts file under src/, or null when it leaves src/ or names no file. */
function resolveImport(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  const candidates = [base.replace(/\.js$/, ".ts"), `${base}.ts`, join(base, "index.ts"), base];
  for (const c of candidates) {
    if (c.endsWith(".ts") && existsSync(c) && statSync(c).isFile()) return relative(SRC, c).startsWith("..") ? null : c;
  }
  return null;
}

/** Every src/ file reachable from `roots` through relative imports, with one importer chain each (for the failure message). */
function reachable(roots: string[]): Map<string, string[]> {
  const chain = new Map<string, string[]>(roots.map((r) => [r, [rel(r)]]));
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.shift()!;
    for (const spec of relativeImports(file)) {
      const next = resolveImport(file, spec);
      if (!next || chain.has(next)) continue;
      chain.set(next, [...chain.get(file)!, rel(next)]);
      queue.push(next);
    }
  }
  return chain;
}

/** The body of withDocIndexHook in config/prisma.ts (the rest of that file names HrDocument in the omit list, on purpose). */
function docIndexHookBody(): string {
  const text = source(join(SRC, "config/prisma.ts"));
  const start = text.indexOf("function withDocIndexHook(");
  expect(start, "withDocIndexHook not found in config/prisma.ts").toBeGreaterThan(-1);
  // Up to the next top-level declaration.
  const rest = text.slice(start);
  const end = rest.search(/\n(?:interface|function|const|export|let|class) /);
  return end === -1 ? rest : rest.slice(0, end);
}

describe("HR documents never reach AI, search or analytics (D8)", () => {
  it("the guarded-file pattern matches ai segments anywhere in a name, and not words that merely contain 'ai'", () => {
    const guarded = (path: string) => GUARDED_PATTERNS.some((p) => p.test(path));
    for (const yes of [
      "services/ai-chat-tools.ts",
      "services/attendance-ai-summary.service.ts",
      "services/attendance-ai-summary.ts",
      "services/platform-ai.service.ts",
      "controllers/ai.controller.ts",
      "services/ai/provider.ts",
      "services/thing-ai.ts",
      "services/agent-run.service.ts",
      "workers/agent-run.worker.ts",
      "services/leave-analytics.ts",
      "services/search.service.ts",
      "utils/ai-capture.ts"
    ]) {
      expect(guarded(yes), yes).toBe(true);
    }
    for (const no of ["services/email.service.ts", "services/detail.ts", "services/maintenance.service.ts", "services/hr-documents/document.service.ts"]) {
      expect(guarded(no), no).toBe(false);
    }
  });

  it("no AI, doc-index, search, analytics, agent-run or capture module mentions HR documents", () => {
    const files = guardedFiles();
    // The list is real: it finds the modules it is meant to guard.
    const names = files.map(rel);
    for (const expected of [
      "services/ai-chat-tools.ts",
      "services/ai-chat-admin-tools.ts",
      "services/ai-doc-index.service.ts",
      "services/search.service.ts",
      "services/attendance-ai-summary.service.ts",
      "services/platform-ai.service.ts",
      "services/agent-run.service.ts",
      "workers/ai-doc-index.worker.ts",
      "workers/agent-run.worker.ts",
      "controllers/ai-chat.controller.ts",
      "controllers/ai.controller.ts",
      "controllers/agent-run.controller.ts",
      "controllers/search.controller.ts"
    ]) {
      expect(names).toContain(expected);
    }
    expect(names.some((n) => n.includes("analytics"))).toBe(true);
    const offenders = files.filter((file) => MENTIONS_HR_DOCUMENTS.test(source(file))).map(rel);
    expect(offenders).toEqual([]);
    expect(docIndexHookBody()).toContain("ticketComment");
    expect(MENTIONS_HR_DOCUMENTS.test(docIndexHookBody())).toBe(false);
  });

  it("no guarded module reaches services/hr-documents/, or any module that reads the HrDocument tables, through its imports", () => {
    const graph = reachable(guardedFiles());
    // The walk is real: it follows imports well past the roots (ai-chat-tools reaches its tool files and the Prisma client).
    expect(graph.has(join(SRC, "services/ai-chat-admin-tools.ts"))).toBe(true);
    expect(graph.has(join(SRC, "config/prisma.ts"))).toBe(true);
    expect(graph.size).toBeGreaterThan(guardedFiles().length);
    const offenders = [...graph.entries()]
      .filter(([file]) => rel(file).startsWith("services/hr-documents/") || READS_HR_DOCUMENT_TABLES.test(source(file)))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("the import-graph check would catch an indirect route (self-test of the resolver and the table pattern)", () => {
    const service = join(SRC, "services/hr-documents/document.service.ts");
    // The document service itself reads the tables, and is reachable from a file that imports it.
    expect(READS_HR_DOCUMENT_TABLES.test(source(service))).toBe(true);
    expect(resolveImport(join(SRC, "services/x.ts"), "./hr-documents/document.service.js")).toBe(service);
    expect(resolveImport(join(SRC, "services/x.ts"), "../../../outside.js")).toBeNull();
    expect(READS_HR_DOCUMENT_TABLES.test("await tx.hrDocumentType.findUnique({ where })")).toBe(true);
    expect(READS_HR_DOCUMENT_TABLES.test("const HR_DOCUMENT_ENTITY = \"HrDocument\";")).toBe(false);
  });

  it("the HR policy AI draft (hr-policy-ai-draft*.ts) does not import anything under services/hr-documents", () => {
    const drafts = ALL.filter((file) => /^services\/hr-policy-ai-draft[^/]*\.ts$/.test(rel(file)));
    expect(drafts.length).toBeGreaterThan(0);
    for (const file of drafts) expect(MENTIONS_HR_DOCUMENTS.test(source(file)), rel(file)).toBe(false);
  });

  it("plan 3b D18: no AI, doc-index, search, analytics, agent-run or capture module mentions the policy library or its tables", () => {
    const offenders = guardedFiles()
      .filter((file) => MENTIONS_HR_POLICY_LIBRARY.test(source(file)))
      .map(rel);
    expect(offenders).toEqual([]);
    expect(MENTIONS_HR_POLICY_LIBRARY.test(docIndexHookBody())).toBe(false);
  });

  it("plan 3b D18: no guarded module reaches services/hr-policy-library/, or any module that reads the policy tables, through its imports", () => {
    const graph = reachable(guardedFiles());
    const offenders = [...graph.entries()]
      .filter(([file]) => rel(file).startsWith("services/hr-policy-library/") || READS_HR_POLICY_TABLES.test(source(file)))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("plan 3b D18: the policy patterns catch the library and its tables, and not the leave-policy AI draft", () => {
    const service = join(SRC, "services/hr-policy-library/policy.service.ts");
    expect(READS_HR_POLICY_TABLES.test(source(service))).toBe(true);
    expect(MENTIONS_HR_POLICY_LIBRARY.test(source(service))).toBe(true);
    expect(resolveImport(join(SRC, "services/x.ts"), "./hr-policy-library/policy.service.js")).toBe(service);
    for (const read of [
      "await tx.hrCompanyPolicy.findUnique({ where })",
      "db.hrCompanyPolicyVersion.create({ data })",
      "prisma.hrPolicyAcknowledgement .findMany({})",
      "import { x } from \"./hr-policy-library/acknowledgement.service.js\";"
    ]) {
      expect(READS_HR_POLICY_TABLES.test(read) || MENTIONS_HR_POLICY_LIBRARY.test(read), read).toBe(true);
    }
    for (const legal of ["services/hr-policy-ai-draft.service.ts", "hr-policy-ai-draft-prompt", "const HR_POLICY_ENTITY = \"x\";"]) {
      expect(MENTIONS_HR_POLICY_LIBRARY.test(legal) || READS_HR_POLICY_TABLES.test(legal), legal).toBe(false);
    }
  });

  it("plan 3b D18: the HR policy AI draft (hr-policy-ai-draft*.ts) reaches nothing under services/hr-policy-library/", () => {
    const drafts = ALL.filter((file) => /^services\/hr-policy-ai-draft[^/]*\.ts$/.test(rel(file)));
    expect(drafts.length).toBeGreaterThan(0);
    const graph = reachable(drafts);
    const offenders = [...graph.entries()]
      .filter(([file]) => rel(file).startsWith("services/hr-policy-library/") || READS_HR_POLICY_TABLES.test(source(file)))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
    // The drafts' own text never names the library either (config/prisma.ts, which they reach, names its tables in the omit list on purpose).
    for (const file of drafts) expect(MENTIONS_HR_POLICY_LIBRARY.test(source(file)), rel(file)).toBe(false);
  });

  it("plan 4a D16: no AI, doc-index, search, analytics, agent-run or capture module mentions the checklists or their tables", () => {
    const offenders = guardedFiles()
      .filter((file) => MENTIONS_HR_CHECKLISTS.test(source(file)))
      .map(rel);
    expect(offenders).toEqual([]);
    expect(MENTIONS_HR_CHECKLISTS.test(docIndexHookBody())).toBe(false);
  });

  it("plan 4a D16: no guarded module reaches services/hr-checklists/, the checklist routes, or any module that reads the checklist tables, through its imports", () => {
    const graph = reachable(guardedFiles());
    const offenders = [...graph.entries()]
      .filter(
        ([file]) =>
          rel(file).startsWith("services/hr-checklists/") || rel(file) === "controllers/hr-checklists.controller.ts" || READS_HR_CHECKLIST_TABLES.test(source(file))
      )
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("plan 4a D16: the checklist patterns catch the engine, its routes and its four tables, and not unrelated words", () => {
    const service = join(SRC, "services/hr-checklists/task.service.ts");
    expect(READS_HR_CHECKLIST_TABLES.test(source(service))).toBe(true);
    expect(MENTIONS_HR_CHECKLISTS.test(source(service))).toBe(true);
    expect(MENTIONS_HR_CHECKLISTS.test(source(join(SRC, "controllers/hr-checklists.controller.ts")))).toBe(true);
    expect(resolveImport(join(SRC, "services/x.ts"), "./hr-checklists/run.service.js")).toBe(join(SRC, "services/hr-checklists/run.service.ts"));
    for (const read of [
      "await tx.hrChecklistTemplate.findUnique({ where })",
      "db.hrChecklistTemplateTask.deleteMany({ where })",
      "prisma.hrChecklistRun .findMany({})",
      "l.tx.hrChecklistTask.update({ where, data })"
    ]) {
      expect(READS_HR_CHECKLIST_TABLES.test(read), read).toBe(true);
    }
    for (const mention of ['import { x } from "./hr-checklists/run.service.js";', "type HrChecklistRunView", "hrChecklistsApi"]) {
      expect(MENTIONS_HR_CHECKLISTS.test(mention), mention).toBe(true);
    }
    for (const legal of ["services/checklist.ts", "const CHECKLIST = 1;", "prisma.timesheet.findMany({})", "hr.checklist_assigned"]) {
      expect(MENTIONS_HR_CHECKLISTS.test(legal) || READS_HR_CHECKLIST_TABLES.test(legal), legal).toBe(false);
    }
  });

  it("plan 4a D16: the HR policy AI draft (hr-policy-ai-draft*.ts) reaches nothing under services/hr-checklists/", () => {
    const drafts = ALL.filter((file) => /^services\/hr-policy-ai-draft[^/]*\.ts$/.test(rel(file)));
    expect(drafts.length).toBeGreaterThan(0);
    const graph = reachable(drafts);
    const offenders = [...graph.entries()]
      .filter(([file]) => rel(file).startsWith("services/hr-checklists/") || READS_HR_CHECKLIST_TABLES.test(source(file)))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("plan 4b D15: no AI, doc-index, search, analytics, agent-run or capture module mentions the pre-joiners or their table", () => {
    const offenders = guardedFiles()
      .filter((file) => MENTIONS_HR_PRE_JOINERS.test(source(file)))
      .map(rel);
    expect(offenders).toEqual([]);
    expect(MENTIONS_HR_PRE_JOINERS.test(docIndexHookBody())).toBe(false);
  });

  it("plan 4b D15: no guarded module reaches services/hr-pre-joiners/, the pre-joiner routes, or any module that reads the HrPreJoiner table, through its imports", () => {
    const graph = reachable(guardedFiles());
    const offenders = [...graph.entries()]
      .filter(
        ([file]) =>
          rel(file).startsWith("services/hr-pre-joiners/") || rel(file) === "controllers/hr-pre-joiners.controller.ts" || READS_HR_PRE_JOINER_TABLE.test(source(file))
      )
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("plan 4b D15: no guarded module imports services/user-create.service.ts, directly or through its imports", () => {
    const createService = join(SRC, "services/user-create.service.ts");
    expect(existsSync(createService)).toBe(true);
    const graph = reachable(guardedFiles());
    expect(graph.has(createService) ? graph.get(createService)!.join(" -> ") : null).toBeNull();
  });

  it("plan 4b D15: the pre-joiner patterns catch the module, its routes and its table, and not unrelated words", () => {
    const service = join(SRC, "services/hr-pre-joiners/pre-joiner.service.ts");
    expect(READS_HR_PRE_JOINER_TABLE.test(source(join(SRC, "services/hr-pre-joiners/pre-joiner-views.ts")))).toBe(true);
    expect(MENTIONS_HR_PRE_JOINERS.test(source(service))).toBe(true);
    expect(MENTIONS_HR_PRE_JOINERS.test(source(join(SRC, "controllers/hr-pre-joiners.controller.ts")))).toBe(true);
    expect(resolveImport(join(SRC, "services/x.ts"), "./hr-pre-joiners/pre-joiner.service.js")).toBe(service);
    for (const read of ["await tx.hrPreJoiner.findUnique({ where })", "prisma.hrPreJoiner .findMany({})", "db.hrPreJoiner.update({ where, data })"]) {
      expect(READS_HR_PRE_JOINER_TABLE.test(read), read).toBe(true);
    }
    for (const mention of ['import { x } from "./hr-pre-joiners/pre-joiner-views.js";', "type HrPreJoinerView", "hrPreJoinersApi"]) {
      expect(MENTIONS_HR_PRE_JOINERS.test(mention), mention).toBe(true);
    }
    for (const legal of ["const joiner = 1;", "prisma.user.findMany({})", "hr.pre_joiner_created", "preJoinerId"]) {
      expect(MENTIONS_HR_PRE_JOINERS.test(legal) || READS_HR_PRE_JOINER_TABLE.test(legal), legal).toBe(false);
    }
  });

  it("plan 4b D15: the HR policy AI draft (hr-policy-ai-draft*.ts) reaches nothing under services/hr-pre-joiners/ and not the createUser service", () => {
    const drafts = ALL.filter((file) => /^services\/hr-policy-ai-draft[^/]*\.ts$/.test(rel(file)));
    expect(drafts.length).toBeGreaterThan(0);
    const graph = reachable(drafts);
    const offenders = [...graph.entries()]
      .filter(([file]) => rel(file).startsWith("services/hr-pre-joiners/") || rel(file) === "services/user-create.service.ts" || READS_HR_PRE_JOINER_TABLE.test(source(file)))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("programme phase 2: no guarded module mentions, reaches or reads positions, requisitions or approval requests", () => {
    // hr-organisation/ai-features.ts is HR's own caller of the AI service, never the other way round.
    const guarded = guardedFiles().filter((file) => !rel(file).startsWith("services/hr-organisation/"));
    expect(guarded.filter((file) => MENTIONS_HR_HIRING.test(source(file))).map(rel)).toEqual([]);
    expect(MENTIONS_HR_HIRING.test(docIndexHookBody())).toBe(false);
    const offenders = [...reachable(guarded).entries()].filter(([file]) => isHiringModule(rel(file)) || READS_HR_HIRING_TABLES.test(source(file)));
    expect(offenders.map(([, path]) => path.join(" -> "))).toEqual([]);
    // The patterns are real.
    for (const path of ["services/hr-requisitions/requisitions.service.ts", "services/hr-positions/positions.service.ts", "services/hr-approval-requests/approval-requests.service.ts"]) {
      const text = source(join(SRC, path));
      expect([isHiringModule(path), MENTIONS_HR_HIRING.test(text), READS_HR_HIRING_TABLES.test(text)], path).toEqual([true, true, true]);
    }
  });

  it("programme phase 3: no guarded module mentions, reaches or reads jobs, candidates, applications or their files", () => {
    const guarded = guardedFiles();
    expect(guarded.filter((file) => MENTIONS_HR_RECRUITING.test(source(file)) && !rel(file).startsWith("services/hr-organisation/")).map(rel)).toEqual([]);
    expect(MENTIONS_HR_RECRUITING.test(docIndexHookBody())).toBe(false);
    const offenders = [...reachable(guarded).entries()].filter(([file]) => isRecruitingModule(rel(file)) || READS_HR_RECRUITING_TABLES.test(source(file)));
    expect(offenders.map(([, path]) => path.join(" -> "))).toEqual([]);
    // The patterns are real.
    for (const path of ["services/hr-hiring/intake.ts", "services/hr-hiring/files.ts", "services/hr-interviews/feedback.service.ts", "services/hr-offers/offers.service.ts"]) {
      const text = source(join(SRC, path));
      expect([isRecruitingModule(path), READS_HR_RECRUITING_TABLES.test(text)], path).toEqual([true, true]);
    }
  });

  it("programme phase 3: hiring's own AI caller reads only what the résumé helpers need, writes nothing, and is hiring's only one", () => {
    const text = ALL.filter((file) => rel(file).startsWith(HIRING_AI)).map(source).join("\n");
    expect(new Set([...text.matchAll(/prisma\.(\w+)\.(\w+)/g)].map(([, table, call]) => `${table}.${call}`))).toEqual(new Set(["hrApplication.findUnique", "hrJob.findUnique", "hrCandidate.findUnique"]));
    expect(text).not.toMatch(/\$transaction|\$queryRaw|\$executeRaw|expectedPay|answers:|referralNote|rejectionReason|hrApplicationEvent/);
    const callers = ALL.filter((file) => isRecruitingModule(rel(file)) && relativeImports(file).some((spec) => /\/ai\.service\.js$/.test(spec)));
    expect(callers.map(rel)).toEqual([`${HIRING_AI}index.ts`]);
  });

  it("programme phase 6: no guarded module reaches or reads goals, reviews, feedback or improvement plans", () => {
    const offenders = [...reachable(guardedFiles()).entries()].filter(([file]) => isPerformanceModule(rel(file)) || READS_HR_PERFORMANCE_TABLES.test(source(file)));
    expect(offenders.map(([, path]) => path.join(" -> "))).toEqual([]);
    for (const path of ["services/hr-performance/reviews.service.ts", "services/hr-performance/plans.service.ts"]) {
      expect([isPerformanceModule(path), READS_HR_PERFORMANCE_TABLES.test(source(join(SRC, path)))], path).toEqual([true, true]);
    }
  });

  it("programme phase 6: the performance helpers read goals, check-ins and the two reviews' words only, write nothing, and are the module's only AI callers", () => {
    // Without the comments, which name what is never read.
    const text = ALL.filter((file) => rel(file).startsWith(PERFORMANCE_AI)).map((file) => source(file).replaceAll(/\/\*[^]*?\*\//g, "")).join("\n");
    expect(new Set([...text.matchAll(/prisma\.(\w+)\.(\w+)/g)].map(([, table, call]) => `${table}.${call}`))).toEqual(
      new Set(["hrPerfSheet.findUnique", "hrPerfCheckIn.findMany", "hrPerfReview.findUnique", "user.findMany"])
    );
    // No score, rating, promotion, peer feedback, calibration or HR note, and nobody else's entry to compare with.
    expect(text).not.toMatch(/\$transaction|\$queryRaw|\$executeRaw|score: true|finalRating|\.rating|promotion|hrPerfPeer|calibration(?!,)|hrNotes|hrPerfEntry\b/);
    const callers = ALL.filter((file) => isPerformanceModule(rel(file)) && relativeImports(file).some((spec) => /\/ai\.service\.js$/.test(spec)));
    expect(callers.map(rel)).toEqual([`${PERFORMANCE_AI}index.ts`]);
  });

  it("programme phase 7: no guarded module reaches or reads HR cases, private reports, the committee, expenses or the policy texts", () => {
    // The project budget is what Portfolio and the risk score read: a sum of approved claims per project and currency, no person.
    const BUDGET = "services/budget.service.ts";
    const offenders = [...reachable(guardedFiles()).entries()].filter(([file]) => isSupportModule(rel(file)) || (rel(file) !== BUDGET && READS_HR_SUPPORT_TABLES.test(source(file))));
    expect(offenders.map(([, path]) => path.join(" -> "))).toEqual([]);
    const budget = source(join(SRC, BUDGET));
    expect([...budget.matchAll(/\.(hr[A-Z]\w*)\s*\.\s*(\w+)/g)].map(([, table, call]) => `${table}.${call}`)).toEqual(["hrExpenseClaim.groupBy"]);
    for (const path of ["services/hr-helpdesk/cases.service.ts", "services/hr-private-cases/records.ts", "services/hr-expenses/claims.service.ts"]) {
      expect([isSupportModule(path), READS_HR_SUPPORT_TABLES.test(source(join(SRC, path)))], path).toEqual([true, true]);
    }
  });

  it("programme phase 7: the helpers read published policies only, their callers one case or one receipt, and nothing of theirs reaches a private report", () => {
    const text = ALL.filter((file) => rel(file).startsWith(SUPPORT_AI)).map(source).join("\n");
    expect(new Set([...text.matchAll(/(?:prisma|tx)\.(\w+)\.(\w+)/g)].map(([, table]) => table))).toEqual(new Set(["hrCompanyPolicy", "hrCompanyPolicyVersion", "hrDocument", "hrPolicySection", "hrPolicyText", "user"]));
    const callers = [...SUPPORT_AI_CALLERS].map((p) => source(join(SRC, p))).join("\n");
    expect(new Set([...callers.matchAll(/prisma\.(\w+)\.(\w+)/g)].map(([, table, call]) => `${table}.${call}`))).toEqual(new Set(["hrCase.findUniqueOrThrow", "hrExpenseLine.findUnique", "hrExpenseReceipt.findFirst"]));
    const reached = [...reachable(ALL.filter((file) => isSupportAi(rel(file)))).entries()].filter(([file]) => rel(file).startsWith("services/hr-private-cases/"));
    expect(reached.map(([, path]) => path.join(" -> "))).toEqual([]);
    const aiCallers = ALL.filter((file) => isSupportModule(rel(file)) && relativeImports(file).some((spec) => /\/ai\.service\.js$/.test(spec)));
    expect(aiCallers.map(rel)).toEqual([`${SUPPORT_AI}index.ts`]);
  });

  it("plan 5 D14: no AI, doc-index, search, analytics, agent-run or capture module mentions probation reviews or their table", () => {
    const offenders = guardedFiles()
      .filter((file) => MENTIONS_HR_PROBATION.test(source(file)))
      .map(rel);
    expect(offenders).toEqual([]);
    expect(MENTIONS_HR_PROBATION.test(docIndexHookBody())).toBe(false);
  });

  it("plan 5 D14: no guarded module reaches services/probation.service.ts, services/hr-probation/, the probation routes, or any module that reads the review table, through its imports", () => {
    const graph = reachable(guardedFiles());
    const offenders = [...graph.entries()]
      .filter(([file]) => isProbationModule(rel(file)) || READS_HR_PROBATION_TABLE.test(source(file)))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("plan 5 D14 (Task 5 review SF1): no guarded module reaches services/hr-change/ or reads HrChangeRequest, where extension reasons live", () => {
    const graph = reachable(guardedFiles());
    const offenders = [...graph.entries()]
      .filter(([file]) => rel(file).startsWith("services/hr-change/") || READS_HR_CHANGE_TABLE.test(source(file)))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
    expect(READS_HR_CHANGE_TABLE.test("await tx.hrChangeRequest.findMany({")).toBe(true);
    expect(READS_HR_CHANGE_TABLE.test("hrChangeRequestCount")).toBe(false);
  });

  it("plan 5 D14: the probation patterns catch the module, the 7.6 service, the routes and the table, and not unrelated words", () => {
    const review = join(SRC, "services/hr-probation/review.service.ts");
    expect(READS_HR_PROBATION_TABLE.test(source(review))).toBe(true);
    expect(MENTIONS_HR_PROBATION.test(source(join(SRC, "controllers/hr-probation.controller.ts")))).toBe(true);
    // review.service.ts imports the 7.6 service: the graph walk reaches it from there, and the 7.6 service reaches hr-probation/.
    expect(reachable([review]).has(join(SRC, "services/probation.service.ts"))).toBe(true);
    expect(reachable([join(SRC, "services/probation.service.ts")]).has(join(SRC, "services/hr-probation/review-summary.ts"))).toBe(true);
    for (const path of ["services/probation.service.ts", "services/hr-probation/review.service.ts", "services/hr-probation/probation-extend.handler.ts", "controllers/hr-probation.controller.ts"]) {
      expect(isProbationModule(path), path).toBe(true);
    }
    expect(resolveImport(join(SRC, "services/x.ts"), "./hr-probation/review.service.js")).toBe(review);
    for (const read of ["await tx.hrProbationReview.updateMany({ where })", "prisma.hrProbationReview .findMany({})", "db.hrProbationReview.create({ data })"]) {
      expect(READS_HR_PROBATION_TABLE.test(read), read).toBe(true);
    }
    for (const mention of ['import { x } from "./hr-probation/review.service.js";', "type HrProbationReviewView", "hrProbationReviewSubmitSchema"]) {
      expect(MENTIONS_HR_PROBATION.test(mention), mention).toBe(true);
    }
    for (const legal of ["const probation = 1;", "prisma.user.findMany({})", "hr.probation_extended", "probationEndDate", "services/probation-reminder.ts"]) {
      expect(MENTIONS_HR_PROBATION.test(legal) || READS_HR_PROBATION_TABLE.test(legal) || isProbationModule(legal), legal).toBe(false);
    }
  });

  it("plan 5 D14: the HR policy AI draft (hr-policy-ai-draft*.ts) reaches nothing of probation", () => {
    const drafts = ALL.filter((file) => /^services\/hr-policy-ai-draft[^/]*\.ts$/.test(rel(file)));
    expect(drafts.length).toBeGreaterThan(0);
    const graph = reachable(drafts);
    const offenders = [...graph.entries()]
      .filter(([file]) => isProbationModule(rel(file)) || READS_HR_PROBATION_TABLE.test(source(file)))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("plan 6 D15: no AI, doc-index, search, analytics, agent-run or capture module mentions exits, retention, the export or their tables", () => {
    const offenders = guardedFiles()
      .filter((file) => MENTIONS_HR_OFFBOARDING.test(source(file)))
      .map(rel);
    expect(offenders).toEqual([]);
    expect(MENTIONS_HR_OFFBOARDING.test(docIndexHookBody())).toBe(false);
  });

  it("plan 6 D15: no guarded module reaches services/hr-offboarding/, hr-retention/, hr-export/, their routes or workers, or any module that reads HrExit or HrRetentionCase, through its imports", () => {
    const graph = reachable(guardedFiles());
    const offenders = [...graph.entries()]
      .filter(([file]) => isOffboardingModule(rel(file)) || READS_HR_OFFBOARDING_TABLES.test(source(file)))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("plan 6 D15: the HR policy AI draft (hr-policy-ai-draft*.ts) reaches nothing of offboarding", () => {
    const drafts = ALL.filter((file) => /^services\/hr-policy-ai-draft[^/]*\.ts$/.test(rel(file)));
    expect(drafts.length).toBeGreaterThan(0);
    const offenders = [...reachable(drafts).entries()]
      .filter(([file]) => isOffboardingModule(rel(file)) || READS_HR_OFFBOARDING_TABLES.test(source(file)))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("plan 6 D15: the offboarding patterns catch the modules, the routes, the workers and the tables, and not unrelated words", () => {
    const views = join(SRC, "services/hr-offboarding/exit-views.ts");
    expect(READS_HR_OFFBOARDING_TABLES.test(source(views))).toBe(true);
    expect(READS_HR_OFFBOARDING_TABLES.test(source(join(SRC, "services/hr-retention/retention-cases.ts")))).toBe(true);
    for (const path of [...OFFBOARDING_FILES, "services/hr-offboarding/exit.service.ts", "services/hr-retention/anonymiser.ts", "services/hr-export/export.service.ts"]) {
      expect(isOffboardingModule(path), path).toBe(true);
      expect(existsSync(join(SRC, path)), path).toBe(true);
    }
    // The export controller reaches the export service, which reaches the sealed exit reader.
    expect(reachable([join(SRC, "controllers/hr-export.controller.ts")]).has(views)).toBe(true);
    expect(resolveImport(join(SRC, "services/x.ts"), "./hr-export/export.service.js")).toBe(join(SRC, "services/hr-export/export.service.ts"));
    for (const read of ["await tx.hrExit.findFirst({ where })", "prisma.hrRetentionCase .updateMany({})", "db.hrExit.create({ data })"]) {
      expect(READS_HR_OFFBOARDING_TABLES.test(read), read).toBe(true);
    }
    for (const mention of ['import { x } from "../hr-export/export.service.js";', "type HrExitView", "HrRetentionCase", "hr-retention.worker"]) {
      expect(MENTIONS_HR_OFFBOARDING.test(mention), mention).toBe(true);
    }
    for (const legal of ["const exit = 1;", "process.exit(1)", "hr.exit_submitted", "dataRetentionDays", "prisma.user.findMany({})", "services/exit-intent.ts"]) {
      expect(MENTIONS_HR_OFFBOARDING.test(legal) || READS_HR_OFFBOARDING_TABLES.test(legal) || isOffboardingModule(legal), legal).toBe(false);
    }
  });

  it("plan 7 D16: no AI, doc-index, search, analytics, agent-run or capture module mentions payroll's modules or tables", () => {
    const offenders = guardedFiles()
      .filter((file) => MENTIONS_HR_PAYROLL.test(source(file)) || READS_HR_PAYROLL_TABLES.test(source(file)))
      .map(rel);
    expect(offenders).toEqual([]);
    expect(MENTIONS_HR_PAYROLL.test(docIndexHookBody())).toBe(false);
  });

  it("plan 7 D16: no guarded module reaches services/hr-payroll/, payroll-export.service.ts, payroll-lock.service.ts, the payroll routes or worker, or any module that reads the payroll tables, through its imports", () => {
    const graph = reachable(guardedFiles());
    const offenders = [...graph.entries()]
      .filter(([file]) => isPayrollModule(rel(file)) || readsPayroll(file))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("plan 7 D16: the HR policy AI draft (hr-policy-ai-draft*.ts) reaches nothing of payroll", () => {
    const drafts = ALL.filter((file) => /^services\/hr-policy-ai-draft[^/]*\.ts$/.test(rel(file)));
    expect(drafts.length).toBeGreaterThan(0);
    const offenders = [...reachable(drafts).entries()]
      .filter(([file]) => isPayrollModule(rel(file)) || readsPayroll(file))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("plan 7 D16: the month write guard, the one payroll-table reader guarded modules may reach, reads only which months are locked", () => {
    const guard = source(join(SRC, PAYROLL_MONTH_GUARD));
    const reads = [...guard.matchAll(/\.(payrollMonthSnapshot|payrollMonthLock)\s*\.\s*([a-zA-Z]+)\s*\(([^;]*)/g)];
    expect(reads.length).toBeGreaterThan(0);
    for (const [, table, method, args] of reads) {
      expect(["findMany", "findFirst", "findUnique", "count"], method).toContain(method);
      // Which months are locked, and which of them two people locked: ids, never a figure of a snapshot.
      const columns = [...(/select:\s*\{([^}]*)\}/.exec(args)?.[1] ?? "everything").matchAll(/\w+(?=\s*:|$)/g)].map((m) => m[0]);
      const allowed = table === "payrollMonthSnapshot" ? ["id"] : ["month", "snapshotId", "lockRequestedById"];
      expect(columns.filter((c) => !allowed.includes(c)), args).toEqual([]);
    }
    // Nothing it imports, directly or not, is a payroll module or reads a payroll table.
    const reached = [...reachable([join(SRC, PAYROLL_MONTH_GUARD)]).keys()].filter((f) => rel(f) !== PAYROLL_MONTH_GUARD);
    expect(reached.filter((f) => isPayrollModule(rel(f)) || readsPayroll(f)).map(rel)).toEqual([]);
  });

  it("plan 7 D16: the payroll patterns catch the modules, the routes, the worker and the tables, and not unrelated words", () => {
    const self = join(SRC, "services/hr-payroll/payroll-self.ts");
    expect(READS_HR_PAYROLL_TABLES.test(source(self))).toBe(true);
    expect(READS_HR_PAYROLL_TABLES.test(source(join(SRC, "services/payroll-lock.service.ts")))).toBe(true);
    for (const path of [...PAYROLL_FILES, "services/hr-payroll/payroll-self.ts", "services/hr-payroll/payroll-lock-flow.ts", "services/hr-payroll/payroll-render.ts"]) {
      expect(isPayrollModule(path), path).toBe(true);
      expect(existsSync(join(SRC, path)), path).toBe(true);
    }
    // The self route reaches the self view, which reads the snapshots; Download my data reaches it too.
    expect(reachable([join(SRC, "controllers/hr-my-payroll.controller.ts")]).has(self)).toBe(true);
    expect(reachable([join(SRC, "controllers/hr-export.controller.ts")]).has(self)).toBe(true);
    for (const read of ["await tx.payrollMonthLock.findUnique({ where })", "prisma.payrollMonthSnapshot .findMany({})", "db.payrollMonthLock.updateMany({ data })"]) {
      expect(READS_HR_PAYROLL_TABLES.test(read), read).toBe(true);
    }
    for (const mention of ['import { x } from "../payroll-lock.service.js";', 'from "./hr-payroll/payroll-self.js"', "type PayrollMonthSnapshot", "PayrollMonthLock", "payroll-export.service"]) {
      expect(MENTIONS_HR_PAYROLL.test(mention), mention).toBe(true);
    }
    for (const legal of ["const payroll = 1;", "payrollLockEnabled", "hr.payroll_exported", "attendance-payroll-ready", "prisma.user.findMany({})", "services/payroll-month-guard.service.ts"]) {
      expect(MENTIONS_HR_PAYROLL.test(legal) || READS_HR_PAYROLL_TABLES.test(legal) || isPayrollModule(legal), legal).toBe(false);
    }
  });

  it("services/hr-payroll, payroll-export.service.ts, payroll-lock.service.ts and the payroll routes and worker import nothing from an ai-* module", () => {
    const own = ALL.filter((file) => isPayrollModule(rel(file)));
    expect(own.map(rel)).toEqual(expect.arrayContaining(["services/hr-payroll/payroll-self.ts", "services/hr-payroll/payroll-lock-flow.ts", ...PAYROLL_FILES]));
    for (const file of own) {
      const imports = [...source(file).matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)].map((m) => m[1]);
      expect(
        imports.filter((spec) => /(^|[-/._])ai[-/._]/.test(spec)),
        rel(file)
      ).toEqual([]);
    }
  });

  it("services/hr-offboarding, hr-retention, hr-export and their routes and workers import nothing from an ai-* module", () => {
    const own = ALL.filter((file) => isOffboardingModule(rel(file)));
    expect(own.map(rel)).toEqual(expect.arrayContaining(["services/hr-offboarding/exit.service.ts", "services/hr-retention/anonymiser.ts", "services/hr-export/export.service.ts", ...OFFBOARDING_FILES]));
    for (const file of own) {
      const imports = [...source(file).matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)].map((m) => m[1]);
      expect(
        imports.filter((spec) => /(^|[-/._])ai[-/._]/.test(spec)),
        rel(file)
      ).toEqual([]);
    }
  });

  it("services/hr-probation, services/probation.service.ts and the probation routes import nothing from an ai-* module", () => {
    const own = ALL.filter((file) => isProbationModule(rel(file)));
    expect(own.map(rel)).toContain("services/hr-probation/review.service.ts");
    expect(own.map(rel)).toContain("services/probation.service.ts");
    expect(own.map(rel)).toContain("controllers/hr-probation.controller.ts");
    for (const file of own) {
      const imports = [...source(file).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
      expect(
        imports.filter((spec) => /(^|[-/._])ai[-/._]/.test(spec)),
        rel(file)
      ).toEqual([]);
    }
  });

  it("services/hr-pre-joiners and the pre-joiner routes import nothing from an ai-* module", () => {
    const own = ALL.filter((file) => rel(file).startsWith("services/hr-pre-joiners/") || rel(file) === "controllers/hr-pre-joiners.controller.ts");
    expect(own.map(rel)).toContain("services/hr-pre-joiners/pre-joiner-convert.ts");
    expect(own.map(rel)).toContain("controllers/hr-pre-joiners.controller.ts");
    for (const file of own) {
      const imports = [...source(file).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
      expect(
        imports.filter((spec) => /(^|[-/._])ai[-/._]/.test(spec)),
        rel(file)
      ).toEqual([]);
    }
  });

  it("services/hr-documents, services/hr-policy-library, services/hr-checklists and the checklist routes import nothing from an ai-* module", () => {
    const own = ALL.filter(
      (file) =>
        rel(file).startsWith("services/hr-documents/") ||
        rel(file).startsWith("services/hr-policy-library/") ||
        rel(file).startsWith("services/hr-checklists/") ||
        rel(file) === "controllers/hr-checklists.controller.ts"
    );
    expect(own.map(rel)).toContain("services/hr-documents/document.service.ts");
    expect(own.map(rel)).toContain("services/hr-policy-library/policy.service.ts");
    expect(own.map(rel)).toContain("services/hr-checklists/run.service.ts");
    expect(own.map(rel)).toContain("controllers/hr-checklists.controller.ts");
    for (const file of own) {
      const imports = [...source(file).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
      expect(
        imports.filter((spec) => /(^|[-/._])ai[-/._]/.test(spec)),
        rel(file)
      ).toEqual([]);
    }
  });

  it("plan 8 D8: no AI, doc-index, search, analytics, agent-run or capture module mentions the data access log", () => {
    const offenders = guardedFiles()
      .filter((file) => MENTIONS_HR_ACCESS_LOG.test(source(file)))
      .map(rel);
    expect(offenders).toEqual([]);
    expect(MENTIONS_HR_ACCESS_LOG.test(docIndexHookBody())).toBe(false);
  });

  it("plan 8 D8: no guarded module reaches services/hr-access-report/ or its route through its imports", () => {
    const offenders = [...reachable(guardedFiles()).entries()]
      .filter(([file]) => isAccessReportModule(rel(file)))
      .map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("plan 8 D8: the HR policy AI draft (hr-policy-ai-draft*.ts) reaches nothing of the data access log", () => {
    const drafts = ALL.filter((file) => /^services\/hr-policy-ai-draft[^/]*\.ts$/.test(rel(file)));
    expect(drafts.length).toBeGreaterThan(0);
    const offenders = [...reachable(drafts).entries()].filter(([file]) => isAccessReportModule(rel(file))).map(([, path]) => path.join(" -> "));
    expect(offenders).toEqual([]);
  });

  it("plan 8 D8: the access log patterns catch the module, the route and the action names, and not unrelated words", () => {
    for (const path of ["services/hr-access-report/access-actions.ts", "services/hr-access-report/access-report.service.ts", "services/hr-access-report/access-report-csv.ts", "controllers/hr-access-report.controller.ts"]) {
      expect(isAccessReportModule(path), path).toBe(true);
      expect(existsSync(join(SRC, path)), path).toBe(true);
    }
    // The route is mounted, so the graph check would see it from any module that imports the HR router.
    expect(reachable([join(SRC, "controllers/hrms.controller.ts")]).has(join(SRC, "controllers/hr-access-report.controller.ts"))).toBe(true);
    for (const mention of ['import { x } from "../services/hr-access-report/access-actions.js";', '"hr.access_log_viewed"', "hr.access_log_exported"]) {
      expect(MENTIONS_HR_ACCESS_LOG.test(mention), mention).toBe(true);
    }
    for (const legal of ["const accessLog = 1;", "services/audit.service.ts", "auditLog.findMany", "hr.profile_revealed"]) {
      expect(MENTIONS_HR_ACCESS_LOG.test(legal) || isAccessReportModule(legal), legal).toBe(false);
    }
  });

  it("services/hr-access-report and its route import nothing from an ai-* module", () => {
    const own = ALL.filter((file) => isAccessReportModule(rel(file)));
    expect(own.length).toBeGreaterThanOrEqual(4);
    for (const file of own) {
      const imports = [...source(file).matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)].map((m) => m[1]);
      expect(
        imports.filter((spec) => /(^|[-/._])ai[-/._]/.test(spec)),
        rel(file)
      ).toEqual([]);
    }
  });
});

describe("Ask AI's email analytics leaves HR notices out (plan 3a D8)", () => {
  it("the email_analytics groupBy excludes every hr.* template, so not even document or purge notice counts reach the model", () => {
    const text = source(join(SRC, "services", "ai-chat-admin-tools.ts"));
    const tool = text.slice(text.indexOf('name: "email_analytics"'));
    const groupBy = tool.slice(tool.indexOf("emailLog.groupBy"), tool.indexOf("_count"));
    expect(groupBy).toMatch(/NOT:\s*\{\s*template:\s*\{\s*startsWith:\s*"hr\."\s*\}\s*\}/);
  });

  it("the email_analytics failure-reason read excludes every hr.* template too (its SMTP text can name the recipient)", () => {
    const text = source(join(SRC, "services", "ai-chat-admin-tools.ts"));
    const tool = text.slice(text.indexOf('name: "email_analytics"'), text.indexOf('name: "email_templates"'));
    const failures = tool.slice(tool.indexOf("emailLog.findMany"), tool.indexOf("select:", tool.indexOf("emailLog.findMany")));
    expect(failures).toContain('status: "FAILED"');
    expect(failures).toMatch(/NOT:\s*\{\s*template:\s*\{\s*startsWith:\s*"hr\."\s*\}\s*\}/);
    // Every emailLog read in the tool carries the exclusion (a new one fails here until it does).
    const reads = [...tool.matchAll(/emailLog\.(\w+)\(\{([\s\S]*?)(?:_count|select):/g)];
    expect(reads.length).toBeGreaterThanOrEqual(2);
    for (const [, method, args] of reads) expect(args, method).toMatch(/startsWith:\s*"hr\."/);
  });
});

describe("Ask AI's own-notification read leaves hr.* notices out (plan 3b D18)", () => {
  it("my_notifications reads the bell through one predicate that drops every hr.* category (keeping uncategorised rows), in both its list and its unread count", () => {
    const text = source(join(SRC, "services", "ai-chat-self-tools.ts"));
    const tool = text.slice(text.indexOf('name: "my_notifications"'));
    const visible = tool.slice(tool.indexOf("const visible"), tool.indexOf(";", tool.indexOf("const visible")));
    expect(visible).toMatch(/shownInBell\(/);
    expect(visible).toMatch(/NOT_HR_NOTIFICATION/);
    const pred = text.slice(text.indexOf("const NOT_HR_NOTIFICATION"), text.indexOf(";", text.indexOf("const NOT_HR_NOTIFICATION")));
    expect(pred).toMatch(/NOT:\s*\{\s*category:\s*\{\s*startsWith:\s*"hr\."\s*\}\s*\}/);
    expect(pred).toMatch(/category:\s*null/);
    // Every notification read in the tool goes through `visible` (a new read fails here until it does).
    const reads = [...tool.matchAll(/notification\.(\w+)\(\{([\s\S]*?)\}\)/g)];
    expect(reads.map(([, method]) => method).sort()).toEqual(["count", "findMany"]);
    for (const [, method, args] of reads) expect(args, method).toMatch(/where:\s*(?:unreadOnly\s*\?\s*\{\s*\.\.\.visible|\{\s*\.\.\.visible)/);
  });

  it("plan 4a D16: the two checklist categories, hr.checklist_assigned and hr.checklist_overdue, are hr.* categories the predicate drops", () => {
    const notify = source(join(SRC, "services", "notify.service.ts"));
    const categories = [...notify.matchAll(/"(hr\.checklist_[a-z_]+)"/g)].map((m) => m[1]);
    expect(new Set(categories)).toEqual(new Set(["hr.checklist_assigned", "hr.checklist_overdue"]));
    // The predicate is a plain prefix test on the category: evaluate it on both, and on a non-HR category it must keep.
    const text = source(join(SRC, "services", "ai-chat-self-tools.ts"));
    const pred = text.slice(text.indexOf("const NOT_HR_NOTIFICATION"), text.indexOf(";", text.indexOf("const NOT_HR_NOTIFICATION")));
    const prefix = /NOT:\s*\{\s*category:\s*\{\s*startsWith:\s*"([^"]+)"\s*\}\s*\}/.exec(pred)?.[1];
    expect(prefix).toBe("hr.");
    for (const category of ["hr.checklist_assigned", "hr.checklist_overdue"]) expect(category.startsWith(prefix!), category).toBe(true);
    expect("ticket.assigned".startsWith(prefix!)).toBe(false);
    // The checklist notice and digest modules write exactly these categories.
    expect(source(join(SRC, "services", "hr-checklists", "checklist-notices.ts"))).toContain('"hr.checklist_assigned"');
    expect(source(join(SRC, "services", "hr-checklists", "checklist-digest.ts"))).toContain('"hr.checklist_overdue"');
  });
});
