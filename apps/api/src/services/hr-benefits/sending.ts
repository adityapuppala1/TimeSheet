/** Notices, and what the worker does: windows that opened, covers HR has to look at, files that were removed. No notice names a plan, an amount or a family member. */
import type { HrBenefitWindow } from "@prisma/client";
import { permissions } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { getHrModuleSettings } from "../hr-module-settings.js";
import { deliverHrNotice, hrNoticeReaders } from "../hr-notice.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { grants, holdsRoleWhere } from "../hr-recipients.js";
import { removeShreddedHrSupportFiles } from "../hr-support/files.js";
import { keepWithModule } from "../module-access.service.js";
import { benefitToday, dateOf, dayOf } from "./core.js";
import { attentionOf, endCoverOfLeavers } from "./leaving.js";
import { BENEFIT_LINK as LINK } from "./notice.js";
import { isWindowOpen } from "./occasions.js";
import { loadBenefitPeople, planOf, ruleProblem } from "./rules.js";

const DESK_LINK = "/app/people/benefits";
const longDay = (at: Date) => at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Everybody a plan is open to on the first day of cover. Who has the notice already is left out, so a round that broke off goes on. */
async function tellWindow(window: HrBenefitWindow): Promise<number> {
  const link = `${LINK}?window=${window.id}`;
  const [{ people, under }, plans, told] = await Promise.all([loadBenefitPeople(prisma), prisma.hrBenefitPlan.findMany({ where: { archivedAt: null } }), hrNoticeReaders("hr.benefits", link)]);
  const rules = plans.map((p) => planOf(p).rules);
  const from = dayOf(window.coverFrom);
  const wanted = people.filter((p) => !told.includes(p.id) && rules.some((r) => ruleProblem(r, p, under, from) === null));
  const open = new Set(await keepWithModule(wanted.map((p) => p.id), "benefits.mine"));
  let sent = 0;
  for (const p of wanted.filter((x) => open.has(x.id))) if (await deliverHrNotice("hr.benefits", p, { title: "You can choose your benefits", body: `You can choose your benefits until ${longDay(window.closesOn)}. Open My benefits to see the plans.`, link, email: true })) sent += 1;
  return sent;
}
/** One notice for all that is new on the list, to everybody who runs benefits. Who went off the list is told of again another time. */
export async function tellBenefitDesk(now: Date = new Date()): Promise<number> {
  const rows = await attentionOf(benefitToday(now));
  const all = { in: rows.flatMap((r) => r.covers.map((c) => c.id)) };
  await prisma.hrBenefitEnrolment.updateMany({ where: { deskToldAt: { not: null }, NOT: { id: all } }, data: { deskToldAt: null } });
  const fresh = rows.filter((r) => r.covers.some((c) => c.deskToldAt === null));
  if (fresh.length === 0) return 0;
  const desk = await prisma.user.findMany({ where: { AND: [HR_ORG_PERSON_WHERE, holdsRoleWhere(grants(permissions.HR_BENEFITS))] }, select: { id: true, name: true } });
  const open = new Set(await keepWithModule(desk.map((p) => p.id), "benefits.desk"));
  const count = new Set(fresh.map((r) => r.person.id)).size;
  const who = count === 1 ? "1 person" : `${count} people`;
  let sent = 0;
  for (const p of desk.filter((x) => open.has(x.id))) if (await deliverHrNotice("hr.benefits", p, { title: "Benefits to look at", body: `The benefits of ${who} need a decision from HR. Open Benefits to see the list.`, link: DESK_LINK, email: true })) sent += 1;
  // Nobody heard of it: the next round tries again.
  if (sent > 0) await prisma.hrBenefitEnrolment.updateMany({ where: { id: { in: fresh.flatMap((r) => r.covers.map((c) => c.id)) } }, data: { deskToldAt: now } });
  return sent;
}
/** The worker's round, while the module is on. With the module off nothing here runs, and nobody's cover changes. */
export async function runHrBenefits(now: Date = new Date()): Promise<number> {
  await endCoverOfLeavers(now);
  return (await tellBenefitDesk(now)) + (await tellWindows(now));
}
async function tellWindows(now: Date): Promise<number> {
  const today = benefitToday(now);
  const { tellWindowOpens } = await getHrModuleSettings("benefits");
  if (!tellWindowOpens) return 0;
  const windows = (await prisma.hrBenefitWindow.findMany({ where: { cancelledAt: null, toldAt: null, opensOn: { lte: dateOf(today) }, closesOn: { gte: dateOf(today) } } })).filter((w) => isWindowOpen(w, today));
  let sent = 0;
  for (const w of windows) {
    sent += await tellWindow(w);
    await prisma.hrBenefitWindow.update({ where: { id: w.id }, data: { toldAt: now }, select: { id: true } });
  }
  return sent;
}

/** The bytes first, then the row. */
export const sweepShreddedBenefitFiles = () =>
  removeShreddedHrSupportFiles(
    (afterId, take) => prisma.hrBenefitFile.findMany({ where: { id: { gt: afterId }, shreddedAt: { not: null }, storageKey: { not: null } }, orderBy: { id: "asc" }, take, select: { id: true, storageKey: true } }),
    (id) => prisma.hrBenefitFile.deleteMany({ where: { id, shreddedAt: { not: null } } })
  );
