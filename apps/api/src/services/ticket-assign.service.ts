/**
 * Giving a ticket to somebody: one write and one notice, for `PATCH /tickets/:id/assign` and for the handover of a leaver's tickets
 * (HRMS programme phase 8 D12). WHO may do it is the caller's to check, because the two have different rules: the route asks the ticket's
 * own rules, the handover asks for the exit.
 */
import type { Prisma } from "@prisma/client";
import { templates } from "./mail-templates.js";
import { dispatchNotification } from "./notify.service.js";
import { htmlToPlainText } from "../utils/sanitize.js";

const USER_SUMMARY = { id: true, name: true, email: true, avatarUrl: true } as const;
const ASSIGNED_INCLUDE = {
  project: { select: { id: true, code: true, name: true, color: true } },
  module: { select: { id: true, name: true } },
  reporter: { select: USER_SUMMARY },
  assignee: { select: USER_SUMMARY }
} as const satisfies Prisma.TicketInclude;
export type AssignedTicket = Prisma.TicketGetPayload<{ include: typeof ASSIGNED_INCLUDE }>;

export function writeTicketAssignee(db: Prisma.TransactionClient, ticket: { id: string; needsReview: boolean }, assigneeId: string | null): Promise<AssignedTicket> {
  return db.ticket.update({
    where: { id: ticket.id },
    // A person handing an intake ticket to somebody IS the review it was waiting for. Unassigning
    // is not, so it leaves the flag alone.
    data: { assigneeId, ...(assigneeId && ticket.needsReview ? { needsReview: false } : {}) },
    include: ASSIGNED_INCLUDE
  });
}

const plainDescription = (html: string | null | undefined) => (html ? htmlToPlainText(html).trim() : "");

/** Nobody is told about what they did themselves. */
export async function tellTicketAssignee(ticket: AssignedTicket, by: { id: string; name: string }): Promise<void> {
  if (!ticket.assignee || ticket.assignee.id === by.id) return;
  await dispatchNotification({
    userId: ticket.assignee.id,
    category: "ticket.assigned",
    title: `Ticket assigned: ${ticket.key}`,
    body: `${by.name} assigned "${ticket.title}" to you.`,
    link: `/app/tickets?open=${ticket.id}`,
    email: {
      templateKey: "ticket.assigned",
      vars: {
        assigneeName: ticket.assignee.name,
        ticketKey: ticket.key,
        title: ticket.title,
        priority: ticket.priority,
        assignedBy: by.name,
        type: ticket.type ?? "",
        module: ticket.module?.name ?? "",
        description: plainDescription(ticket.description)
      },
      fallback: {
        subject: `Ticket ${ticket.key} assigned to you`,
        html: templates.ticketAssigned({
          assigneeName: ticket.assignee.name,
          ticketKey: ticket.key,
          title: ticket.title,
          priority: ticket.priority,
          assignedBy: by.name,
          type: ticket.type ?? null,
          module: ticket.module?.name ?? null,
          description: plainDescription(ticket.description) || null,
          ticketId: ticket.id
        })
      }
    }
  });
}
