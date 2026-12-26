/**
 * The lines of a handover (programme phase 8 D11): what the leaver holds now, joined with what was planned. The list is read live; only a
 * plan is stored. A project stays with the leaver after it was handed over, so its line is finished by its plan alone.
 */
import type { HrExitHandover, Prisma } from "@prisma/client";
import { HR_HANDOVER_LIST_MAX, hrHandoverKinds, type HrHandoverKind, type HrHandoverState } from "@timesheet/shared";
import type { ExitSight } from "./access.js";
import { APPROVAL_WHERE, PROJECT_WHERE, REPORT_WHERE, TICKET_WHERE } from "./handover-where.js";

type Tx = Prisma.TransactionClient;
const byAge = { orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }], select: { id: true as const } };

/** Of these items (all of them when not named), the ones the leaver still holds. */
export async function heldItems(db: Tx, leaverId: string, kind: HrHandoverKind, take: number, only?: readonly string[]): Promise<string[]> {
  const id = only === undefined ? {} : { id: { in: [...only] } };
  switch (kind) {
    case "TICKET":
      return (await db.ticket.findMany({ where: { ...TICKET_WHERE, assigneeId: leaverId, ...id }, ...byAge, take })).map((r) => r.id);
    case "PROJECT":
      return (await db.project.findMany({ where: { ...PROJECT_WHERE, assignments: { some: { userId: leaverId } }, ...id }, ...byAge, take })).map((r) => r.id);
    case "REPORT":
      return (await db.user.findMany({ where: { ...REPORT_WHERE, managerId: leaverId, ...id }, ...byAge, take })).map((r) => r.id);
    default:
      return (await db.hrApprovalStep.findMany({ where: { ...APPROVAL_WHERE, personId: leaverId, ...id }, ...byAge, take })).map((r) => r.id);
  }
}

export interface HandoverLine {
  kind: HrHandoverKind;
  itemId: string;
  plan: HrExitHandover | null;
  state: HrHandoverState;
}
export interface HandoverLines {
  lines: HandoverLine[];
  more: HrHandoverKind[];
}

/** An item that came back to the leaver after it was handed over is open again; a project never leaves them. */
function heldState(kind: HrHandoverKind, plan: HrExitHandover | null): HrHandoverState {
  if (plan === null) return "OPEN";
  if (plan.doneAt !== null) return kind === "PROJECT" ? "DONE" : "OPEN";
  return plan.newOwnerId === null ? "OPEN" : "PLANNED";
}

export async function handoverLines(db: Tx, exit: Pick<ExitSight["exit"], "id" | "userId">): Promise<HandoverLines> {
  const plans = await db.hrExitHandover.findMany({ where: { exitId: exit.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const lines: HandoverLine[] = [];
  const more: HrHandoverKind[] = [];
  for (const kind of hrHandoverKinds) {
    const held = await heldItems(db, exit.userId, kind, HR_HANDOVER_LIST_MAX + 1);
    if (held.length > HR_HANDOVER_LIST_MAX) more.push(kind);
    const own = plans.filter((p) => p.kind === kind);
    const shown = held.slice(0, HR_HANDOVER_LIST_MAX);
    lines.push(...shown.map((itemId): HandoverLine => {
      const plan = own.find((p) => p.itemId === itemId) ?? null;
      return { kind, itemId, plan, state: heldState(kind, plan) };
    }));
    const beyond = new Set(held);
    const rest = own.filter((p) => !beyond.has(p.itemId));
    // Behind a list that was cut, a planned line may still be the leaver's.
    const still = new Set(held.length > HR_HANDOVER_LIST_MAX ? await heldItems(db, exit.userId, kind, rest.length, rest.map((p) => p.itemId)) : []);
    lines.push(...rest.map((plan): HandoverLine => {
      const ended = plan.doneAt === null ? "GONE" : "DONE";
      return { kind, itemId: plan.itemId, plan, state: still.has(plan.itemId) ? heldState(kind, plan) : ended };
    }));
  }
  return { lines, more };
}

export function handoverCounts(lines: readonly HandoverLine[]): { open: number; planned: number; done: number } {
  const count = (state: HrHandoverState) => lines.filter((l) => l.state === state).length;
  return { open: count("OPEN"), planned: count("PLANNED"), done: count("DONE") };
}
