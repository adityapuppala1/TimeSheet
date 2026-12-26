/** Who the support routes are for (programme phase 7 D3): people. An agent or system account gets the 404 of an unknown id everywhere. */
import type { Prisma } from "@prisma/client";
import type { RequestHandler } from "express";
import type { HrOrgPerson } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";

type Tx = Prisma.TransactionClient;

export const hrSupportPeopleOnly: RequestHandler = async (req, _res, next) => {
  try {
    const person = await prisma.user.count({ where: { id: req.user?.id ?? "", ...HR_ORG_PERSON_WHERE } });
    next(person > 0 ? undefined : new AppError(404, "This page was not found.", { code: "HR_NOT_FOUND" }));
  } catch (error) {
    next(error);
  }
};

/** Of these ids, the ones of active people, as the database spells them. */
export async function activeHrPeople(db: Tx, ids: Iterable<string | null>): Promise<Set<string>> {
  const wanted = [...new Set([...ids].filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Set();
  const rows = await db.user.findMany({ where: { id: { in: wanted }, ...HR_ORG_PERSON_WHERE }, select: { id: true } });
  return new Set(rows.map((r) => r.id));
}

export async function searchHrPeople(q: string, take: number, notId: string): Promise<HrOrgPerson[]> {
  const rows = await prisma.user.findMany({
    where: { AND: [HR_ORG_PERSON_WHERE, { id: { not: notId }, name: { contains: q } }] },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take,
    select: { id: true, name: true, avatarUrl: true }
  });
  return rows.map((r) => ({ ...r, active: true }));
}
