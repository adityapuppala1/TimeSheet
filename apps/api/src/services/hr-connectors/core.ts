/** What the outside-services files share: refusals, the request row under its lock, its history, and ending one. */
import type { Prisma } from "@prisma/client";
import type { HrServiceAction, HrServiceErrorCode, HrServiceKind, HrServiceOutcome, HrServiceStatus } from "@timesheet/shared";
import { isHrServiceOver } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { ipOf } from "../hr-organisation/org-shared.js";

export type Tx = Prisma.TransactionClient;
export type HrServiceActor = HrHiringActor;
/** As the tenant client returns it: without the note (TENANT_CLIENT_OMIT). */
export type HrServiceRow = Omit<Prisma.HrServiceRequestGetPayload<object>, "noteEnc">;

export const HR_SERVICE_REQUEST = "HrServiceRequest";
export const HR_SERVICE_CONNECTION = "HrServiceConnection";
/** `provider` of something a person does and records. */
export const HR_BY_HAND = "MANUAL";
/** Behind the `provider` of what was sent with another account of the same service: this connection can't reach it, so a person does. */
const FORMER = "~former";
export const hrFormerProvider = (provider: string): string => `${provider}${FORMER}`;
export const isHrFormerProvider = (provider: string): boolean => provider.endsWith(FORMER);
export const hrProviderIdOf = (provider: string): string => (isHrFormerProvider(provider) ? provider.slice(0, -FORMER.length) : provider);

export const hrServiceNotFound = () => new AppError(404, "This was not found.", { code: "HR_SERVICE_NOT_FOUND" });
export const hrServiceState = (message: string) => new AppError(409, message, { code: "HR_SERVICE_STATE" });
export const hrServiceInvalid = (message: string) => new AppError(422, message, { code: "HR_SERVICE_INVALID" });
export const hrServiceChanged = () => new AppError(409, "This changed in the meantime. Reload it, then try again.", { code: "HR_SERVICE_CHANGED" });
export const hrServiceTaken = () => new AppError(409, "One is already going on. Finish or cancel it first.", { code: "HR_SERVICE_STATE" });

export const kindOf = (row: { kind: string }) => row.kind as HrServiceKind;
export const isOver = (row: { status: string }) => isHrServiceOver(row.status as HrServiceStatus);
export const dayOf = (at: Date | null): string | null => at?.toISOString().slice(0, 10) ?? null;
export const dateOf = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

/** One open check per application and one signature per offer; one posting per job and board. */
export function openKeyOf(row: Pick<HrServiceRow, "kind" | "jobId" | "applicationId" | "offerId" | "provider" | "title">): string {
  if (row.kind === "BACKGROUND_CHECK") return `CHECK:${row.applicationId}`;
  if (row.kind === "E_SIGNATURE") return `SIGN:${row.offerId}`;
  return `POST:${row.jobId}:${row.provider === HR_BY_HAND ? row.title.toLowerCase().slice(0, 120) : "@service"}`;
}

export async function lockHrService(tx: Tx, id: string): Promise<HrServiceRow | null> {
  await tx.$queryRaw`SELECT id FROM \`HrServiceRequest\` WHERE id = ${id} FOR UPDATE`;
  return tx.hrServiceRequest.findUnique({ where: { id } });
}

export interface HrServiceEventInput {
  kind: string;
  requestId?: string | null;
  direction: "OUT" | "IN" | "HERE";
  action: HrServiceAction;
  outcome?: HrServiceOutcome;
  code?: HrServiceErrorCode | null;
  byId?: string | null;
}
/** Codes and ids only. */
export async function addHrServiceEvent(db: Tx, { kind, requestId = null, direction, action, outcome = "OK", code = null, byId = null }: HrServiceEventInput): Promise<void> {
  await db.hrServiceEvent.create({ data: { kind, requestId, direction, action, outcome, code, byId }, select: { id: true } });
}

/** Ends a locked request; its place is free for another one. */
export const endHrServiceTx = (tx: Tx, row: HrServiceRow, status: "DONE" | "DECLINED" | "CANCELLED", more: Prisma.HrServiceRequestUpdateInput = {}, now: Date = new Date()) =>
  tx.hrServiceRequest.update({ where: { id: row.id }, data: { status, openKey: null, doneAt: now, errorCode: null, version: { increment: 1 }, ...more }, select: { id: true } });

/** Ids, codes and field names only. */
export const auditHrService = (tx: Tx, actor: HrServiceActor, what: string, row: Pick<HrServiceRow, "id" | "kind" | "jobId" | "applicationId" | "offerId">, metadata: object = {}) =>
  auditTx(tx, actor.id, `hr.service_${what}`, HR_SERVICE_REQUEST, row.id, { kind: row.kind, jobId: row.jobId, applicationId: row.applicationId, offerId: row.offerId, ...metadata }, ipOf(actor));
