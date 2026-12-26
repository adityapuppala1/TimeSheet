/** A leaf (programme phase 5 D12): My HR profile asks it, and what raises the request imports the profile. */
import { prisma } from "../../config/prisma.js";

/** For My HR profile: the sealed fields that wait for a decision, or for their request. */
export async function hrJoiningFieldsWaiting(userId: string): Promise<string[]> {
  const row = await prisma.hrJoinerDetails.findUnique({ where: { userId }, select: { given: true, state: true, requestId: true } });
  if (!row || row.state === "FAILED") return [];
  if (row.state === "WAITING" && row.requestId !== null) {
    const request = await prisma.hrChangeRequest.findUnique({ where: { id: row.requestId }, select: { status: true } });
    if (request?.status === "REJECTED" || request?.status === "CANCELLED") return [];
  }
  return row.given as string[];
}
