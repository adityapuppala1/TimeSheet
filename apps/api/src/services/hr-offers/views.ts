/**
 * Offers as the API shows them (programme phase 4 D13, D14). Nothing here holds a pay figure or the letter: those are read through
 * pay-reads.ts, each time audited. Lists are ordered by time alone.
 */
import type { Prisma } from "@prisma/client";
import {
  HR_OFFER_PAGE_SIZE,
  hrOfferListStates,
  hrStrictObject,
  type EmploymentTypeKey,
  type HrApplicationOffers,
  type HrNamed,
  type HrOfferDeclineReason,
  type HrOfferEventKind,
  type HrOfferList,
  type HrOfferListState,
  type HrOfferRow,
  type HrOfferStatus,
  type HrOfferView
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { latestHrApproval, type HrViewer } from "../hr-approval-requests/views.js";
import { hrJobAccessOf, loadHrApplicationFor } from "../hr-hiring/access.js";
import { HR_DAY_MS } from "../hr-hiring/job-shared.js";
import { hrApplicationSearch } from "../hr-hiring/lists.js";
import { hideHrContact } from "../hr-hiring/redact.js";
import { hrShownPeople } from "../hr-hiring/shown-person.js";
import { getHrInterviewOfferSettings } from "../hr-interviews/settings.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { getHrmsStatusCached } from "../hrms-settings.service.js";
import { hrOfferVersionOf, loadHrOfferFor, mayPrepareHrOffer, visibleHrOffers, type HrOfferContext, type HrOfferRecord, type HrOfferVersionRecord } from "./access.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { dayOfDate } from "./terms.js";

const EXPIRES_SOON_DAYS = 3;
/** SENT, with three days or fewer left, today included. */
export const hrOffersExpiringSoon = (): Prisma.HrOfferWhereInput => ({ status: "SENT", expiresOn: { gte: hrToday(), lt: new Date(hrToday().getTime() + EXPIRES_SOON_DAYS * HR_DAY_MS) } });

const isExpiringSoon = (o: HrOfferRecord) => {
  const left = (o.expiresOn.getTime() - hrToday().getTime()) / HR_DAY_MS;
  return o.status === "SENT" && left >= 0 && left < EXPIRES_SOON_DAYS;
};

/** In the order of `offers`, each of which the viewer may read. */
export async function hrOfferRows(viewer: HrViewer, offers: readonly HrOfferRecord[]): Promise<HrOfferRow[]> {
  if (offers.length === 0) return [];
  const [jobs, versions, names, people] = await Promise.all([
    prisma.hrJob.findMany({ where: { id: { in: offers.map((o) => o.jobId) } }, select: { id: true, code: true, title: true, recruiterId: true, hiringManagerId: true } }),
    prisma.hrOfferVersion.findMany({ where: { offerId: { in: offers.map((o) => o.id) } } }),
    hrShownPeople(viewer, offers.map((o) => ({ id: o.applicationId, candidateId: o.candidateId }))),
    loadHrOrgPeople(prisma, offers.map((o) => o.preparedById))
  ]);
  return offers.flatMap((o): HrOfferRow[] => {
    const job = jobs.find((j) => j.id === o.jobId);
    const version = versions.find((v) => v.offerId === o.id && v.version === o.version);
    if (!job || !version) return [];
    const name = names.get(o.applicationId)?.name ?? "";
    return [
      {
        id: o.id,
        code: o.code,
        applicationId: o.applicationId,
        candidateName: hrJobAccessOf(viewer, job).contact ? name : hideHrContact(name),
        job: { id: job.id, code: job.code, title: job.title },
        designation: version.designation,
        status: o.status as HrOfferStatus,
        version: o.version,
        joiningDate: dayOfDate(version.joiningDate),
        expiresOn: dayOfDate(o.expiresOn),
        expiresSoon: isExpiringSoon(o),
        sentAt: o.sentAt?.toISOString() ?? null,
        openedAt: o.openedAt?.toISOString() ?? null,
        answeredAt: o.answeredAt?.toISOString() ?? null,
        preparedBy: hrOrgPersonOf(people, o.preparedById)
      }
    ];
  });
}

/* ---------- Lists ---------- */

const listQuery = hrStrictObject({
  state: z.enum(hrOfferListStates, "Choose one of the listed states.").optional(),
  jobId: z.string().max(191).optional(),
  q: z.string().max(100, "Use a shorter search.").optional(),
  page: z.string().regex(/^[1-9]\d{0,4}$/, "Choose a page from 1.").optional()
});

const STATE_WHERE: Record<HrOfferListState, Prisma.HrOfferWhereInput> = {
  OPEN: { status: { in: ["DRAFT", "PENDING", "APPROVED", "SENT"] } },
  SENT: { status: "SENT" },
  ACCEPTED: { status: "ACCEPTED" },
  CLOSED: { status: { in: ["DECLINED", "EXPIRED", "WITHDRAWN"] } },
  ALL: {}
};

/** By number, designation, job, or the candidate as this caller is shown them (hr-hiring/lists.ts). */
async function searchWhere(viewer: HrViewer, q: string, visible: Prisma.HrOfferWhereInput): Promise<Prisma.HrOfferWhereInput> {
  if (q === "") return {};
  const [versions, jobs, theirs, candidates] = await Promise.all([
    prisma.hrOfferVersion.findMany({ where: { designation: { contains: q } }, select: { offerId: true } }),
    prisma.hrJob.findMany({ where: { OR: [{ title: { contains: q } }, { code: { contains: q } }] }, select: { id: true } }),
    prisma.hrOffer.findMany({ where: visible, select: { applicationId: true } }),
    hrApplicationSearch(viewer, q)
  ]);
  const applications = await prisma.hrApplication.findMany({ where: { AND: [candidates, { id: { in: theirs.map((o) => o.applicationId) }, erasedAt: null }] }, select: { id: true } });
  return { OR: [{ code: { contains: q } }, { id: { in: versions.map((v) => v.offerId) } }, { jobId: { in: jobs.map((j) => j.id) } }, { applicationId: { in: applications.map((a) => a.id) } }] };
}

export async function listHrOffers(viewer: HrViewer, query: unknown): Promise<HrOfferList> {
  const input = listQuery.parse(query);
  const page = Number(input.page ?? "1");
  const visible = await visibleHrOffers(viewer);
  const where: Prisma.HrOfferWhereInput = { AND: [visible, STATE_WHERE[input.state ?? "ALL"], input.jobId ? { jobId: input.jobId } : {}, await searchWhere(viewer, (input.q ?? "").trim(), visible)] };
  const [total, rows] = await Promise.all([
    prisma.hrOffer.count({ where }),
    prisma.hrOffer.findMany({ where, orderBy: [{ createdAt: "desc" }, { code: "desc" }], skip: (page - 1) * HR_OFFER_PAGE_SIZE, take: HR_OFFER_PAGE_SIZE })
  ]);
  return { items: await hrOfferRows(viewer, rows), total, page };
}

export async function getHrApplicationOffers(viewer: HrViewer, applicationId: string): Promise<HrApplicationOffers> {
  const { application, job } = await loadHrApplicationFor(viewer, applicationId, "read");
  const [offers, status] = await Promise.all([prisma.hrOffer.findMany({ where: { applicationId: application.id, erasedAt: null }, orderBy: [{ createdAt: "desc" }, { code: "desc" }] }), getHrmsStatusCached()]);
  const free = status.enabled.hiring && application.status === "ACTIVE" && job.status !== "CLOSED" && !offers.some((o) => o.openKey !== null);
  return { items: await hrOfferRows(viewer, offers), can: { create: free && mayPrepareHrOffer(viewer, job), advise: free && job.hiringManagerId === viewer.id } };
}

/* ---------- One offer ---------- */

const NAMED = { id: true, name: true } as const;
const named = async (id: string | null, find: (id: string) => Promise<HrNamed | null>): Promise<HrNamed | null> => (id === null ? null : ((await find(id)) ?? { id, name: "Removed" }));

function canOf({ offer, application, job, access }: HrOfferContext, on: boolean): HrOfferView["can"] {
  const is = (...statuses: HrOfferStatus[]) => access.prepare && (statuses as string[]).includes(offer.status);
  // Everything that carries the offer forward needs the module and somebody still in progress; ending it needs neither (D1).
  const goesOn = on && application.status === "ACTIVE" && job.status !== "CLOSED";
  const inTime = offer.expiresOn >= hrToday();
  return {
    edit: goesOn && is("DRAFT"),
    submit: goesOn && is("DRAFT"),
    withdrawApproval: is("PENDING"),
    send: goesOn && is("APPROVED") && inTime,
    resend: goesOn && is("SENT") && inTime,
    extend: goesOn && is("APPROVED", "SENT", "EXPIRED"),
    revise: goesOn && is("APPROVED", "SENT", "DECLINED", "EXPIRED"),
    withdraw: is("DRAFT", "PENDING", "APPROVED", "SENT"),
    recordAnswer: is("SENT") && inTime,
    seePay: access.pay
  };
}

const versionViews = (offer: HrOfferRecord, versions: readonly HrOfferVersionRecord[]): HrOfferView["versions"] =>
  versions.flatMap((v) =>
    v.submittedAt === null
      ? []
      : [
          {
            version: v.version,
            submittedAt: v.submittedAt.toISOString(),
            sentAt: v.sentAt?.toISOString() ?? null,
            designation: v.designation,
            joiningDate: dayOfDate(v.joiningDate),
            expiresOn: dayOfDate(v.version === offer.version ? offer.expiresOn : v.expiresOn),
            outcome: (v.outcome ?? offer.status) as HrOfferStatus
          }
        ]
  );

const DECLINED = "DECLINED";

export async function hrOfferView(viewer: HrViewer, context: HrOfferContext): Promise<HrOfferView> {
  const { offer, job, access } = context;
  const [[row], version, versions, events, status, settings] = await Promise.all([
    hrOfferRows(viewer, [offer]),
    hrOfferVersionOf(prisma, offer),
    prisma.hrOfferVersion.findMany({ where: { offerId: offer.id }, orderBy: { version: "desc" } }),
    prisma.hrOfferEvent.findMany({ where: { offerId: offer.id }, orderBy: [{ at: "desc" }, { id: "desc" }] }),
    getHrmsStatusCached(),
    getHrInterviewOfferSettings()
  ]);
  const [department, position, grade, site, joiner, approval, people] = await Promise.all([
    named(offer.departmentId, (id) => prisma.hrDepartment.findUnique({ where: { id }, select: NAMED })),
    offer.positionId === null ? null : prisma.hrPosition.findUnique({ where: { id: offer.positionId }, select: { id: true, code: true, title: true } }),
    named(version.gradeId, (id) => prisma.hrGrade.findUnique({ where: { id }, select: NAMED })),
    named(version.siteId, (id) => prisma.attendanceSite.findUnique({ where: { id }, select: NAMED })),
    offer.preJoinerId === null ? null : prisma.hrPreJoiner.findUnique({ where: { id: offer.preJoinerId }, select: { id: true, status: true } }),
    latestHrApproval(prisma, "OFFER", offer.id, viewer, status.enabled.hiring),
    loadHrOrgPeople(prisma, [version.managerId, offer.recordedById, ...events.map((e) => e.byId)])
  ]);
  // The request of an earlier version, or one that was withdrawn, says nothing about the draft of today.
  const ofThisVersion = approval !== null && (offer.status !== "DRAFT" || approval.status === "REJECTED") && new Date(approval.requestedAt) >= version.createdAt;
  // What people wrote may speak of the pay (D14).
  const written = (text: string) => (access.contact ? text : hideHrContact(text));
  return {
    ...row,
    companyName: await hrCompanyName(),
    seen: offer.seen,
    department: department ?? { id: offer.departmentId, name: "Removed" },
    position,
    letterName: access.contact || access.pay ? version.letterName : hideHrContact(version.letterName),
    grade,
    site,
    manager: hrOrgPersonOf(people, version.managerId),
    employmentType: version.employmentType as EmploymentTypeKey,
    contractEndsOn: version.contractEndsOn === null ? null : dayOfDate(version.contractEndsOn),
    approval: ofThisVersion ? { ...approval, can: { ...approval.can, withdraw: access.prepare && approval.status === "PENDING" } } : null,
    approvalNeeded: settings.offerApproval,
    recordedBy: hrOrgPersonOf(people, offer.recordedById),
    decline: offer.status === DECLINED ? { reason: offer.declineReason as HrOfferDeclineReason | null, note: access.pay ? written(offer.declineNote ?? "") : null } : null,
    withdrawNote: access.pay && offer.withdrawNote ? written(offer.withdrawNote) : null,
    joiner: joiner && { id: joiner.id, status: joiner.status, positionFilled: offer.positionFilled },
    onboardingOn: status.enabled.onboarding,
    versions: versionViews(offer, versions),
    history: events.map((e) => ({ kind: e.kind as HrOfferEventKind, at: e.at.toISOString(), by: hrOrgPersonOf(people, e.byId), version: e.version })),
    can: canOf({ ...context, job }, status.enabled.hiring)
  };
}

export async function getHrOffer(viewer: HrViewer, id: string): Promise<HrOfferView> {
  return hrOfferView(viewer, await loadHrOfferFor(viewer, id, "read"));
}
