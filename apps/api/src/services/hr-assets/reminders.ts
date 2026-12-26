/** The one reminder to confirm equipment, three days after it was issued (programme phase 5 D26). Claimed before it is sent; one message for each person. */
import { prisma } from "../../config/prisma.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { remindHrAssetConfirm } from "./notices.js";

const AFTER_MS = 3 * 86_400_000;

/** The number of people reminded. */
export async function remindHrAssetConfirmations(now: Date): Promise<number> {
  const waiting = await prisma.hrAssetIssue.findMany({
    where: { openKey: { not: null }, confirmState: "WAITING", confirmRemindedAt: null, createdAt: { lte: new Date(now.getTime() - AFTER_MS) } },
    select: { id: true, assetId: true, userId: true }
  });
  const active = await prisma.user.findMany({ where: { AND: [HR_ORG_PERSON_WHERE, { id: { in: [...new Set(waiting.map((w) => w.userId))] } }] }, select: { id: true } });
  let sent = 0;
  for (const { id: userId } of active) {
    const claimed: string[] = [];
    for (const { id, assetId } of waiting.filter((w) => w.userId === userId)) {
      const { count } = await prisma.hrAssetIssue.updateMany({ where: { id, confirmState: "WAITING", confirmRemindedAt: null, openKey: { not: null } }, data: { confirmRemindedAt: now } });
      if (count > 0) claimed.push(assetId);
    }
    if (claimed.length > 0 && (await remindHrAssetConfirm(userId, claimed))) sent += 1;
  }
  return sent;
}
