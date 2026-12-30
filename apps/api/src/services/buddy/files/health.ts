/** Files, for the dashboard and its alerts: how the scanner is, what waits, and how much space is taken. */
import { BUDDY_FEW_PEOPLE, type BuddyFilesHealth, type BuddyPlan, type BuddyScannerState } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import type { DayTotals } from "../dashboard/daily.js";
import type { Verdict } from "../dashboard/verdicts.js";
import { readFileState, type FileState } from "./scanner.js";
import { heldByFiles } from "./space.js";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const MB = 1024 * 1024;
/** A restart of the scanner loads its definitions for a few minutes. */
const AWAY_MS = 5 * MINUTE_MS;
const DEFINITIONS_DAYS = 3;

/** `on`: files can be sent. Off, nothing is looked at, and nothing is a problem. */
export function filesVerdicts(state: FileState | null, on: boolean, now: Date): Record<"SCANNER" | "DEFINITIONS" | "INFECTED", Verdict> {
  if (!on || state === null) return { SCANNER: { is: on ? "UNKNOWN" : "GOOD" }, DEFINITIONS: { is: on ? "UNKNOWN" : "GOOD" }, INFECTED: { is: "GOOD" } };
  const age = state.definitionsAt === null ? null : Math.floor((now.getTime() - state.definitionsAt.getTime()) / DAY_MS);
  return {
    SCANNER: scannerVerdict(state, now),
    DEFINITIONS: age === null ? { is: "UNKNOWN" } : definitionsVerdict(age),
    INFECTED: state.infectedAt !== null && now.getTime() - state.infectedAt.getTime() < DAY_MS ? { is: "BAD" } : { is: "GOOD" }
  };
}
const definitionsVerdict = (days: number): Verdict => (days >= DEFINITIONS_DAYS ? { is: "BAD", amount: days } : { is: "GOOD" });
function scannerVerdict(state: FileState, now: Date): Verdict {
  if (state.scanner === "FAILED") return { is: "BAD", amount: 1 };
  if (state.scanner === "AWAY") return now.getTime() - (state.since ?? now).getTime() >= AWAY_MS ? { is: "BAD", amount: 0 } : { is: "DOUBT" };
  return { is: state.scanner === "OK" ? "GOOD" : "UNKNOWN" };
}

/** Sizes in whole megabytes and small numbers hidden, by the rules of dashboard/view.ts: `writers` are the people who can be behind the day's files. */
export async function filesHealth(plan: BuddyPlan, today: DayTotals | undefined): Promise<BuddyFilesHealth> {
  const waiting = { state: "WAITING" };
  const [state, count, oldest, used] = await Promise.all([
    readFileState(),
    prisma.buddyFile.count({ where: waiting }),
    prisma.buddyFile.findFirst({ where: waiting, orderBy: { createdAt: "asc" }, select: { touchedAt: true } }),
    heldByFiles(prisma)
  ]);
  const figure = (value: number) => (value > 0 && (today?.writers ?? 0) < BUDDY_FEW_PEOPLE ? ("FEW" as const) : value);
  return {
    scanner: (state?.scanner ?? "UNKNOWN") as BuddyScannerState,
    message: state?.scanner === "OK" ? null : (state?.message ?? null),
    checkedAt: state?.askedAt?.toISOString() ?? null,
    definitionsAt: state?.definitionsAt?.toISOString() ?? null,
    waiting: figure(count),
    oldestWaitingAt: oldest?.touchedAt.toISOString() ?? null,
    sentToday: figure(today?.filesSent ?? 0),
    refusedToday: figure(today?.filesRefused ?? 0),
    usedBytes: Math.ceil(used / MB) * MB,
    limitBytes: plan.storageMb * MB
  };
}
