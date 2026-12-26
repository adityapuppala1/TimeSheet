/** One line on an application's timeline, for the interviews and offers of phase 4. A text is shown to the hiring team, never audited. */
import type { Prisma } from "@prisma/client";
import type { HrApplicationEventKind } from "@timesheet/shared";

/** How somebody told us their answer may speak of the pay (phase 4 D14): without the right to see that, the offer's number is left. */
export const hrTextWithoutPay = (kind: string, text: string | null): string | null => (kind === "OFFER_ACCEPTED" || kind === "OFFER_DECLINED" ? (text?.split("\n", 1)[0] ?? null) : text);

export async function addHrApplicationEvent(tx: Prisma.TransactionClient, applicationId: string, kind: HrApplicationEventKind, byId: string | null, text: string | null = null, at: Date = new Date()): Promise<void> {
  await tx.hrApplicationEvent.create({ data: { applicationId, kind, at, byId, text }, select: { id: true } });
}
