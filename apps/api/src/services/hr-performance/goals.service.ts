/** Goal sheets, changes to approved goals, check-ins and links (programme phase 6 D8, D9). */
import {
  hrPerfCheckInSchema,
  hrPerfGoalChangeDecisionSchema,
  hrPerfGoalChangeSchema,
  hrPerfGoalProblems,
  hrPerfGoalsDecisionSchema,
  hrPerfGoalsSaveSchema,
  hrPerfVersionSchema,
  type HrPerfGoal,
  type HrPerfGoalView,
  type HrPerfLinkOptions,
  type HrPerfSaved
} from "@timesheet/shared";
import { isDeepStrictEqual } from "node:util";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { measureGoal } from "../goal-progress.service.js";
import { isPlanningCapabilityAllowed } from "../plan-limits.service.js";
import { assertNotErased, perfChanged, perfForbidden, perfIncomplete, perfInvalid, perfLinkInvalid, perfState, saveUnderEntry, type HrPerfActor, type Tx } from "./core.js";
import { actOnEntry, assertOpen, assertPerfMay, assertVersion, auditEntry, findEntry } from "./entry-access.js";
import { perfNotices, tell } from "./notices.js";
import { goalsOf, loadRecord, relationTo, type PerfRecord } from "./records.js";
import { changeBlock, checkInBlock, goalsBlock, withdrawGoalsBlock } from "./rules.js";

/* ---------- Links ---------- */

const companyGoalsOn = () => isPlanningCapabilityAllowed(requireTenantContext().orgId, "goalsEnabled");
const LINKABLE_GOAL = { status: "ACTIVE", deletedAt: null } as const;
const LINKS_SHOWN = 50;

const keyOf = (link: HrPerfGoal["link"]) => (link === null ? "" : `${link.kind}:${link.id}`);

/** Every link that was not there before goes to a company goal in use, or a project the person belongs to. */
async function assertNewLinks(userId: string, before: readonly HrPerfGoal[], after: readonly HrPerfGoal[]): Promise<void> {
  const had = new Set(before.map((g) => keyOf(g.link)));
  const added = after.flatMap((g) => (g.link !== null && !had.has(keyOf(g.link)) ? [g.link] : []));
  const ids = (kind: string) => [...new Set(added.filter((l) => l.kind === kind).map((l) => l.id))];
  const [goals, projects] = [ids("GOAL"), ids("PROJECT")];
  if (goals.length > 0) {
    if (!(await companyGoalsOn())) throw perfLinkInvalid();
    const rows = await prisma.goal.findMany({ where: { id: { in: goals }, ...LINKABLE_GOAL }, select: { id: true } });
    if (!goals.every((id) => rows.some((r) => r.id === id))) throw perfLinkInvalid();
  }
  if (projects.length > 0) {
    const rows = await prisma.userProjectAssignment.findMany({ where: { userId, projectId: { in: projects }, project: { deletedAt: null } }, select: { projectId: true } });
    if (!projects.every((id) => rows.some((r) => r.projectId === id))) throw perfLinkInvalid();
  }
}

/** For somebody in an open cycle: company goals in use, and their own projects. */
export async function getPerfLinkOptions(actor: HrPerfActor, q: string): Promise<HrPerfLinkOptions> {
  const mine = await prisma.hrPerfEntry.findMany({ where: { userId: actor.id, state: "ACTIVE" }, select: { cycleId: true } });
  const open = mine.length === 0 ? 0 : await prisma.hrPerfCycle.count({ where: { id: { in: mine.map((m) => m.cycleId) }, status: "OPEN" } });
  if (open === 0) throw perfForbidden();
  const text = q.trim();
  const [goals, projects] = await Promise.all([
    companyGoalsOn().then((on) => (on ? prisma.goal.findMany({ where: { ...LINKABLE_GOAL, ...(text ? { title: { contains: text } } : {}) }, select: { id: true, title: true }, orderBy: { title: "asc" }, take: LINKS_SHOWN }) : [])),
    prisma.project.findMany({ where: { deletedAt: null, assignments: { some: { userId: actor.id } }, ...(text ? { name: { contains: text } } : {}) }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: LINKS_SHOWN })
  ]);
  return { items: [...goals.map((g) => ({ kind: "GOAL" as const, id: g.id, name: g.title })), ...projects.map((p) => ({ kind: "PROJECT" as const, id: p.id, name: p.name }))] };
}

/** What links point at now. A deleted target is missing from the answer. Progress is shown and fills in nothing. */
export async function linkedTargets(goals: readonly HrPerfGoal[]): Promise<Map<string, HrPerfGoalView["linked"]>> {
  if (goals.every((g) => g.link === null)) return new Map();
  const ids = (kind: string) => goals.flatMap((g) => (g.link?.kind === kind ? [g.link.id] : []));
  const [companyGoals, projects] = await Promise.all([
    prisma.goal.findMany({ where: { id: { in: ids("GOAL") }, deletedAt: null }, select: { id: true, title: true, progressSource: true, startDate: true, endDate: true, targetValue: true, manualProgressPct: true, owner: { select: { name: true } } } }),
    prisma.project.findMany({ where: { id: { in: ids("PROJECT") }, deletedAt: null }, select: { id: true, name: true } })
  ]);
  const measured = await Promise.all(companyGoals.map(async (g) => [g, (await measureGoal(g)).progressPct] as const));
  const linked: Array<NonNullable<HrPerfGoalView["linked"]>> = [
    ...measured.map(([g, progress]) => ({ kind: "GOAL" as const, id: g.id, name: g.title, progress, owner: g.owner?.name ?? null })),
    ...projects.map((p) => ({ kind: "PROJECT" as const, id: p.id, name: p.name, progress: null, owner: null }))
  ];
  return new Map(linked.map((target) => [`${target.kind}:${target.id}`, target]));
}

/* ---------- The sheet ---------- */

const readSheet = async (db: Tx, entryId: string) => {
  const sheet = await db.hrPerfSheet.findUnique({ where: { entryId }, select: { version: true, status: true, goals: true, sentGoals: true } });
  if (!sheet) throw perfChanged();
  return sheet;
};

/** A draft save (D21): two indexed reads, then one conditional UPDATE under the entry's shared lock. No audit. */
export async function savePerfGoals(actor: HrPerfActor, entryId: string, body: unknown): Promise<HrPerfSaved> {
  const { version, goals } = hrPerfGoalsSaveSchema.parse(body);
  const entry = await findEntry(entryId);
  assertPerfMay(relationTo(actor, entry), "PERSON");
  const [record, sheet] = await Promise.all([loadRecord(prisma, entry.id), readSheet(prisma, entry.id)]);
  if (!record) throw perfChanged();
  assertNotErased(record.entry);
  assertOpen(goalsBlock(record.facts));
  assertVersion(sheet.version, version);
  await assertNewLinks(entry.userId, goalsOf(sheet.goals), goals);
  const savedAt = new Date();
  await saveUnderEntry(entry.id, (tx) => tx.hrPerfSheet.updateMany({ where: { entryId: entry.id, version, status: sheet.status }, data: { goals, savedAt, version: version + 1 } }));
  return { version: version + 1, savedAt: savedAt.toISOString() };
}

const periodOf = (record: PerfRecord) => ({ start: record.cycle.periodStart, end: record.cycle.periodEnd });

export async function submitPerfGoals(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { version } = hrPerfVersionSchema.parse(body);
  const record = await actOnEntry(actor, entryId, "PERSON", async (tx, r) => {
    assertOpen(goalsBlock(r.facts));
    const sheet = await readSheet(tx, r.entry.id);
    assertVersion(sheet.version, version);
    const goals = goalsOf(sheet.goals);
    const problems = hrPerfGoalProblems(goals, periodOf(r));
    if (problems.length > 0) throw perfIncomplete(problems);
    await tx.hrPerfSheet.update({ where: { entryId: r.entry.id }, data: { status: "SUBMITTED", sentGoals: goals, submittedAt: new Date(), decidedAt: null, decidedById: null, note: null, version: { increment: 1 } }, select: { entryId: true } });
    await auditEntry(tx, actor, "goals_submitted", r);
    return r;
  });
  tell([record.entry.reviewerId], perfNotices.goalsSent(record.cycle.name, record.entry.id));
}

/** Taking an undecided sheet back also takes it from the reviewer's eyes. */
export async function withdrawPerfGoals(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { version } = hrPerfVersionSchema.parse(body);
  await actOnEntry(actor, entryId, "PERSON", async (tx, r) => {
    assertOpen(withdrawGoalsBlock(r.facts));
    assertVersion((await readSheet(tx, r.entry.id)).version, version);
    await tx.$executeRaw`UPDATE \`HrPerfSheet\` SET status = 'DRAFT', sentGoals = NULL, submittedAt = NULL, version = version + 1 WHERE entryId = ${r.entry.id}`;
    await auditEntry(tx, actor, "goals_withdrawn", r);
  });
}

export async function decidePerfGoals(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { version, decision, note } = hrPerfGoalsDecisionSchema.parse(body);
  const approved = decision === "APPROVE";
  const record = await actOnEntry(actor, entryId, "REVIEWER", async (tx, r) => {
    assertOpen(withdrawGoalsBlock(r.facts));
    assertVersion((await readSheet(tx, r.entry.id)).version, version);
    await tx.hrPerfSheet.update({ where: { entryId: r.entry.id }, data: { status: approved ? "APPROVED" : "RETURNED", decidedAt: new Date(), decidedById: actor.id, note, version: { increment: 1 } }, select: { entryId: true } });
    await auditEntry(tx, actor, approved ? "goals_approved" : "goals_returned", r);
    return r;
  });
  const notice = approved ? perfNotices.goalsApproved : perfNotices.goalsReturned;
  tell([record.entry.userId], notice(record.cycle.name, record.entry.id));
}

/* ---------- Changes to approved goals ---------- */

export async function proposePerfGoalChange(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { version, goals, reason } = hrPerfGoalChangeSchema.parse(body);
  const entry = await findEntry(entryId);
  assertPerfMay(relationTo(actor, entry), "PERSON");
  // Before the locks: it may read the control plane. Another list of goals by then is another version, refused below.
  await assertNewLinks(entry.userId, goalsOf((await readSheet(prisma, entry.id)).sentGoals), goals);
  const record = await actOnEntry(actor, entryId, "PERSON", async (tx, r) => {
    assertOpen(changeBlock(r.facts));
    const sheet = await readSheet(tx, r.entry.id);
    assertVersion(sheet.version, version);
    const before = goalsOf(sheet.sentGoals);
    if (isDeepStrictEqual(before, goals)) throw perfInvalid("Change something first.");
    const problems = hrPerfGoalProblems(goals, periodOf(r));
    if (problems.length > 0) throw perfIncomplete(problems);
    const change = await tx.hrPerfGoalChange.create({ data: { entryId: r.entry.id, status: "PENDING", reason, beforeGoals: before, afterGoals: goals }, select: { id: true } });
    await tx.hrPerfSheet.update({ where: { entryId: r.entry.id }, data: { version: { increment: 1 } }, select: { entryId: true } });
    await auditEntry(tx, actor, "goal_change_requested", r, { changeId: change.id });
    return r;
  });
  tell([record.entry.reviewerId], perfNotices.changeSent(record.cycle.name, record.entry.id));
}

/** The one waiting change of this entry, or 409: somebody decided it or took it back meanwhile. */
async function waitingChange(tx: Tx, r: PerfRecord, changeId: string, version: number) {
  const change = await tx.hrPerfGoalChange.findFirst({ where: { id: changeId, entryId: r.entry.id }, select: { id: true, status: true, afterGoals: true } });
  if (!change) throw perfInvalid("This change was not found. Reload the page.");
  if (r.facts.state !== "ACTIVE" || r.facts.cycleStatus !== "OPEN") throw perfState("This review is finished, or the person was left out.");
  if (change.status !== "PENDING") throw perfChanged();
  assertVersion((await readSheet(tx, r.entry.id)).version, version);
  return change;
}

export async function withdrawPerfGoalChange(actor: HrPerfActor, entryId: string, changeId: string, body: unknown): Promise<void> {
  const { version } = hrPerfVersionSchema.parse(body);
  await actOnEntry(actor, entryId, "PERSON", async (tx, r) => {
    const change = await waitingChange(tx, r, changeId, version);
    await tx.hrPerfGoalChange.update({ where: { id: change.id }, data: { status: "WITHDRAWN", decidedAt: new Date() }, select: { id: true } });
    await tx.hrPerfSheet.update({ where: { entryId: r.entry.id }, data: { version: { increment: 1 } }, select: { entryId: true } });
    await auditEntry(tx, actor, "goal_change_withdrawn", r, { changeId: change.id });
  });
}

export async function decidePerfGoalChange(actor: HrPerfActor, entryId: string, changeId: string, body: unknown): Promise<void> {
  const { version, decision, note } = hrPerfGoalChangeDecisionSchema.parse(body);
  const approved = decision === "APPROVE";
  const record = await actOnEntry(actor, entryId, "REVIEWER", async (tx, r) => {
    const change = await waitingChange(tx, r, changeId, version);
    const goals = goalsOf(change.afterGoals);
    await tx.hrPerfGoalChange.update({ where: { id: change.id }, data: { status: approved ? "APPROVED" : "RETURNED", decidedAt: new Date(), decidedById: actor.id, note }, select: { id: true } });
    await tx.hrPerfSheet.update({ where: { entryId: r.entry.id }, data: { ...(approved ? { goals, sentGoals: goals } : {}), version: { increment: 1 } }, select: { entryId: true } });
    await auditEntry(tx, actor, approved ? "goal_change_approved" : "goal_change_returned", r, { changeId: change.id });
    return r;
  });
  tell([record.entry.userId], perfNotices.changeDecided(record.cycle.name, record.entry.id));
}

/* ---------- Check-ins ---------- */

export async function addPerfCheckIn(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { goalId, progress, status, comment } = hrPerfCheckInSchema.parse(body);
  await actOnEntry(actor, entryId, "PERSON_OR_REVIEWER", async (tx, r) => {
    assertOpen(checkInBlock(r.facts));
    const sheet = await readSheet(tx, r.entry.id);
    if (!goalsOf(sheet.sentGoals).some((g) => g.id === goalId)) throw perfInvalid("This goal is not part of the approved goals. Reload the page.");
    await tx.hrPerfCheckIn.create({ data: { entryId: r.entry.id, goalId, byId: actor.id, progress, status, comment }, select: { id: true } });
    await auditEntry(tx, actor, "check_in_added", r, { goalId });
  });
}
