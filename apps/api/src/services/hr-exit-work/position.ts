/** The leaver's position on the exit work page (programme phase 8 D14). The holder is never cleared: an inactive holder counts as none. */
import type { Prisma } from "@prisma/client";
import type { HrExitPosition } from "@timesheet/shared";
import { hrDaysAfter } from "../hr-working-days.js";
import { hrVacancyOf } from "../hr-positions/position-rules.js";
import { loadHrHolders } from "../hr-positions/position-shared.js";
import { canRaiseHrRequisitions, hrPositionScope, visibleHrRequisitions } from "../hr-requisitions/access.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { dayOf, type ExitSight } from "./access.js";
import type { HrExitActor } from "./settings.js";

type Tx = Prisma.TransactionClient;
const LIVE = ["DRAFT", "PENDING", "APPROVED"];
const MADE = "There is a hiring request for this already.";

type Asked = { requisition: HrExitPosition["requisition"]; hidden: boolean };
/** The latest live request for the position or the person. Its code only for who may open it. */
async function requisitionFor(db: Tx, viewer: HrExitActor, positionId: string | null, leaverId: string): Promise<Asked> {
  const where: Prisma.HrRequisitionWhereInput = { OR: [...(positionId === null ? [] : [{ openKey: positionId }]), { replacesId: leaverId, status: { in: LIVE } }] };
  const found = await db.hrRequisition.findFirst({ where: { AND: [where, await visibleHrRequisitions(viewer)] }, orderBy: { createdAt: "desc" }, select: { id: true, code: true } });
  if (found) return { requisition: found, hidden: false };
  return { requisition: null, hidden: (await db.hrRequisition.count({ where })) > 0 };
}

/** Why no request can be started, or null. */
function refusal(f: { hiring: boolean; asked: Asked; vacant: boolean; inScope: boolean; from: string }): string | null {
  if (f.asked.requisition !== null) return null;
  if (f.asked.hidden) return MADE;
  if (!f.hiring) return "Hiring is switched off in this workspace.";
  if (!f.vacant) return `A replacement can be requested once the position is vacant, from ${f.from} on.`;
  return f.inScope ? null : "HR starts the request for this position.";
}

/** null: this reader raises no hiring requests. An empty `id`: the leaver holds no position, and the request names the person instead. */
export async function exitPositionOf(db: Tx, viewer: HrExitActor, sight: ExitSight): Promise<HrExitPosition | null> {
  if (!(sight.manages || sight.manager) || !(await canRaiseHrRequisitions(viewer))) return null;
  const hiring = await isHrmsModuleOn("hiring");
  const vacantFrom = dayOf(hrDaysAfter(sight.exit.lastWorkingDate, 1));
  const position = await db.hrPosition.findUnique({ where: { holderId: sight.leaver.id }, select: { id: true, code: true, title: true, status: true, holderId: true, vacantSince: true } });
  const asked = await requisitionFor(db, viewer, position?.id ?? null, sight.leaver.id);
  if (!position) {
    const why = refusal({ hiring, asked, vacant: true, inScope: true, from: vacantFrom });
    const can = why === null && asked.requisition === null;
    return { id: "", code: "", title: "", vacant: false, vacantFrom: null, requisition: asked.requisition, requestPath: can ? `/app/hiring/requisitions/new?replacesId=${sight.leaver.id}` : null, why };
  }
  const { vacant } = hrVacancyOf(position, (await loadHrHolders(db, [position.holderId])).get(position.holderId ?? ""));
  const inScope = (await db.hrPosition.count({ where: { AND: [{ id: position.id }, await hrPositionScope(viewer)] } })) > 0;
  const why = refusal({ hiring, asked, vacant, inScope, from: vacantFrom });
  const can = why === null && asked.requisition === null;
  return {
    id: position.id,
    code: position.code,
    title: position.title,
    vacant,
    vacantFrom: position.status === "OPEN" ? vacantFrom : null,
    requisition: asked.requisition,
    requestPath: can ? `/app/hiring/requisitions/new?positionId=${position.id}` : null,
    why
  };
}
