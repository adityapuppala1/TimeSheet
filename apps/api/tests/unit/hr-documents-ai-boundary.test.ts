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
 *     table) to both layers;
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
  return ALL.filter((file) => GUARDED_PATTERNS.some((p) => p.test(rel(file))));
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
