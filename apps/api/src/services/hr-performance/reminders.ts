/**
 * Reminders (programme phase 6 D19) and the note to HR about new managers (D3). The claim row goes first (UNIQUE cycle, recipient,
 * step, day), so two replicas, or HR and the worker on one day, send one. One notice per recipient and step: the cycle's name and a
 * count, never a person.
 */
import { HR_PERF_STEP_LABELS, hrPerfRemindSchema, type HrPerfStep, type HrPerfStepDates } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { loadHrConfigRecipients } from "../hr-recipients.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import { mayManage, perfForbidden, perfNotStarted, perfReminded, perfState, type HrPerfActor } from "./core.js";
import { activeManagersOf, managerDiffers } from "./lists.js";
import { perfNotices, sendPerfNotice, type PerfNotice } from "./notices.js";
import { loadCycle, loadRecords, perfToday, type PerfCycleRecord, type PerfRecord } from "./records.js";
import { hasGoals, hasStarted, isOpen, isOver, reminderDue } from "./rules.js";
import { getHrPerfSettings } from "./settings.js";
import { audit } from "../audit.service.js";
import { ipOf } from "../hr-organisation/org-shared.js";

type Step = "GOALS" | "SELF" | "PEER" | "REVIEW";
const STEPS: readonly Step[] = ["GOALS", "SELF", "PEER", "REVIEW"];
/** HR's own claim: no person has this id. */
const HR_CLAIM = "*";

const claim = async (cycleId: string, recipientId: string, step: Step, day: string) => (await prisma.hrPerfReminder.createMany({ data: [{ cycleId, recipientId, step, day }], skipDuplicates: true })).count === 1;

const addTo = (map: Map<string, number>, id: string) => map.set(id, (map.get(id) ?? 0) + 1);

interface Due {
  /** Whose own part is open. */
  own: Map<string, number>;
  /** Reviewers, with how many people wait for them. */
  others: Map<string, number>;
}

/**
 * Who still has something to do in this step. An anonymous round reminds everybody who was asked, by hand or by the worker: the email
 * log and the number HR gets back would say otherwise who has answered or declined.
 */
async function whoIsLate(cycle: PerfCycleRecord, step: Step, all: readonly PerfRecord[]): Promise<Due> {
  const due: Due = { own: new Map(), others: new Map() };
  const records = all.filter((r) => isOpen(r.facts) && r.person.active);
  if (step === "PEER") {
    const status = cycle.config.peer?.anonymous === false ? { status: "OPEN" } : {};
    const asked = records.filter((r) => !r.facts.reviewDone).map((r) => r.entry.id);
    const requests = await prisma.hrPerfPeerRequest.findMany({ where: { cycleId: cycle.id, ...status, entryId: { in: asked } }, select: { authorId: true } });
    for (const r of requests) addTo(due.own, r.authorId);
    return due;
  }
  for (const r of records) addRecord(due, r, step);
  return due;
}

function addRecord(due: Due, r: PerfRecord, step: Step): void {
  const f = r.facts;
  if (step === "GOALS" && hasGoals(f)) {
    if (f.sheet === "DRAFT" || f.sheet === "RETURNED") addTo(due.own, r.entry.userId);
    if (f.sheet === "SUBMITTED") addTo(due.others, r.entry.reviewerId);
  }
  if (step === "SELF" && !f.selfDone && !f.reviewDone) addTo(due.own, r.entry.userId);
  if (step === "REVIEW" && !f.reviewDone) addTo(due.others, r.entry.reviewerId);
}

const LINK: Record<Step, string> = { GOALS: "/app/my-goals", SELF: "/app/my-reviews", PEER: "/app/my-reviews", REVIEW: "/app/team/reviews" };
const longDay = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(new Date(`${day}T00:00:00.000Z`));
const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);

function noticeFor(cycle: PerfCycleRecord, step: Step, dates: HrPerfStepDates, own: number, others: number): PerfNotice {
  const label = HR_PERF_STEP_LABELS[step];
  const dueOn = longDay(dates.dueOn);
  const title = `${cycle.name}: ${label.toLowerCase()} due on ${dueOn}`;
  const requests = own === 1 ? "request is" : "requests are";
  const yours = step === "PEER" ? `${own} feedback ${requests} due on ${dueOn}. If you have answered or declined already, there is nothing to do.` : `Your part is due on ${dueOn}.`;
  const waiting = `${people(others)} ${others === 1 ? "waits" : "wait"} for you.`;
  const body = [`${label} for ${cycle.name}.`, ...(own > 0 ? [yours] : []), ...(others > 0 ? [waiting] : [])].join(" ");
  return { title, body, link: own > 0 ? LINK[step] : LINK.REVIEW };
}

async function remindStep(cycle: PerfCycleRecord, step: Step, dates: HrPerfStepDates, day: string): Promise<number> {
  const due = await whoIsLate(cycle, step, await loadRecords(prisma, { cycleId: cycle.id, state: "ACTIVE" }, [cycle]));
  let told = 0;
  await forEachInOrder([...new Set([...due.own.keys(), ...due.others.keys()])], async (id) => {
    if (!(await claim(cycle.id, id, step, day))) return;
    told += await sendPerfNotice([id], noticeFor(cycle, step, dates, due.own.get(id) ?? 0, due.others.get(id) ?? 0));
  });
  return told;
}

/** Why HR cannot remind about this step now; the button and the write ask the same. */
function remindBlock(cycle: PerfCycleRecord, step: Step, today: string): AppError | null {
  const dates = cycle.config.phases[step];
  if (cycle.status !== "OPEN" || dates === null) return perfState("This step is not open.");
  if (!hasStarted(dates, today)) return perfNotStarted();
  if (step === "PEER" && cycle.config.peer?.anonymous && isOver(dates, today)) return perfState("The due date for peer feedback has passed.");
  return null;
}

/** The steps whose reminder this caller could send now, to somebody. */
export async function remindableSteps(actor: HrPerfActor, cycle: PerfCycleRecord, records: readonly PerfRecord[], moduleOn: boolean, today: string): Promise<Set<HrPerfStep>> {
  const open = mayManage(actor) && moduleOn ? STEPS.filter((step) => remindBlock(cycle, step, today) === null) : [];
  if (open.length === 0) return new Set();
  const sent = await prisma.hrPerfReminder.findMany({ where: { cycleId: cycle.id, recipientId: HR_CLAIM, day: today }, select: { step: true } });
  const left = open.filter((step) => !sent.some((s) => s.step === step));
  const due = await Promise.all(left.map((step) => whoIsLate(cycle, step, records)));
  return new Set(left.filter((_step, i) => due[i].own.size + due[i].others.size > 0));
}

/** HR's button: once a day per step. */
export async function remindPerfStep(actor: HrPerfActor, cycleId: string, body: unknown): Promise<{ told: number }> {
  if (!mayManage(actor)) throw perfForbidden();
  const { step } = hrPerfRemindSchema.parse(body);
  await assertHrmsModuleEnabled("performance");
  const cycle = await loadCycle(prisma, cycleId);
  const today = perfToday();
  const block = remindBlock(cycle, step, today);
  if (block) throw block;
  if (!(await claim(cycle.id, HR_CLAIM, step, today))) throw perfReminded();
  await audit(actor.id, "hr.performance_reminded", "HrPerfCycle", cycle.id, { step }, ipOf(actor));
  return { told: await remindStep(cycle, step, cycle.config.phases[step]!, today) };
}

/** The reviewers of a cycle's open manager reviews, for a reminder HR writes itself (programme phase 9). It counts as this step's one
 *  reminder of the day, and nobody is reminded of the step twice in a day. Who is told is up to the caller. */
export async function claimPerfReviewReminder(actor: HrPerfActor, cycleId: string): Promise<string[]> {
  if (!mayManage(actor)) throw perfForbidden();
  await assertHrmsModuleEnabled("performance");
  const cycle = await loadCycle(prisma, cycleId);
  const today = perfToday();
  const block = remindBlock(cycle, "REVIEW", today);
  if (block) throw block;
  const due = await whoIsLate(cycle, "REVIEW", await loadRecords(prisma, { cycleId: cycle.id, state: "ACTIVE" }, [cycle]));
  if (!(await claim(cycle.id, HR_CLAIM, "REVIEW", today))) throw perfReminded();
  const told: string[] = [];
  await forEachInOrder([...due.others.keys()], async (id) => {
    if (await claim(cycle.id, id, "REVIEW", today)) told.push(id);
  });
  return told;
}

/** The reviewers a reminder about a cycle's manager reviews would reach now: nobody while HR cannot send one, or sent it today. Claims nothing. */
export async function countPerfReviewersLate(cycle: PerfCycleRecord): Promise<string[]> {
  const today = perfToday();
  if (remindBlock(cycle, "REVIEW", today) !== null) return [];
  const told = new Set((await prisma.hrPerfReminder.findMany({ where: { cycleId: cycle.id, step: "REVIEW", day: today }, select: { recipientId: true } })).map((r) => r.recipientId));
  if (told.has(HR_CLAIM)) return [];
  const due = await whoIsLate(cycle, "REVIEW", await loadRecords(prisma, { cycleId: cycle.id, state: "ACTIVE" }, [cycle]));
  return [...due.others.keys()].filter((id) => !told.has(id));
}

/** Told once per change: the entry remembers which manager HR was told about. */
async function tellAboutManagers(cycle: PerfCycleRecord): Promise<void> {
  const records = await loadRecords(prisma, { cycleId: cycle.id, state: "ACTIVE" }, [cycle]);
  const managers = await activeManagersOf(prisma, records);
  const moved = records.filter((r) => managerDiffers(r, managers) && r.entry.managerToldId !== r.managerId);
  let news = 0;
  await forEachInOrder(moved, async (r) => {
    // One of two replicas changes the row.
    const told = await prisma.hrPerfEntry.updateMany({ where: { id: r.entry.id, managerToldId: r.entry.managerToldId }, data: { managerToldId: r.managerId } });
    news += told.count;
  });
  if (news > 0) await sendPerfNotice((await loadHrConfigRecipients()).map((p) => p.id), perfNotices.managersChanged(cycle.name, cycle.id, news));
}

/** One workspace's daily run. Counts and codes only in the log. */
export async function runPerfReminders(): Promise<number> {
  if (!(await isHrmsModuleOn("performance"))) return 0;
  const { reminders } = await getHrPerfSettings();
  const open = await prisma.hrPerfCycle.findMany({ where: { status: "OPEN" }, select: { id: true } });
  const today = perfToday();
  let told = 0;
  await forEachInOrder(open, async ({ id }) => {
    try {
      const cycle = await loadCycle(prisma, id);
      await tellAboutManagers(cycle);
      if (!reminders.enabled) return;
      await forEachInOrder(STEPS, async (step) => {
        const dates = cycle.config.phases[step];
        if (dates === null || !hasStarted(dates, today)) return;
        if (step === "PEER" && cycle.config.peer?.anonymous && isOver(dates, today)) return;
        const day = reminderDue(dates.dueOn, reminders.daysBefore, today);
        if (day !== null) told += await remindStep(cycle, step, dates, day);
      });
    } catch (error) {
      console.error(`[hr-performance] reminders of cycle ${id} failed: ${errorCodeOf(error)}`);
    }
  });
  return told;
}
