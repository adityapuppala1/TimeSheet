/**
 * HRMS round 3, phase 5: "Search everyone in the company" on My team, for every signed-in person.
 *
 * WHAT IT RETURNS (an explicit allowlist, the Prisma `select` below): id, name, avatarUrl, designation, department, the WORK
 * email (User.email; the user decided colleagues may see it), the manager's id and name, and the reporting line (the manager
 * chain, top first, names only). NEVER the personal email, phone, HR profile fields, salary, documents or role.
 *
 * WHO IS FINDABLE: active employees only (ACTIVE_AUDIENCE_WHERE, the policy audience's filter: no inactive or deleted accounts, no
 * external and system ones). The tenant is the request's database (tenant context), so another workspace is
 * unreachable. A query shorter than PEOPLE_SEARCH_MIN_QUERY is an empty list; at most PEOPLE_SEARCH_MAX results.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { ACTIVE_AUDIENCE_WHERE } from "./hr-policy-library/policy-audience.js";

export const PEOPLE_SEARCH_MIN_QUERY = 2;
export const PEOPLE_SEARCH_MAX_QUERY = 80;
export const PEOPLE_SEARCH_MAX = 20;
/** The reporting line stops after this many managers (a loop written before loops were refused cannot spin). */
const CHAIN_MAX = 12;

const PERSON_SELECT = {
  id: true,
  name: true,
  email: true,
  avatarUrl: true,
  designation: true,
  department: true,
  managerId: true
} as const satisfies Prisma.UserSelect;

export interface PeopleSearchManagerRef {
  id: string;
  name: string;
}

export interface PeopleSearchResult {
  id: string;
  name: string;
  workEmail: string;
  avatarUrl: string | null;
  designation: string | null;
  department: string | null;
  manager: PeopleSearchManagerRef | null;
  /** The manager chain, top of the company first, ending with the direct manager. Active people only. */
  reportingLine: PeopleSearchManagerRef[];
}

export async function searchPeople(rawQuery: unknown): Promise<PeopleSearchResult[]> {
  const q = typeof rawQuery === "string" ? rawQuery.trim().slice(0, PEOPLE_SEARCH_MAX_QUERY) : "";
  if (q.length < PEOPLE_SEARCH_MIN_QUERY) return [];
  const rows = await prisma.user.findMany({
    where: {
      ...ACTIVE_AUDIENCE_WHERE,
      OR: [{ name: { contains: q } }, { email: { contains: q } }, { designation: { contains: q } }, { department: { contains: q } }]
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: PEOPLE_SEARCH_MAX,
    select: PERSON_SELECT
  });
  if (rows.length === 0) return [];

  // The managers, level by level (one read per level, bounded), active humans only.
  const managers = new Map<string, { id: string; name: string; managerId: string | null }>();
  let pending = [...new Set(rows.map((r) => r.managerId).filter((id): id is string => id !== null))];
  for (let level = 0; level < CHAIN_MAX && pending.length > 0; level++) {
    const found = await prisma.user.findMany({
      where: { ...ACTIVE_AUDIENCE_WHERE, id: { in: pending } },
      select: { id: true, name: true, managerId: true }
    });
    for (const m of found) managers.set(m.id, m);
    pending = [...new Set(found.map((m) => m.managerId).filter((id): id is string => id !== null && !managers.has(id)))];
  }

  return rows.map((r) => {
    const line: PeopleSearchManagerRef[] = [];
    const seen = new Set<string>([r.id]);
    let next = r.managerId;
    while (next && !seen.has(next) && line.length < CHAIN_MAX) {
      const m = managers.get(next);
      if (!m) break;
      seen.add(m.id);
      line.push({ id: m.id, name: m.name });
      next = m.managerId;
    }
    return {
      id: r.id,
      name: r.name,
      workEmail: r.email,
      avatarUrl: r.avatarUrl,
      designation: r.designation,
      department: r.department,
      manager: line[0] ?? null,
      reportingLine: line.reverse()
    };
  });
}
