/** A notice to one person about their own benefits. It names no plan, no amount and no family member. */
import { prisma } from "../../config/prisma.js";
import { deliverHrNotice } from "../hr-notice.js";

export const BENEFIT_LINK = "/app/benefits";
export async function tellBenefitPerson(userId: string, title: string, body: string): Promise<void> {
  const person = await prisma.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { id: true, name: true } });
  if (person) await deliverHrNotice("hr.benefits", person, { title, body, link: BENEFIT_LINK, email: true });
}
