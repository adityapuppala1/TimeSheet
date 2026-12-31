/** Review cycles (programme phase 6 D6, D7, D15, D16): made, opened, changed, handed over, published and closed by hr:config. */
import type { Prisma } from "@prisma/client";
import {
  HR_PERF_PAGE_SIZE,
  hrPerfAddPeopleSchema,
  hrPerfCloseSchema,
  hrPerfCountsSchema,
  hrPerfCycleDatesSchema,
  hrPerfCycleDefaults,
  hrPerfCycleInputSchema,
  hrPerfCycleOpenSchema,
  hrPerfCycleSaveSchema,
  hrPerfCycleStatuses,
  hrPerfHandOverSchema,
  hrPerfSteps,
  type HrNamed,
  type HrPerfCycleInput,
  type HrPerfCycleList,
  type HrPerfCycleOptions,
  type HrPerfCyclePreview,
  type HrPerfCycleStatus,
  type HrPerfCycleView,
  type HrPerfPhases,
  type HrPerfSettingsInput
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import {
  assertNotErased,
  iso,
  lockCycle,
  lockEntries,
  mayConfigure,
  mayManage,
  mayView,
  perfChanged,
  perfForbidden,
  perfInvalid,
  perfNoReviewer,
  perfOwn,
  perfPersonInvalid,
  perfState,
  perfTransaction,
  raiseBelow,
  type HrPerfActor,
  type Tx
} from "./core.js";
import { assertVersion, auditCycle, auditEntry } from "./entry-access.js";
import { activeManagersOf, calibrationCounts, countPublished, included, managerDiffers, perfProgress, publishCounts, readPage, reviewerLeft, soleConfigId } from "./lists.js";
import { perfNotices, tell, tellEach } from "./notices.js";
import { perfCandidates, perfPreview, resolvePerfAudience, type PerfCandidate } from "./people.js";
import { loadCycle, loadRecords, perfToday, type PerfCycleRecord, type PerfRecord } from "./records.js";
import { remindableSteps } from "./reminders.js";
import { isOver, isPublished, isReady } from "./rules.js";
import { assertPerfAdvanced, getHrPerfSettings, hasPerfAdvanced } from "./settings.js";

const json = (value: unknown) => value as Prisma.InputJsonValue;
const OPENING_TIMEOUT = 60_000;
const CHUNK = 500;

function assertConfig(actor: HrPerfActor): void {
  if (!mayConfigure(actor)) throw perfForbidden();
}

/* ---------- Reads ---------- */

export async function listPerfCycles(actor: HrPerfActor, query: { status?: unknown; page?: unknown }): Promise<HrPerfCycleList> {
  if (!mayView(actor)) throw perfForbidden();
  const page = readPage(query.page);
  const status = query.status === undefined || query.status === "" ? undefined : hrPerfCycleStatuses.find((s) => s === query.status);
  if (status === undefined && query.status !== undefined && query.status !== "") throw perfInvalid("Choose another status.");
  const where = status ? { status } : {};
  const [rows, total, moduleOn] = await Promise.all([
    prisma.hrPerfCycle.findMany({ where, select: { id: true, name: true, periodStart: true, periodEnd: true, status: true, publishOn: true }, orderBy: [{ periodStart: "desc" }, { createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * HR_PERF_PAGE_SIZE, take: HR_PERF_PAGE_SIZE }),
    prisma.hrPerfCycle.count({ where }),
    isHrmsModuleOn("performance")
  ]);
  const counts = await prisma.hrPerfEntry.groupBy({ by: ["cycleId", "state"], where: { cycleId: { in: rows.map((r) => r.id) }, state: { not: "LEFT_OUT" } }, _count: { _all: true } });
  const sumOf = (id: string, keep: (state: string) => boolean) => counts.filter((c) => c.cycleId === id && keep(c.state)).reduce((n, c) => n + c._count._all, 0);
  return {
    items: rows.map((r) => ({ ...r, status: r.status as HrPerfCycleStatus, people: sumOf(r.id, () => true), published: sumOf(r.id, isPublished) })),
    total,
    page,
    canCreate: mayConfigure(actor) && moduleOn
  };
}

const usable = (settings: HrPerfSettingsInput) => settings.competencies.filter((c) => !c.archived);

function scaleFor(cycle: PerfCycleRecord, settings: HrPerfSettingsInput) {
  return cycle.scale ?? settings.scales.find((s) => s.id === cycle.config.scaleId) ?? settings.scales[0];
}

async function namesIn({ audience, reviewers }: HrPerfCycleInput): Promise<HrNamed[]> {
  const ids = [...audience.excludeIds, ...reviewers.flatMap((r) => [r.personId, r.reviewerId])];
  return prisma.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true }, orderBy: [{ name: "asc" }, { id: "asc" }] });
}

function cycleCan(actor: HrPerfActor, cycle: PerfCycleRecord, moduleOn: boolean, somebodyIsReady: boolean): HrPerfCycleView["can"] {
  const [draft, open] = [cycle.status === "DRAFT", cycle.status === "OPEN"];
  const [editDraft, changeOpen] = [mayConfigure(actor) && draft, mayConfigure(actor) && open];
  return {
    edit: editDraft && moduleOn,
    editDates: changeOpen,
    remove: editDraft,
    open: editDraft && moduleOn,
    addPeople: changeOpen && moduleOn,
    handOver: changeOpen,
    remind: mayManage(actor) && open && moduleOn,
    calibrate: mayConfigure(actor) && !draft && cycle.config.phases.CALIBRATION !== null,
    publish: changeOpen && somebodyIsReady,
    close: changeOpen,
    exportProgress: !draft,
    exportRatings: mayConfigure(actor) && !draft
  };
}

/** Everybody who holds hr:view gets the same numbers; `can` is the caller's. */
export async function getPerfCycle(actor: HrPerfActor, id: string): Promise<HrPerfCycleView> {
  if (!mayView(actor)) throw perfForbidden();
  const cycle = await loadCycle(prisma, id);
  const [records, settings, moduleOn, sole] = await Promise.all([loadRecords(prisma, { cycleId: cycle.id }, [cycle]), getHrPerfSettings(), isHrmsModuleOn("performance"), soleConfigId()]);
  const today = perfToday();
  const [progress, managers, remindable] = await Promise.all([perfProgress(cycle, records, today), activeManagersOf(prisma, records), remindableSteps(actor, cycle, records, moduleOn, today)]);
  const draft = cycle.status === "DRAFT";
  const publish = publishCounts(records, sole);
  const people = draft ? (await resolvePerfAudience(prisma, cycle.config)).filter((p) => p.reviewerId !== null).length : included(records).length;
  return {
    id: cycle.id,
    name: cycle.name,
    periodStart: cycle.periodStart,
    periodEnd: cycle.periodEnd,
    status: cycle.status as HrPerfCycleStatus,
    publishOn: cycle.publishOn,
    people,
    published: countPublished(records),
    version: cycle.version,
    cycle: cycle.config,
    scale: scaleFor(cycle, settings),
    competencies: draft ? usable(settings) : cycle.competencies,
    progress: draft ? [] : progress.map((p) => ({ ...p, canRemind: remindable.has(p.step) })),
    attention: { reviewerLeft: records.filter(reviewerLeft).length, managerChanged: records.filter((r) => managerDiffers(r, managers)).length },
    names: mayConfigure(actor) ? await namesIn(cycle.config) : null,
    calibration: draft ? null : calibrationCounts(cycle, records),
    publish,
    openedAt: iso(cycle.openedAt),
    closedAt: iso(cycle.closedAt),
    can: cycleCan(actor, cycle, moduleOn, publish.ready > 0)
  };
}

export async function getPerfCycleOptions(actor: HrPerfActor): Promise<HrPerfCycleOptions> {
  assertConfig(actor);
  const [settings, departments, advanced] = await Promise.all([
    getHrPerfSettings(),
    prisma.hrDepartment.findMany({ where: { archivedAt: null }, select: { id: true, name: true }, orderBy: [{ name: "asc" }, { id: "asc" }] }),
    hasPerfAdvanced()
  ]);
  return { defaults: hrPerfCycleDefaults(perfToday(), settings), scales: settings.scales.filter((s) => !s.archived), competencies: usable(settings), departments, advanced };
}

export async function previewPerfCycle(actor: HrPerfActor, body: unknown): Promise<HrPerfCyclePreview> {
  assertConfig(actor);
  return perfPreview(hrPerfCycleInputSchema.parse(body), (await getHrPerfSettings()).competencies);
}

/* ---------- A draft ---------- */

/** D4: whoever sets a cycle up may not pick their own reviewer, unless they have no manager who could be it. */
async function assertOwnReviewer(actor: HrPerfActor, named: ReadonlyArray<{ personId: string; reviewerId: string | null }>, stored?: PerfCycleRecord): Promise<void> {
  const own = named.find((r) => r.personId === actor.id);
  if (!own?.reviewerId) return;
  // Chosen before, by somebody else or while they had no manager: not their pick now, so it does not stand in the way of a save.
  if (stored?.config.reviewers.some((r) => r.personId === actor.id && r.reviewerId === own.reviewerId)) return;
  const me = await prisma.user.findUnique({ where: { id: actor.id }, select: { managerId: true } });
  if (!me?.managerId || me.managerId === own.reviewerId) return;
  if ((await prisma.user.count({ where: { id: me.managerId, ...HR_ORG_PERSON_WHERE } })) > 0) throw perfOwn();
}

async function assertUsable(actor: HrPerfActor, cycle: HrPerfCycleInput, stored?: PerfCycleRecord): Promise<void> {
  const settings = await getHrPerfSettings();
  if (!settings.scales.some((s) => s.id === cycle.scaleId && !s.archived)) throw perfInvalid("Choose a rating scale in use.");
  const named = [...new Set(cycle.reviewers.map((r) => r.reviewerId))];
  if (named.length > 0) {
    const active = await prisma.user.findMany({ where: { id: { in: named }, ...HR_ORG_PERSON_WHERE }, select: { id: true } });
    if (!named.every((id) => active.some((a) => a.id === id))) throw perfPersonInvalid();
  }
  await assertOwnReviewer(actor, cycle.reviewers, stored);
}

const columnsOf = (cycle: HrPerfCycleInput) => ({ name: cycle.name, periodStart: cycle.periodStart, periodEnd: cycle.periodEnd, publishOn: cycle.publishOn, config: json(cycle) });

export async function createPerfCycle(actor: HrPerfActor, body: unknown): Promise<HrPerfCycleView> {
  assertConfig(actor);
  const cycle = hrPerfCycleInputSchema.parse(body);
  await assertHrmsModuleEnabled("performance");
  await assertUsable(actor, cycle);
  const id = await perfTransaction(async (tx) => {
    const row = await tx.hrPerfCycle.create({ data: { ...columnsOf(cycle), status: "DRAFT", createdById: actor.id }, select: { id: true } });
    await auditCycle(tx, actor, "cycle_created", row.id);
    return row.id;
  });
  return getPerfCycle(actor, id);
}

/** The cycle under its lock, in the expected status and version. */
async function lockedCycle(tx: Tx, id: string, status: HrPerfCycleStatus, version?: number): Promise<PerfCycleRecord> {
  await lockCycle(tx, id);
  const cycle = await loadCycle(tx, id);
  if (cycle.status !== status) throw perfState(status === "DRAFT" ? "This cycle is open already." : "This cycle is not open.");
  if (version !== undefined) assertVersion(cycle.version, version);
  return cycle;
}

export async function savePerfCycle(actor: HrPerfActor, id: string, body: unknown): Promise<HrPerfCycleView> {
  assertConfig(actor);
  const { version, cycle } = hrPerfCycleSaveSchema.parse(body);
  await assertHrmsModuleEnabled("performance");
  // Read before the lock; another version by then is refused below.
  await assertUsable(actor, cycle, await loadCycle(prisma, id));
  await perfTransaction(async (tx) => {
    const now = await lockedCycle(tx, id, "DRAFT", version);
    await tx.hrPerfCycle.update({ where: { id: now.id }, data: { ...columnsOf(cycle), version: { increment: 1 } }, select: { id: true } });
    await auditCycle(tx, actor, "cycle_updated", now.id);
  });
  return getPerfCycle(actor, id);
}

export async function removePerfCycle(actor: HrPerfActor, id: string, version: number): Promise<void> {
  assertConfig(actor);
  await perfTransaction(async (tx) => {
    const now = await lockedCycle(tx, id, "DRAFT", version);
    await tx.hrPerfCycle.delete({ where: { id: now.id }, select: { id: true } });
    await auditCycle(tx, actor, "cycle_deleted", now.id);
  });
}

/* ---------- Opening ---------- */

/** One entry per person, with its sheet and both review rows, so that every later save is an UPDATE of a row that exists. */
async function insertEntries(tx: Tx, cycleId: string, people: readonly PerfCandidate[]): Promise<void> {
  for (let i = 0; i < people.length; i += CHUNK) {
    const part = people.slice(i, i + CHUNK);
    await tx.hrPerfEntry.createMany({
      data: part.map((p) => ({ cycleId, userId: p.userId, reviewerId: p.reviewerId as string, reviewerNamed: p.reviewerNamed, state: "ACTIVE", departmentId: p.departmentId, departmentName: p.departmentName, gradeId: p.gradeId }))
    });
    const made = await tx.hrPerfEntry.findMany({ where: { cycleId, userId: { in: part.map((p) => p.userId) } }, select: { id: true } });
    await tx.hrPerfSheet.createMany({ data: made.map((e) => ({ entryId: e.id, status: "DRAFT" })) });
    await tx.hrPerfReview.createMany({ data: made.flatMap((e) => ["SELF", "MANAGER"].map((kind) => ({ entryId: e.id, kind, status: "DRAFT" }))) });
  }
}

/** Everybody in the cycle and their reviewers, one notice each, also for somebody who is both. Never whoever opened it. */
async function tellOfOpening(cycle: { id: string; name: string }, openedById: string): Promise<void> {
  const entries = await prisma.hrPerfEntry.findMany({ where: { cycleId: cycle.id }, select: { id: true, userId: true, reviewerId: true } });
  const own = new Map(entries.map((e) => [e.userId, e.id]));
  const reviews = new Map<string, number>();
  for (const { reviewerId } of entries) reviews.set(reviewerId, (reviews.get(reviewerId) ?? 0) + 1);
  const ids = [...new Set([...own.keys(), ...reviews.keys()])].filter((id) => id !== openedById);
  tellEach(ids.map((userId) => ({ userId, notice: perfNotices.cycleOpened(cycle.name, own.get(userId) ?? null, reviews.get(userId) ?? 0) })));
}

export async function openPerfCycle(actor: HrPerfActor, id: string, body: unknown): Promise<HrPerfCycleView> {
  assertConfig(actor);
  const { version, people } = hrPerfCycleOpenSchema.parse(body);
  await assertHrmsModuleEnabled("performance");
  const { phases } = (await loadCycle(prisma, id)).config;
  if (phases.PEER !== null || phases.CALIBRATION !== null) await assertPerfAdvanced();
  const name = await perfTransaction(async (tx) => {
    // The version is compared under the lock, so the steps asked about above are the ones that open.
    const cycle = await lockedCycle(tx, id, "DRAFT", version);
    const settings = await getHrPerfSettings(tx);
    const scale = settings.scales.find((s) => s.id === cycle.config.scaleId && !s.archived);
    if (!scale) throw perfInvalid("Choose a rating scale in use.");
    const reviewed = (await resolvePerfAudience(tx, cycle.config)).filter((p) => p.reviewerId !== null);
    if (reviewed.length !== people) throw perfChanged();
    await tx.hrPerfCycle.update({ where: { id: cycle.id }, data: { status: "OPEN", scale: json(scale), competencies: json(usable(settings)), openedById: actor.id, openedAt: new Date(), version: { increment: 1 } }, select: { id: true } });
    await insertEntries(tx, cycle.id, reviewed);
    await auditCycle(tx, actor, "cycle_opened", cycle.id, { people });
    return cycle.name;
  }, OPENING_TIMEOUT);
  runInBackground(tellOfOpening({ id, name }, actor.id), "hr-performance");
  return getPerfCycle(actor, id);
}

/* ---------- While it is open ---------- */

function assertDatesMayMove(before: HrPerfCycleInput, phases: HrPerfPhases, today: string): void {
  if (hrPerfSteps.some((s) => (before.phases[s] === null) !== (phases[s] === null))) throw perfInvalid("A step cannot be switched on or off once the cycle is open.");
  const [old, next] = [before.phases.PEER, phases.PEER];
  if (!before.peer?.anonymous || !old || !next || old.dueOn === next.dueOn) return;
  // The feedback is shown from the day after: it must not come early, nor close again once shown.
  if (isOver(old, today)) throw perfInvalid("The due date of anonymous peer feedback cannot change after it has passed.");
  if (next.dueOn < today) throw perfInvalid("Anonymous peer feedback cannot be due in the past.");
}

export async function changePerfCycleDates(actor: HrPerfActor, id: string, body: unknown): Promise<HrPerfCycleView> {
  assertConfig(actor);
  const { version, name, phases, publishOn } = hrPerfCycleDatesSchema.parse(body);
  await perfTransaction(async (tx) => {
    const cycle = await lockedCycle(tx, id, "OPEN", version);
    assertDatesMayMove(cycle.config, phases, perfToday());
    await tx.hrPerfCycle.update({ where: { id: cycle.id }, data: { name, publishOn, config: json({ ...cycle.config, name, phases, publishOn }), version: { increment: 1 } }, select: { id: true } });
    await auditCycle(tx, actor, "cycle_dates_changed", cycle.id);
  });
  return getPerfCycle(actor, id);
}

/** Which of these entries asked the person who would now review them: they would read the others' answers and know which is not theirs. */
async function assertNoAuthors(tx: Tx, next: ReadonlyArray<{ entryId: string; reviewerId: string }>): Promise<void> {
  const asked = await tx.hrPerfPeerRequest.findMany({ where: { entryId: { in: next.map((n) => n.entryId) } }, select: { entryId: true, authorId: true } });
  const pairs = new Set(asked.map((a) => `${a.entryId}:${a.authorId}`));
  if (next.some((n) => pairs.has(`${n.entryId}:${n.reviewerId}`))) throw perfPersonInvalid();
}

export async function addPerfPeople(actor: HrPerfActor, id: string, body: unknown): Promise<HrPerfCycleView> {
  assertConfig(actor);
  const { people } = hrPerfAddPeopleSchema.parse(body);
  await assertHrmsModuleEnabled("performance");
  await assertOwnReviewer(actor, people);
  const wanted = [...new Map(people.map((p) => [p.personId, p])).values()];
  await perfTransaction(async (tx) => {
    const cycle = await lockedCycle(tx, id, "OPEN");
    const found = await perfCandidates(tx, wanted);
    if (wanted.some((w) => !found.has(w.personId) || (w.reviewerId !== null && found.get(w.personId)?.reviewerId !== w.reviewerId))) throw perfPersonInvalid();
    const all = [...found.values()];
    if (all.some((p) => p.reviewerId === null)) throw perfNoReviewer();
    const there = await tx.hrPerfEntry.findMany({ where: { cycleId: cycle.id, userId: { in: all.map((p) => p.userId) } }, select: { id: true, userId: true, state: true } });
    if (there.some((e) => e.state !== "LEFT_OUT")) throw perfState("Somebody you chose is in this cycle already.");
    await assertNoAuthors(tx, there.map((e) => ({ entryId: e.id, reviewerId: (found.get(e.userId) as PerfCandidate).reviewerId as string })));
    // Somebody who was left out comes back with what they had.
    for (const entry of there) {
      const p = found.get(entry.userId) as PerfCandidate;
      await tx.hrPerfEntry.update({ where: { id: entry.id }, data: { state: "ACTIVE", reviewerId: p.reviewerId as string, reviewerNamed: p.reviewerNamed, managerToldId: null, version: { increment: 1 } }, select: { id: true } });
    }
    await insertEntries(tx, cycle.id, all.filter((p) => !there.some((e) => e.userId === p.userId)));
    await auditCycle(tx, actor, "people_added", cycle.id, { people: all.length });
  });
  return getPerfCycle(actor, id);
}

/** Hands entries to another reviewer, all or none. The draft review goes along; the former reviewer has no access from the commit on. */
export async function handOverPerfEntries(actor: HrPerfActor, id: string, body: unknown): Promise<HrPerfCycleView> {
  assertConfig(actor);
  const items = [...new Map(hrPerfHandOverSchema.parse(body).items.map((i) => [i.entryId, i])).values()];
  const { cycle, told } = await perfTransaction(async (tx) => {
    await lockEntries(tx, id, items.map((i) => i.entryId));
    const now = await loadCycle(tx, id);
    if (now.status !== "OPEN") throw perfState("This cycle is not open.");
    const records = await loadRecords(tx, { cycleId: now.id, id: { in: items.map((i) => i.entryId) } }, [now]);
    if (records.length !== items.length) throw perfChanged();
    if (records.some((r) => r.entry.userId === actor.id)) throw perfOwn();
    if (records.some((r) => r.facts.state !== "ACTIVE")) throw perfState("This review is finished, or the person was left out.");
    const byId = new Map(records.map((r) => [r.entry.id, r]));
    const found = await perfCandidates(tx, items.map((i) => ({ personId: (byId.get(i.entryId) as PerfRecord).entry.userId, reviewerId: i.reviewerId })));
    const moves = items.map((item) => {
      const record = byId.get(item.entryId) as PerfRecord;
      assertNotErased(record.entry);
      assertVersion(record.entry.version, item.version);
      const next = found.get(record.entry.userId);
      if (item.reviewerId !== null && next?.reviewerId !== item.reviewerId) throw perfPersonInvalid();
      if (!next?.reviewerId) throw perfNoReviewer();
      return { record, entryId: record.entry.id, reviewerId: next.reviewerId, reviewerNamed: next.reviewerNamed };
    });
    await assertNoAuthors(tx, moves);
    // One statement per new reviewer, not per person: 200 at once stay far inside the limit.
    const groups = new Map<string, typeof moves>();
    for (const move of moves) {
      const key = `${move.reviewerId}:${move.reviewerNamed}`;
      groups.set(key, [...(groups.get(key) ?? []), move]);
    }
    for (const group of groups.values()) {
      const [{ reviewerId, reviewerNamed }] = group;
      await tx.hrPerfEntry.updateMany({ where: { id: { in: group.map((m) => m.entryId) } }, data: { reviewerId, reviewerNamed, managerToldId: null, version: { increment: 1 } } });
    }
    const where = { entryId: { in: moves.map((m) => m.entryId) } };
    await tx.hrPerfSheet.updateMany({ where, data: { version: { increment: 1 } } });
    await tx.hrPerfReview.updateMany({ where, data: { version: { increment: 1 } } });
    for (const { record, reviewerId } of moves) await auditEntry(tx, actor, "handed_over", record, { from: record.entry.reviewerId, to: reviewerId });
    return { cycle: now, told: moves.map((m) => m.reviewerId) };
  }, OPENING_TIMEOUT);
  tell(told, perfNotices.handedOver(cycle.name));
  return getPerfCycle(actor, id);
}

/* ---------- Publishing and closing ---------- */

/** Everybody who is ready, by hand (D15). `ready` and `missing` as they were on screen. */
export async function publishPerfCycle(actor: HrPerfActor, id: string, body: unknown): Promise<HrPerfCycleView> {
  assertConfig(actor);
  const sent = hrPerfCountsSchema.parse(body);
  const sole = await soleConfigId();
  const { cycle, ready } = await perfTransaction(async (tx) => {
    const now = await lockedCycle(tx, id, "OPEN");
    const records = await loadRecords(tx, { cycleId: now.id }, [now]);
    const counts = publishCounts(records, sole);
    if (counts.ready !== sent.ready || counts.missing !== sent.missing) throw perfChanged();
    const all = records.filter((r) => isReady(r.facts, r.entry.userId === sole));
    const ids = all.map((r) => r.entry.id);
    await tx.hrPerfEntry.updateMany({ where: { id: { in: ids }, state: "ACTIVE" }, data: { state: "PUBLISHED", publishedAt: new Date(), version: { increment: 1 } } });
    await raiseBelow(tx, ids);
    await tx.hrPerfCycle.update({ where: { id: now.id }, data: { version: { increment: 1 } }, select: { id: true } });
    await auditCycle(tx, actor, "published", now.id, { ready: counts.ready, missing: counts.missing });
    return { cycle: now, ready: all };
  }, OPENING_TIMEOUT);
  tellEach(ready.map((r) => ({ userId: r.entry.userId, notice: perfNotices.published(cycle.name, r.entry.id) })));
  return getPerfCycle(actor, id);
}

/** Nothing is deleted: what has no published result is marked "Not finished". */
export async function closePerfCycle(actor: HrPerfActor, id: string, body: unknown): Promise<HrPerfCycleView> {
  assertConfig(actor);
  const { version, unfinished } = hrPerfCloseSchema.parse(body);
  await perfTransaction(async (tx) => {
    const cycle = await lockedCycle(tx, id, "OPEN", version);
    const open = await tx.hrPerfEntry.findMany({ where: { cycleId: cycle.id, state: "ACTIVE" }, select: { id: true } });
    if (open.length !== unfinished) throw perfChanged();
    const ids = open.map((e) => e.id);
    await tx.hrPerfEntry.updateMany({ where: { id: { in: ids } }, data: { state: "NOT_FINISHED", version: { increment: 1 } } });
    await raiseBelow(tx, ids);
    await tx.hrPerfCycle.update({ where: { id: cycle.id }, data: { status: "CLOSED", closedById: actor.id, closedAt: new Date(), version: { increment: 1 } }, select: { id: true } });
    await auditCycle(tx, actor, "cycle_closed", cycle.id, { unfinished });
  }, OPENING_TIMEOUT);
  return getPerfCycle(actor, id);
}

