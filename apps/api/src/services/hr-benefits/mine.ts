/** What a person sees of their own benefits: what they have, and what they may choose now. */
import type { HrBenefitCost } from "@prisma/client";
import { hrBenefitCostOn, hrBenefitLevels, type HrBenefitLaterChoice, type HrBenefitOccasionView, type HrBenefitOffer, type HrBenefitPlanInfo, type HrMyBenefits } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { benefitToday, dayOf, type HrBenefitActor } from "./core.js";
import { familyOf } from "./family.js";
import { planFiles } from "./files.js";
import { openOccasions, type OpenOccasion } from "./occasions.js";
import { costView } from "./plans.js";
import { loadBenefitPeople, planOf, ruleProblem, type BenefitPeople, type BenefitPerson, type PlanRow } from "./rules.js";
import { choiceDetails } from "./views.js";

const HISTORY_MAX = 100;

function offersOf(o: OpenOccasion, plans: readonly PlanRow[], costs: readonly HrBenefitCost[], person: BenefitPerson, under: BenefitPeople["under"], today: string): HrBenefitOffer[] {
  return plans.flatMap((plan) => {
    const startsOn = o.startsOn(plan);
    if (startsOn === null || ruleProblem(plan.rules, person, under, startsOn) !== null) return [];
    const all = costs.filter((c) => c.planId === plan.id).map((c) => costView(c, today));
    const now = hrBenefitLevels.filter((l) => plan.levels.includes(l)).flatMap((l) => hrBenefitCostOn(all, l, startsOn) ?? []);
    // A plan without a cost on its first day can't be chosen: there is nothing to freeze.
    return now.length === 0 ? [] : [{ planId: plan.id, startsOn, costs: now.map(({ id, level, currency, employee, employer, allowance }) => ({ id, level, currency, employee, employer, allowance })) }];
  });
}
const infoOf = (p: PlanRow, files: HrBenefitPlanInfo["files"]): HrBenefitPlanInfo => ({
  id: p.id, kind: p.kind, slot: p.slot, name: p.name, insurer: p.insurer, policyNumber: p.policyNumber, summary: p.summary, claimHelp: p.claimHelp, claimLink: p.claimLink, claimPhone: p.claimPhone,
  levels: p.levels, relations: p.relations, maxCovered: p.maxCovered, needsNominees: p.needsNominees, files
});

export async function getMyBenefits(actor: HrBenefitActor): Promise<HrMyBenefits> {
  const today = benefitToday();
  const [{ people, under }, rows, family, user] = await Promise.all([
    loadBenefitPeople(prisma, actor.id),
    prisma.hrBenefitEnrolment.findMany({ where: { userId: actor.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: HISTORY_MAX }),
    familyOf(prisma, actor.id, today),
    prisma.user.findUnique({ where: { id: actor.id }, select: { lastWorkingDate: true } })
  ]);
  const [person] = people;
  // An account that is no employee sees what it had and is offered nothing.
  const { occasions, event } = person ? await openOccasions(prisma, person, today) : { occasions: [], event: null };
  const [plans, costs] = await Promise.all([prisma.hrBenefitPlan.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }] }), occasions.length === 0 ? [] : prisma.hrBenefitCost.findMany()]);
  const all = plans.map(planOf);
  const live = all.filter((p) => p.archivedAt === null);
  const [mine, last] = [await choiceDetails(rows, user?.lastWorkingDate ?? null), user?.lastWorkingDate ?? null];
  const laterThan = (day: string): HrBenefitLaterChoice[] =>
    rows
      .filter((r) => r.status === "APPROVED" && dayOf(r.startsOn) >= day && (last === null || r.startsOn <= last))
      .map((r) => ({ id: r.id, slot: r.slot, choice: r.choice as HrBenefitLaterChoice["choice"], plan: all.find((p) => p.id === r.planId)?.name ?? null, startsOn: dayOf(r.startsOn) }));
  const shown: HrBenefitOccasionView[] = occasions.map((o) => ({ occasion: o.occasion, title: o.title, closesOn: o.closesOn, offers: offersOf(o, live, costs, person!, under, today), declineFrom: o.declineFrom, later: laterThan(o.cancelFrom) }));
  const named = new Set([...shown.flatMap((o) => o.offers.map((x) => x.planId)), ...rows.map((r) => r.planId)]);
  const files = await planFiles([...named].filter((id) => id !== null));
  return { today, occasions: shown, plans: all.filter((p) => named.has(p.id)).map((p) => infoOf(p, files.get(p.id) ?? [])), choices: mine, family, event };
}
