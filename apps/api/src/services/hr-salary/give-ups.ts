/**
 * Money of the company that somebody gave up: a loan or recovery closed, put off or lowered, a correction rejected that would have taken
 * something back or made a missed contribution. A statutory bonus that two people approved is on the same list when one person closes it or
 * puts it off, though there it is the person who loses. Each is a line of its own, so that a second one, or opening a correction again, can't hide
 * the first. The next approved run lists it and writes its id here; whoever did it can't approve that run.
 */
import { randomUUID } from "node:crypto";
import type { HrSalaryClosedHow } from "@timesheet/shared";
import type { Correction } from "../salary-tax/engine/index.js";
import type { SalaryActor, Tx } from "./core.js";

export type GiveUpOf = { itemId: string } | { correctionId: string };
export async function recordGiveUps(tx: Tx, actor: SalaryActor, of: GiveUpOf, how: readonly HrSalaryClosedHow[]): Promise<void> {
  if (how.length > 0) await tx.hrSalaryGiveUp.createMany({ data: how.map((h) => ({ id: randomUUID(), ...of, how: h, byId: actor.id })) });
}
/** Opened again before any run listed it: nothing was given up. */
export const takeBackGiveUps = (tx: Tx, correctionId: string) => tx.hrSalaryGiveUp.deleteMany({ where: { correctionId, inRunId: null } });

/** What a correction would bring the company or an authority. null: rejecting it gives up nothing of theirs. */
export function owedBy({ earnings, deductions, employerCosts }: Correction): "OVERPAYMENT" | "CONTRIBUTIONS" | null {
  if (earnings < 0n) return "OVERPAYMENT";
  return [...deductions, ...employerCosts].some((l) => l.amount > 0n) ? "CONTRIBUTIONS" : null;
}
