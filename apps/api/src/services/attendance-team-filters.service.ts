/**
 * Attendance → Team filters (Department / Manager / Location), sort and group-by, shared by every
 * Team read: who's in (/team/today), the map, the team calendar (/day-grid?scope=team), Insights
 * (/analytics/team and its insights) and unexplained days.
 *
 * THE RULE THAT MATTERS: filters only ever NARROW. `withTeamFilters(scopeWhere, filters)` ANDs the
 * filter clauses onto the caller's scope (attendance-team.service.ts#peopleWhere), never replaces
 * it. A manager who passes another team's managerId gets the intersection of "reports to me" and
 * "reports to them", which is nobody, never the other team.
 *
 * SEMANTICS: OR within one dimension (Engineering OR Sales), AND across dimensions (Engineering AND
 * reports to Max). NONE_KEY ("__none__") is the "No department / No manager / No site" bucket; an
 * empty department string counts as none.
 *
 * Query strings: Express 5's simple parser gives `departments=a&departments=b` as an array and
 * axios's default `departments[]=a` as a `departments[]` key; both are accepted. Parsed by hand here
 * because validate() discards its parse.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { assertTeamScope, peopleWhere } from "./attendance-team.service.js";

export const NONE_KEY = "__none__";
export const MAX_FILTER_VALUES = 50;

export interface TeamFilters {
  departments: string[];
  managerIds: string[];
  siteIds: string[];
}

export const TEAM_SORT_KEYS = ["name", "department", "manager", "site", "punch", "status"] as const;
export type TeamSortKey = (typeof TEAM_SORT_KEYS)[number];
export const TEAM_GROUP_KEYS = ["none", "department", "manager", "site"] as const;
export type TeamGroupKey = (typeof TEAM_GROUP_KEYS)[number];

export interface TeamListOptions {
  sort: TeamSortKey;
  dir: "asc" | "desc";
  group: TeamGroupKey;
}

const departmentValue = z.string().trim().min(1).max(80);
const idValue = z.string().trim().min(1).max(64);

function listOf(query: Record<string, unknown>, key: string, item: z.ZodString): string[] {
  const raw = query[key] ?? query[`${key}[]`];
  if (raw === undefined || raw === "") return [];
  const values = Array.isArray(raw) ? raw : [raw];
  return [...new Set(z.array(item).max(MAX_FILTER_VALUES, `Pick at most ${MAX_FILTER_VALUES} values for ${key}.`).parse(values))];
}

/** The three filter lists from a query string. Throws a ZodError (422) on anything malformed. */
export function parseTeamFilters(query: Record<string, unknown>): TeamFilters {
  return {
    departments: listOf(query, "departments", departmentValue),
    managerIds: listOf(query, "managerIds", idValue),
    siteIds: listOf(query, "siteIds", idValue)
  };
}

const listOptionsSchema = z.object({
  sort: z.enum(TEAM_SORT_KEYS).default("name"),
  dir: z.enum(["asc", "desc"]).default("asc"),
  group: z.enum(TEAM_GROUP_KEYS).default("none")
});

export function parseListOptions(query: Record<string, unknown>): TeamListOptions {
  return listOptionsSchema.parse({ sort: query.sort, dir: query.dir, group: query.group });
}

export function hasFilters(f: TeamFilters | null | undefined): f is TeamFilters {
  return Boolean(f && (f.departments.length || f.managerIds.length || f.siteIds.length));
}

/** One dimension as a Prisma clause: its values ORed, the none bucket included when picked. */
function dimension(values: string[], field: "department" | "managerId" | "siteId"): Prisma.UserWhereInput | null {
  if (values.length === 0) return null;
  const real = values.filter((v) => v !== NONE_KEY);
  const either: Prisma.UserWhereInput[] = [];
  if (real.length) either.push({ [field]: { in: real } });
  if (values.includes(NONE_KEY)) {
    either.push({ [field]: null });
    if (field === "department") either.push({ department: "" });
  }
  return either.length === 1 ? either[0] : { OR: either };
}

/** The filter clauses alone (AND across dimensions). Null when nothing is filtered. Pure. */
export function filterClauses(f: TeamFilters): Prisma.UserWhereInput[] {
  return [dimension(f.departments, "department"), dimension(f.managerIds, "managerId"), dimension(f.siteIds, "siteId")].filter(
    (c): c is Prisma.UserWhereInput => c !== null
  );
}

/**
 * The scope with the filters ANDed on. Unchanged (same object shape) when nothing is filtered, so
 * every existing caller and test keeps its exact query. Pure.
 */
export function withTeamFilters(scopeWhere: Prisma.UserWhereInput, f: TeamFilters | null | undefined): Prisma.UserWhereInput {
  if (!hasFilters(f)) return scopeWhere;
  return { AND: [scopeWhere, ...filterClauses(f)] };
}

/** A short stable key for caches (AI insights): order-insensitive, 16 hex chars. Pure. */
export function filtersKey(f: TeamFilters | null | undefined): string {
  if (!hasFilters(f)) return "";
  const part = (k: string, v: string[]) => (v.length ? `${k}=${[...v].map((x) => x.toLowerCase()).sort().join(",")}` : "");
  const text = [part("d", f.departments), part("m", f.managerIds), part("s", f.siteIds)].filter(Boolean).join(";");
  return `f:${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
}

/* ------------------------------- people facts for grouping ------------------------------- */

export interface OrgFacts {
  department: string | null;
  manager: { id: string; name: string } | null;
  site: { id: string; name: string } | null;
}

/** What a person row carries for the filter bar, the group headers and the CSV. */
export const ORG_SELECT = {
  department: true,
  manager: { select: { id: true, name: true } },
  site: { select: { id: true, name: true } }
} as const;

export function orgFactsOf(p: { department?: string | null; manager?: { id: string; name: string } | null; site?: { id: string; name: string } | null }): OrgFacts {
  const department = p.department?.trim() ? p.department.trim() : null;
  return { department, manager: p.manager ?? null, site: p.site ?? null };
}

/** The group a person falls into: a key (NONE_KEY for the none bucket) and a label. Pure. */
export function groupOf(group: TeamGroupKey, facts: OrgFacts): { key: string; label: string } {
  if (group === "department") return facts.department ? { key: facts.department.toLowerCase(), label: facts.department } : { key: NONE_KEY, label: "No department" };
  if (group === "manager") return facts.manager ? { key: facts.manager.id, label: facts.manager.name } : { key: NONE_KEY, label: "No manager" };
  if (group === "site") return facts.site ? { key: facts.site.id, label: facts.site.name } : { key: NONE_KEY, label: "No site" };
  return { key: "all", label: "Everyone" };
}

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** Compare two optional strings; missing values always sort last, whatever the direction. */
export function compareOptional(a: string | null | undefined, b: string | null | undefined, dir: 1 | -1): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return collator.compare(a, b) * dir;
}

/**
 * Sort rows for a paged list: by group first (none bucket last) so a page holds whole runs of a
 * group, then the chosen key, then name as the tie-break. Stable and pure.
 */
export function sortForList<T>(
  rows: readonly T[],
  opts: TeamListOptions,
  read: { name: (r: T) => string; facts: (r: T) => OrgFacts; punch?: (r: T) => string | null; status?: (r: T) => string }
): T[] {
  const dir: 1 | -1 = opts.dir === "desc" ? -1 : 1;
  const value = (r: T): string | null => {
    const f = read.facts(r);
    switch (opts.sort) {
      case "department":
        return f.department;
      case "manager":
        return f.manager?.name ?? null;
      case "site":
        return f.site?.name ?? null;
      case "punch":
        return read.punch ? read.punch(r) : null;
      case "status":
        return read.status ? read.status(r) : null;
      default:
        return read.name(r);
    }
  };
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      if (opts.group !== "none") {
        const ga = groupOf(opts.group, read.facts(a.r));
        const gb = groupOf(opts.group, read.facts(b.r));
        if (ga.key !== gb.key) {
          if (ga.key === NONE_KEY) return 1;
          if (gb.key === NONE_KEY) return -1;
          return collator.compare(ga.label, gb.label);
        }
      }
      return compareOptional(value(a.r), value(b.r), dir) || collator.compare(read.name(a.r), read.name(b.r)) || a.i - b.i;
    })
    .map(({ r }) => r);
}

/* ------------------------------------ filter options ------------------------------------ */

export interface FilterOption {
  value: string;
  label: string;
  count: number;
}

export interface TeamFilterOptions {
  departments: FilterOption[];
  managers: FilterOption[];
  sites: FilterOption[];
  total: number;
}

function sortOptions(options: FilterOption[]): FilterOption[] {
  return options.sort((a, b) => {
    if (a.value === NONE_KEY) return 1;
    if (b.value === NONE_KEY) return -1;
    return collator.compare(a.label, b.label);
  });
}

/**
 * The departments, managers and sites that at least one person IN THE CALLER'S SCOPE has, each
 * with how many of those people it holds, plus the "none" buckets. Counts are over the whole scope
 * (not cross-filtered), so picking one value never makes the others disappear.
 *
 * Three grouped counts and two name lookups, whatever the size of the team.
 */
export async function getTeamFilterOptions(actor: { id: string; role: string }): Promise<TeamFilterOptions> {
  const scope = assertTeamScope(actor.role);
  const where = peopleWhere(scope, actor.id);
  const [byDept, byManager, bySite, total] = await Promise.all([
    prisma.user.groupBy({ by: ["department"], where, _count: { _all: true } }),
    prisma.user.groupBy({ by: ["managerId"], where, _count: { _all: true } }),
    prisma.user.groupBy({ by: ["siteId"], where, _count: { _all: true } }),
    prisma.user.count({ where })
  ]);
  const managerIds = byManager.map((g) => g.managerId).filter((id): id is string => Boolean(id));
  const siteIds = bySite.map((g) => g.siteId).filter((id): id is string => Boolean(id));
  const [managers, sites] = await Promise.all([
    managerIds.length ? prisma.user.findMany({ where: { id: { in: managerIds } }, select: { id: true, name: true } }) : [],
    siteIds.length ? prisma.attendanceSite.findMany({ where: { id: { in: siteIds } }, select: { id: true, name: true } }) : []
  ]);
  const managerName = new Map(managers.map((m) => [m.id, m.name]));
  const siteName = new Map(sites.map((s) => [s.id, s.name]));

  // Departments: case-folded and trimmed, so "Sales" and "sales " are one option; blank = none.
  const depts = new Map<string, FilterOption>();
  for (const g of byDept) {
    const label = g.department?.trim() ?? "";
    const key = label ? label.toLowerCase() : NONE_KEY;
    const entry = depts.get(key) ?? { value: label || NONE_KEY, label: label || "No department", count: 0 };
    entry.count += g._count._all;
    depts.set(key, entry);
  }
  const option = (id: string | null, name: Map<string, string>, noneLabel: string, count: number): FilterOption =>
    id ? { value: id, label: name.get(id) ?? "Unknown", count } : { value: NONE_KEY, label: noneLabel, count };

  return {
    departments: sortOptions([...depts.values()]),
    managers: sortOptions(byManager.map((g) => option(g.managerId, managerName, "No manager", g._count._all))),
    sites: sortOptions(bySite.map((g) => option(g.siteId, siteName, "No site", g._count._all))),
    total
  };
}
