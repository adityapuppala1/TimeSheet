/**
 * The kinds of items a chat shows as a card: for each, what the VIEWER must have, and what is read. Nothing here knows who sent the link.
 *
 *   ticket, project   the address is the Tickets page: the module Tickets and the permission `tickets:view`
 *   sprint            the module Sprints (switch and plan included) and the same permission, as its page asks
 *   all               and then the scope rule of the list screens, `entityWhere`: that one does NOT ask for the permission, so it is asked here
 *
 * GET /api/tickets/:id is no way to ask: it answers 403 for a ticket that exists and 404 for one that does not.
 */
import type { Prisma } from "@prisma/client";
import { permissions, type BuddyCard, type BuddyCardKind } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import type { RequestUser } from "../../../middleware/auth.js";
import { entityWhere } from "../../ai-chat-entity-tools.js";
import { hasModule } from "../../module-access.service.js";

export type CardViewer = Pick<RequestUser, "id" | "role" | "permissions" | "deniedModules">;
type OpenCard = Exclude<BuddyCard, { state: "NONE" }>;
type Found = Map<string, OpenCard>;
interface CardKind {
  module: string;
  /** One query, whatever the ids are: rows that match both the rule and the ids. */
  read: (rule: Record<string, unknown>, ids: string[]) => Promise<Found>;
}

const day = (date: Date) => date.toISOString().slice(0, 10);

const KINDS: Readonly<Record<BuddyCardKind, CardKind>> = {
  ticket: {
    module: "tickets.items",
    read: async (rule, ids) => {
      const rows = await prisma.ticket.findMany({
        where: { AND: [rule as Prisma.TicketWhereInput, { id: { in: ids } }] },
        select: { id: true, key: true, title: true, status: true, dueAt: true, assignee: { select: { name: true } } }
      });
      return new Map(rows.map((t) => [t.id, { state: "OPEN", kind: "ticket", key: t.key, title: t.title, status: t.status, assignee: t.assignee?.name ?? null, dueAt: t.dueAt?.toISOString() ?? null }]));
    }
  },
  project: {
    module: "tickets.items",
    read: async (rule, ids) => {
      const rows = await prisma.project.findMany({ where: { AND: [rule as Prisma.ProjectWhereInput, { id: { in: ids } }] }, select: { id: true, name: true, code: true } });
      return new Map(rows.map((p) => [p.id, { state: "OPEN", kind: "project", name: p.name, key: p.code }]));
    }
  },
  sprint: {
    module: "planning.sprints",
    read: async (rule, ids) => {
      const rows = await prisma.sprint.findMany({ where: { AND: [rule as Prisma.SprintWhereInput, { id: { in: ids } }] }, select: { id: true, name: true, status: true, startDate: true, endDate: true } });
      return new Map(rows.map((s) => [s.id, { state: "OPEN", kind: "sprint", name: s.name, status: s.status, startDate: day(s.startDate), endDate: day(s.endDate) }]));
    }
  }
};

/** Matches nothing. Asked all the same, so that a "no" for the whole kind is the same query as a "no" for one item. */
const NOTHING = { id: "" };

/** The items of one kind this person may open now. */
export async function openCards(viewer: CardViewer, kind: BuddyCardKind, ids: string[]): Promise<Found> {
  const { module, read } = KINDS[kind];
  const may = viewer.permissions.includes(permissions.TICKETS_VIEW) && hasModule(viewer, module);
  const rule = may ? await entityWhere(kind, { req: { user: viewer } }) : null;
  return read(rule ?? NOTHING, ids);
}
