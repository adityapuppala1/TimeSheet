/** The caller's own side of performance (programme phase 6): menus, My goals and My reviews, what waits for them, and people search. */
import { canChangeHrSettings, type HrOrgPerson, type HrPerfAccess, type HrPerfInboxItem, type HrPerfMine, type HrPerfScore } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { hasModule } from "../module-access.service.js";
import { mayConfigure, mayView, perfForbidden, perfInvalid, type HrPerfActor } from "./core.js";
import { resultOf } from "./entry-view.js";
import { readText } from "./lists.js";
import { peerStatus } from "./peers.service.js";
import { plansAbout } from "./plans.service.js";
import { loadRecords, type PerfRecord } from "./records.js";
import { hasGoals, isPublished, nextStep } from "./rules.js";
import { hasPerfAdvanced } from "./settings.js";

const inWork = (r: PerfRecord) => r.facts.state === "ACTIVE" && r.facts.cycleStatus === "OPEN";

/** Goal sheets and goal changes waiting for the caller, oldest first. */
export async function getPerfInbox(actor: HrPerfActor): Promise<{ items: HrPerfInboxItem[]; total: number }> {
  const mine = await prisma.hrPerfEntry.findMany({ where: { reviewerId: actor.id, userId: { not: actor.id }, state: "ACTIVE" }, select: { id: true } });
  if (mine.length === 0) return { items: [], total: 0 };
  const entryId = { in: mine.map((m) => m.id) };
  const [sheets, changes] = await Promise.all([
    prisma.hrPerfSheet.findMany({ where: { entryId, status: "SUBMITTED" }, select: { entryId: true, submittedAt: true } }),
    prisma.hrPerfGoalChange.findMany({ where: { entryId, status: "PENDING" }, select: { id: true, entryId: true, requestedAt: true } })
  ]);
  const wanted = [...new Set([...sheets, ...changes].map((x) => x.entryId))];
  if (wanted.length === 0) return { items: [], total: 0 };
  const records = new Map((await loadRecords(prisma, { id: { in: wanted } })).filter((r) => inWork(r) && hasGoals(r.facts)).map((r) => [r.entry.id, r]));
  const item = (id: string, kind: HrPerfInboxItem["kind"], changeId: string | null, since: Date | null): HrPerfInboxItem[] => {
    const record = records.get(id);
    return record ? [{ entryId: id, kind, changeId, person: record.person, cycle: record.cycle.name, since: (since ?? new Date(0)).toISOString() }] : [];
  };
  const items = [...sheets.flatMap((s) => item(s.entryId, "GOALS", null, s.submittedAt)), ...changes.flatMap((c) => item(c.entryId, "GOAL_CHANGE", c.id, c.requestedAt))].sort((a, b) => a.since.localeCompare(b.since));
  return { items, total: items.length };
}

export async function getPerfAccess(actor: HrPerfActor): Promise<HrPerfAccess> {
  const [performance, advanced, entries, requests, plans, reviews, runs, inbox] = await Promise.all([
    isHrmsModuleOn("performance"),
    hasPerfAdvanced(),
    prisma.hrPerfEntry.count({ where: { userId: actor.id } }),
    prisma.hrPerfPeerRequest.count({ where: { authorId: actor.id } }),
    prisma.hrImprovementPlan.count({ where: { userId: actor.id, status: { not: "DRAFT" } } }),
    prisma.hrPerfEntry.count({ where: { reviewerId: actor.id } }),
    prisma.hrImprovementPlan.count({ where: { managerId: actor.id } }),
    getPerfInbox(actor)
  ]);
  return { performance, advanced, mine: entries + requests + plans > 0, reviews: reviews + runs > 0, cycles: mayView(actor), configure: canChangeHrSettings(actor), waiting: inbox.total };
}

async function ownResults(records: readonly PerfRecord[]) {
  const ids = records.filter((r) => isPublished(r.facts.state)).map((r) => r.entry.id);
  const [entries, reviews] = await Promise.all([
    prisma.hrPerfEntry.findMany({ where: { id: { in: ids } }, select: { id: true, finalRating: true, acknowledgementComment: true } }),
    prisma.hrPerfReview.findMany({ where: { entryId: { in: ids }, kind: "MANAGER" }, select: { entryId: true, score: true } })
  ]);
  const scoreOf = new Map(reviews.map((r) => [r.entryId, (r.score as unknown as HrPerfScore | null)?.rating ?? null]));
  const byId = new Map(records.map((r) => [r.entry.id, r]));
  return new Map(
    entries.map((e) => {
      const record = byId.get(e.id) as PerfRecord;
      return [e.id, resultOf(record.cycle.scale, e.finalRating, scoreOf.get(e.id) ?? null, record.entry, e.acknowledgementComment ?? "")];
    })
  );
}

const selfState = (r: PerfRecord): HrPerfMine["entries"][number]["self"] => {
  if (r.facts.phases.SELF === null) return null;
  if (r.facts.selfDone) return "SUBMITTED";
  return r.self.begun ? "DRAFT" : "NONE";
};

export async function getPerfMine(actor: HrPerfActor): Promise<HrPerfMine> {
  const [records, requests, plans] = await Promise.all([
    loadRecords(prisma, { userId: actor.id }),
    prisma.hrPerfPeerRequest.findMany({ where: { authorId: actor.id }, select: { id: true, entryId: true, status: true } }),
    plansAbout(actor.id)
  ]);
  records.sort((a, b) => b.cycle.periodStart.localeCompare(a.cycle.periodStart) || a.entry.id.localeCompare(b.entry.id));
  const [results, asked] = await Promise.all([ownResults(records), loadRecords(prisma, { id: { in: requests.map((r) => r.entryId) } })]);
  const askedBy = new Map(asked.map((r) => [r.entry.id, r]));
  return {
    entries: records.map((r) => ({
      id: r.entry.id,
      cycle: { id: r.cycle.id, name: r.cycle.name, periodStart: r.cycle.periodStart, periodEnd: r.cycle.periodEnd, status: r.cycle.status as HrPerfMine["entries"][number]["cycle"]["status"] },
      reviewer: r.reviewer,
      state: r.facts.state,
      goals: hasGoals(r.facts) ? r.facts.sheet : null,
      self: selfState(r),
      next: nextStep(r.facts),
      result: results.get(r.entry.id) ?? null
    })),
    peerRequests: requests
      .flatMap((q) => {
        const record = askedBy.get(q.entryId);
        const due = record?.facts.phases.PEER?.dueOn;
        return record && due ? [{ id: q.id, person: record.person, cycle: record.cycle.name, dueOn: due, status: peerStatus(q.status, record) }] : [];
      })
      .sort((a, b) => b.dueOn.localeCompare(a.dueOn) || a.person.name.localeCompare(b.person.name)),
    plans
  };
}

const PEOPLE_SHOWN = 10;

/** Two letters at least, ten people at most, for a reviewer in an open cycle or hr:config. */
export async function searchPerfPeople(actor: HrPerfActor, qSent: unknown): Promise<{ items: HrOrgPerson[] }> {
  const q = readText(qSent);
  if (q.length < 2) throw perfInvalid("Enter at least two letters.");
  if (!mayConfigure(actor)) {
    if (!hasModule(actor, "performance.team")) throw perfForbidden();
    const cycles = await prisma.hrPerfCycle.findMany({ where: { status: "OPEN" }, select: { id: true } });
    if ((await prisma.hrPerfEntry.count({ where: { reviewerId: actor.id, cycleId: { in: cycles.map((c) => c.id) } } })) === 0) throw perfForbidden();
  }
  const rows = await prisma.user.findMany({ where: { ...HR_ORG_PERSON_WHERE, name: { contains: q } }, select: { id: true, name: true, avatarUrl: true }, orderBy: [{ name: "asc" }, { id: "asc" }], take: PEOPLE_SHOWN });
  return { items: rows.map((r) => ({ ...r, active: true })) };
}
