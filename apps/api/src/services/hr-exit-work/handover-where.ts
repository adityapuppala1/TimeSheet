/** What a leaver still holds (programme phase 8 D11). One place, so the list and the counts agree. */
import type { Prisma } from "@prisma/client";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";

export const TICKET_WHERE = { deletedAt: null, status: { notIn: ["RESOLVED", "CLOSED"] } } satisfies Prisma.TicketWhereInput;
export const PROJECT_WHERE = { deletedAt: null, status: "ACTIVE" } satisfies Prisma.ProjectWhereInput;
export const REPORT_WHERE = HR_ORG_PERSON_WHERE satisfies Prisma.UserWhereInput;
export const APPROVAL_WHERE = { status: "PENDING" } satisfies Prisma.HrApprovalStepWhereInput;
