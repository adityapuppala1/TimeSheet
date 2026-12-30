/**
 * WHAT: the search, chips, status filter, sort, grouping and summary figures of the AI tab's
 * "Capabilities & autonomy" list.
 * WHY ITS OWN FILE: the same split as `lib/email-template-categories.ts`. Pure functions, no React,
 * pinned by tests/unit/ai-capability-filters.test.ts.
 * WHY NOTHING HERE WORKS OUT A LEVEL: `effectiveLevel` and `lockedReason` arrive from the server
 * already decided; these functions only read and count them.
 */
import type { AutonomyEntry, CapabilityArea, CapabilityUsage } from "../../services/api";

/** Display order of the groups and chips. */
export const CAPABILITY_AREAS: ReadonlyArray<{ id: CapabilityArea; label: string; hint: string }> = [
  { id: "tickets", label: "Tickets", hint: "Sorting, summarising and routing work items." },
  { id: "planning", label: "Planning", hint: "Plans, dates, workload and requirements." },
  { id: "changes", label: "Changes", hint: "Drafts and checks for change requests." },
  { id: "engineering", label: "Engineering", hint: "Pull requests, builds and security findings." },
  { id: "writing", label: "Writing and search", hint: "Words and answers a person then uses." },
  { id: "reports", label: "Reports and digests", hint: "Summaries, some sent on a schedule." },
  { id: "identity", label: "Identity", hint: "Face verification. The most constrained part of the product." },
  { id: "attendance", label: "Attendance", hint: "Patterns and summaries from attendance figures." },
  { id: "people", label: "People", hint: "HR help, policies, reviews, joining and leaving." },
  { id: "hiring", label: "Hiring", hint: "Job descriptions, résumés, interviews and offers." },
  { id: "chat", label: "Buddy Chat", hint: "Help in chats, only when a person asks for it." }
];

export const areaLabel = (id: CapabilityArea): string => CAPABILITY_AREAS.find((a) => a.id === id)?.label ?? id;

export type CapabilityStatus = "all" | "on" | "off" | "alone" | "outside" | "failing" | "unused" | "locked";
export type CapabilitySort = "area" | "name" | "used" | "cost" | "failures";

export const CAPABILITY_STATUS_LABEL: Record<CapabilityStatus, string> = {
  all: "Any status",
  on: "Switched on",
  off: "Switched off",
  alone: "Acts on its own",
  outside: "Reads outside text",
  failing: "Has failures",
  unused: "Never used",
  locked: "Locked"
};

export const CAPABILITY_SORT_LABEL: Record<CapabilitySort, string> = {
  area: "Group by area",
  name: "Name A–Z",
  used: "Most used",
  cost: "Highest cost",
  failures: "Most failures"
};

export interface CapabilityFilter {
  search: string;
  area: CapabilityArea | "all";
  status: CapabilityStatus;
  sort: CapabilitySort;
}

/** Reads the filters from the address; anything unrecognised falls back to "show everything". */
export function filterFromParams(params: URLSearchParams): CapabilityFilter {
  const area = params.get("area");
  const status = params.get("status") ?? "";
  const sort = params.get("sort") ?? "";
  return {
    search: params.get("q") ?? "",
    area: CAPABILITY_AREAS.find((a) => a.id === area)?.id ?? "all",
    status: Object.hasOwn(CAPABILITY_STATUS_LABEL, status) ? (status as CapabilityStatus) : "all",
    sort: Object.hasOwn(CAPABILITY_SORT_LABEL, sort) ? (sort as CapabilitySort) : "area"
  };
}

export const hasSwitch = (c: AutonomyEntry): boolean => c.control !== null;

/** One with options is on when any of them is. One with no switch of its own can still be off,
 *  because it follows another page's switch; the server says which. */
export function isOn(c: AutonomyEntry): boolean {
  return c.options.length > 0 ? c.options.some((o) => o.enabled) : c.enabled;
}

export const actsAlone = (c: AutonomyEntry): boolean => isOn(c) && c.effectiveLevel !== "SUGGEST";

/** False for one that never calls a model (`usage` null). */
export const hasFailures = (c: AutonomyEntry): boolean => (c.usage?.failures30d ?? 0) > 0;

/** Failing, or still switched on although the plan or module behind it is off. */
export const needsAttention = (c: AutonomyEntry): boolean =>
  hasFailures(c) || (c.lockedReason !== null && hasSwitch(c) && isOn(c));

const STATUS_TEST: Record<CapabilityStatus, (c: AutonomyEntry) => boolean> = {
  all: () => true,
  on: isOn,
  off: (c) => !isOn(c),
  alone: actsAlone,
  outside: (c) => c.actsOnUntrustedInput,
  failing: hasFailures,
  unused: (c) => c.usage !== null && c.usage.lastUsedAt === null,
  locked: (c) => c.lockedReason !== null
};

/** Every word must appear somewhere, so a second word narrows the list. */
export function matchesSearch(c: AutonomyEntry, needle: string): boolean {
  const words = needle.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = [c.title, c.description, c.reads ?? "", areaLabel(c.area), c.claimedBy?.name ?? "", ...c.options.map((o) => o.label)]
    .join(" \n ")
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

const areaRank = (id: CapabilityArea): number => CAPABILITY_AREAS.findIndex((a) => a.id === id);
/** What cannot be counted sorts last. */
const figure = (c: AutonomyEntry, key: "calls30d" | "costUsd30d" | "failures30d"): number => c.usage?.[key] ?? -1;
const byName = (a: AutonomyEntry, b: AutonomyEntry): number => a.title.localeCompare(b.title);

const SORTERS: Record<CapabilitySort, (a: AutonomyEntry, b: AutonomyEntry) => number> = {
  // Array.sort is stable, so inside an area the server's order is kept.
  area: (a, b) => areaRank(a.area) - areaRank(b.area),
  name: byName,
  used: (a, b) => figure(b, "calls30d") - figure(a, "calls30d") || byName(a, b),
  cost: (a, b) => figure(b, "costUsd30d") - figure(a, "costUsd30d") || byName(a, b),
  failures: (a, b) => figure(b, "failures30d") - figure(a, "failures30d") || byName(a, b)
};

export function filterCapabilities(rows: AutonomyEntry[], filter: CapabilityFilter): AutonomyEntry[] {
  return rows
    .filter((c) => (filter.area === "all" || c.area === filter.area) && STATUS_TEST[filter.status](c) && matchesSearch(c, filter.search))
    .sort(SORTERS[filter.sort]);
}

/** Chip counts: every filter except the area itself, so picking one chip does not zero the others. */
export function countByArea(rows: AutonomyEntry[], filter: CapabilityFilter): Map<CapabilityArea, number> {
  const counts = new Map<CapabilityArea, number>();
  for (const c of filterCapabilities(rows, { ...filter, area: "all" })) counts.set(c.area, (counts.get(c.area) ?? 0) + 1);
  return counts;
}

export function groupByArea(rows: AutonomyEntry[]) {
  return CAPABILITY_AREAS.map((area) => ({ area, rows: rows.filter((c) => c.area === area.id) })).filter((g) => g.rows.length > 0);
}

export function summarise(rows: AutonomyEntry[]) {
  const switchable = rows.filter(hasSwitch);
  // Calls logged under another capability are in that one's figures already.
  const counted = rows.flatMap((c) => (c.usage && c.usage.sharedWith === null ? [c.usage] : []));
  return {
    switchable: switchable.length,
    on: switchable.filter(isOn).length,
    alone: rows.filter(actsAlone).length,
    calls30d: counted.reduce((sum, u) => sum + u.calls30d, 0),
    costUsd30d: counted.reduce((sum, u) => sum + u.costUsd30d, 0),
    attention: rows.filter(needsAttention).length
  };
}

export function formatCost(usd: number): string {
  if (usd > 0 && usd < 0.01) return "under $0.01";
  return `$${usd.toFixed(2)}`;
}

export function usageLine({ sharedWith, calls30d, failures30d, costUsd30d, lastUsedAt }: CapabilityUsage): string {
  const shared = sharedWith ? ` · counted together with ${sharedWith}` : "";
  if (lastUsedAt === null) return `Never used${shared}`;
  const last = `last used ${new Date(lastUsedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
  if (calls30d === 0) return `No calls in 30 days · ${last}${shared}`;
  const failed = failures30d > 0 ? ` · ${failures30d} failed` : "";
  return `${calls30d.toLocaleString("en-GB")} ${calls30d === 1 ? "call" : "calls"} in 30 days${failed} · ${formatCost(costUsd30d)} · ${last}${shared}`;
}
