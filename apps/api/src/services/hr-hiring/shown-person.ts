/**
 * Which name and phone a caller sees for an application (programme phase 3 D5).
 *
 * People are matched on their email, so whoever adds a known address joins that person. When the person also has an application the
 * caller has no contact rights on, the stored name and phone may be somebody else's work: the caller sees what was sent with THIS
 * application, everywhere, and nothing they can search, compare or edit says whether the two are the same.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { contactHrJobs } from "./access.js";

type Tx = Prisma.TransactionClient;
type Row = { id: string; candidateId: string };

export interface HrShownPerson {
  name: string;
  phone: string;
  /** The name and phone are the ones sent, not the stored ones. */
  shared: boolean;
}

/** Candidate id -> their applications to jobs other than `jobs`. Empty when `jobs` is every job. */
export async function hrApplicationsBeyond(db: Tx, jobs: Prisma.HrJobWhereInput, candidateIds: readonly string[]): Promise<Map<string, string[]>> {
  const beyond = new Map<string, string[]>();
  if (Object.keys(jobs).length === 0 || candidateIds.length === 0) return beyond;
  const own = await db.hrJob.findMany({ where: jobs, select: { id: true } });
  const rows = await db.hrApplication.findMany({ where: { candidateId: { in: [...new Set(candidateIds)] }, erasedAt: null, jobId: { notIn: own.map((j) => j.id) } }, select: { id: true, candidateId: true } });
  for (const r of rows) beyond.set(r.candidateId, [...(beyond.get(r.candidateId) ?? []), r.id]);
  return beyond;
}

export const isHrPersonShared = (beyond: ReadonlyMap<string, string[]>, row: Row) => (beyond.get(row.candidateId) ?? []).some((id) => id !== row.id);

/** Application id -> the person as this caller may see them. A hiring manager's callers still hide the phone (D3). */
export async function hrShownPeople(viewer: HrViewer, rows: readonly Row[], db: Tx = prisma): Promise<Map<string, HrShownPerson>> {
  const candidateIds = [...new Set(rows.map((r) => r.candidateId))];
  const beyond = await hrApplicationsBeyond(db, contactHrJobs(viewer), candidateIds);
  const sharedIds = rows.filter((r) => isHrPersonShared(beyond, r)).map((r) => r.id);
  const [stored, sent] = await Promise.all([
    db.hrCandidate.findMany({ where: { id: { in: candidateIds } }, select: { id: true, name: true, phone: true } }),
    sharedIds.length === 0 ? [] : db.hrApplication.findMany({ where: { id: { in: sharedIds } }, select: { id: true, sentName: true, sentPhone: true } })
  ]);
  const storedOf = new Map(stored.map((c) => [c.id, c]));
  const people = new Map(rows.map((r) => [r.id, { name: storedOf.get(r.candidateId)?.name ?? "", phone: storedOf.get(r.candidateId)?.phone ?? "", shared: false }]));
  for (const s of sent) people.set(s.id, { name: s.sentName ?? "", phone: s.sentPhone ?? "", shared: true });
  // Its row went between the two reads: nothing, never the stored one.
  for (const id of sharedIds) if (!people.get(id)?.shared) people.set(id, { name: "", phone: "", shared: true });
  return people;
}

export async function hrShownPerson(viewer: HrViewer, row: Row, db: Tx = prisma): Promise<HrShownPerson> {
  return (await hrShownPeople(viewer, [row], db)).get(row.id)!;
}
