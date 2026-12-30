/** May an expense batch be paid with the salary of this month? Asked by the expenses module, under its locks. */
import { claimState } from "../hr-expenses/access.js";
import type { Tx } from "./core.js";
import { loadSetup } from "./setup.js";

export async function assertSalaryTakes(tx: Tx, month: string, currency: string): Promise<void> {
  if (currency !== "INR") throw claimState("Only claims in rupees can be paid with the salary.");
  const setup = await loadSetup(tx, month);
  if (setup.waiting("POLICY", "WORKED_OUT_BY") || setup.policy("WORKED_OUT_BY")?.by !== "OWN") throw claimState("The salary of this month is not worked out here, so it can't pay expenses.");
  // The run stays as it is until this batch is stored: an approval either sees the batch or comes first.
  await tx.$queryRaw`SELECT id FROM \`HrSalaryRun\` WHERE liveKey = ${month} FOR UPDATE`;
  const closed = await tx.hrSalaryRun.count({ where: { kind: "MONTH", month: { gte: month }, state: { in: ["SENT", "APPROVED", "PAID"] } } });
  if (closed > 0) throw claimState("The salary of this month is sent for approval or approved already. Choose a later month.");
}
