/**
 * Ask AI's name -> id resolver (`find_entity`) and the access rules it shares with page context.
 *
 * WHY ONE FILE FOR BOTH: "which Ravi?" and "the ticket on the page I am looking at" are the same
 * question asked two ways — may THIS person see THIS row? So both go through `entityWhere` below,
 * and each kind reuses the rule its list screen already applies:
 *   - person  -> find_people / the Users page: USERS_MANAGE sees the directory; everyone else sees
 *                themselves, their manager and their direct reports. Agents never.
 *   - project -> list_projects / ticketProjectScope (privileged roles unrestricted, everyone else
 *                their own — and, for leads, their reports' — project assignments).
 *   - ticket  -> search_tickets: ticketProjectScope on the ticket's project, soft-deleted excluded.
 *   - sprint  -> sprint_status: ticketProjectScope on the sprint's project, and the Sprints module on.
 *
 * Every query ANDs the rule with the match — never spreads one over the other, since both can
 * filter the same column (`id`).
 *
 * A row outside the rule does not exist as far as the model is concerned: the tool answers
 * "nothing matched", never "you may not see it", so the reply leaks nothing about its existence.
 *
 * READS ONLY, like every other file in the chat's read registry (ask-ai-chat.test.ts greps for it).
 */
import { permissions } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { PERSON_WHERE } from "./people-visibility.service.js";
import { clip } from "./ai-chat-clip.js";
import { gated, isRefused } from "./ai-chat-people-tools.js";
import type { AiChatTool, AiChatToolContext } from "./ai-chat-tools.js";
import { assertSprintsEnabled } from "./planning.service.js";
import { ticketProjectScope } from "./ticket.service.js";
import { hasModule } from "./module-access.service.js";
import { hrDataHasOwnProvider } from "./hr-ai-provider.js";

export const ENTITY_KINDS = ["person", "project", "ticket", "sprint"] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export interface EntityMatch {
  kind: EntityKind;
  id: string;
  /** What a person reads: a name, a key and title, a code and name. */
  label: string;
  /** Disambiguating detail (designation, project code, dates) — what a clarify chip shows. */
  detail?: string;
}

const MAX_PER_KIND = 8;
const NL = "\n";

/** The switch in "Roles & access" for a kind. People and projects have none here. */
const KIND_MODULE: Partial<Record<EntityKind, string>> = { ticket: "tickets.items", sprint: "planning.sprints" };

/** The visibility rule for a kind, as a Prisma where fragment. `null` means "this kind is closed to
 *  this person" (e.g. the Sprints module is off) — the caller treats it as no rows. */
export async function entityWhere(kind: EntityKind, ctx: AiChatToolContext): Promise<Record<string, unknown> | null> {
  if (kind === "person") {
    // Checked as a PERMISSION, like find_people and user.controller.ts — a role name says nothing
    // about a customised role.
    if (ctx.req.user.permissions.includes(permissions.USERS_MANAGE)) return { deletedAt: null, ...PERSON_WHERE };
    const me = ctx.req.user.id;
    return { deletedAt: null, ...PERSON_WHERE, OR: [{ id: me }, { managerId: me }, { reports: { some: { id: me } } }] };
  }
  const needs = KIND_MODULE[kind];
  if (needs && !hasModule(ctx.req.user, needs)) return null;
  if (kind === "sprint") {
    const on = await gated(assertSprintsEnabled);
    if (isRefused(on)) return null;
  }
  const scope = await ticketProjectScope(ctx.req);
  if (kind === "project") return { deletedAt: null, ...(scope.unrestricted ? {} : { id: { in: scope.projectIds } }) };
  if (kind === "ticket") return { deletedAt: null, ...(scope.unrestricted ? {} : { projectId: { in: scope.projectIds } }) };
  return { project: { deletedAt: null }, ...(scope.unrestricted ? {} : { projectId: { in: scope.projectIds } }) };
}

/** Rows of one kind matching `name` (or exactly `id`), within what this person may list. */
export async function findEntities(kind: EntityKind, ctx: AiChatToolContext, match: { name?: string; id?: string }): Promise<EntityMatch[]> {
  const where = await entityWhere(kind, ctx);
  if (!where) return [];
  const name = match.name?.trim() ?? "";
  if (kind === "person") {
    const rows = await prisma.user.findMany({
      where: { AND: [where, match.id ? { id: match.id } : { name: { contains: name } }] },
      select: { id: true, name: true, designation: true, manager: { select: { name: true } } },
      orderBy: { name: "asc" },
      take: MAX_PER_KIND
    });
    if (await hrDataHasOwnProvider()) return rows.map((r) => ({ kind, id: r.id, label: r.name }));
    return rows.map((r) => ({ kind, id: r.id, label: r.name, detail: [r.designation, r.manager ? `reports to ${r.manager.name}` : null].filter(Boolean).join(", ") || undefined }));
  }
  if (kind === "project") {
    const rows = await prisma.project.findMany({
      // AND, not a spread: the scope itself is an `id` filter, and spreading `{ id }` over it would
      // replace the access rule with the requested id — any project by id, for anyone.
      where: { AND: [where, match.id ? { id: match.id } : { OR: [{ name: { contains: name } }, { code: { contains: name } }] }] },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
      take: MAX_PER_KIND
    });
    return rows.map((r) => ({ kind, id: r.id, label: `${r.code} — ${r.name}` }));
  }
  if (kind === "ticket") {
    const rows = await prisma.ticket.findMany({
      where: { AND: [where, match.id ? { id: match.id } : { OR: [{ key: { contains: name } }, { title: { contains: name } }] }] },
      select: { id: true, key: true, title: true, status: true },
      orderBy: { updatedAt: "desc" },
      take: MAX_PER_KIND
    });
    return rows.map((r) => ({ kind, id: r.id, label: `[${r.key}] ${r.title}`, detail: r.status }));
  }
  const rows = await prisma.sprint.findMany({
    where: { AND: [where, match.id ? { id: match.id } : { name: { contains: name } }] },
    select: { id: true, name: true, status: true, startDate: true, endDate: true, project: { select: { code: true } } },
    orderBy: { startDate: "desc" },
    take: MAX_PER_KIND
  });
  return rows.map((r) => ({
    kind,
    id: r.id,
    label: r.name,
    detail: `${r.project.code}, ${r.status}, ${r.startDate.toISOString().slice(0, 10)} to ${r.endDate.toISOString().slice(0, 10)}`
  }));
}

const isKind = (v: unknown): v is EntityKind => typeof v === "string" && (ENTITY_KINDS as readonly string[]).includes(v);

export const AI_CHAT_ENTITY_TOOLS: ReadonlyArray<AiChatTool> = [
  {
    name: "find_entity",
    group: "People",
    description:
      "Resolve a NAME the person used (a colleague, project, ticket or sprint) to the exact record and its id, within what the asker can see — the same rows their list screens show. The tool for 'Ravi', 'the Apollo project', 'sprint 14' before any other lookup about it. Several matches for one name means it is ambiguous: ask which one with a clarify reply, never guess.",
    args: '{ "name": string, "kind"?: "person" | "project" | "ticket" | "sprint" }',
    run: async (args, ctx) => {
      const name = typeof args.name === "string" ? args.name.trim().slice(0, 120) : "";
      if (name.length < 2) return "Give a name of at least two characters.";
      const kinds: EntityKind[] = isKind(args.kind) ? [args.kind] : [...ENTITY_KINDS];
      const found: EntityMatch[] = [];
      for (const kind of kinds) found.push(...(await findEntities(kind, ctx, { name })));
      if (found.length === 0) return `Nothing named "${name}" among the people, projects, tickets and sprints visible to the asker.`;
      const lines = found.map((m) => `${m.kind}: ${m.label}${m.detail ? " (" + m.detail + ")" : ""} · ${m.kind}:${m.id}`);
      const sameKind = found.filter((m) => m.kind === found[0].kind).length;
      const ambiguous = found.length > 1 && (sameKind > 1 || !isKind(args.kind));
      return clip(
        (ambiguous ? `AMBIGUOUS — ${found.length} matches. Unless the conversation already says which one, reply with a clarify action offering these as choices.${NL}` : "") +
          lines.join(NL)
      );
    }
  }
];
