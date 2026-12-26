/**
 * HR's side of the joiner portal (programme phase 5 D5, D8, D13, D20): where a joiner stands, their link, asking for something again, and
 * their questions. Read with hr:view; what the joiner filled in only with hr:manage, and even then the sealed fields masked.
 */
import type { Prisma } from "@prisma/client";
import {
  HR_JOINER_QUESTION_PAGE_SIZE,
  hrJoinerAnswerSchema,
  hrJoinerFields,
  hrJoinerLinkSchema,
  hrJoinerSendBackSchema,
  hrStrictObject,
  type HrJoinerField,
  type HrJoinerPortalView,
  type HrJoinerQuestionList,
  type HrJoinerQuestionView,
  type HrPreJoinerStatus
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { recordHrRecordView } from "../hr-access-report/record-views.js";
import { hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { lockHrPreJoiner, type HrPreJoinerRow } from "../hr-pre-joiners/pre-joiner-lock.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import { readHrJoinerData, writeHrJoinerData } from "./details.js";
import { endHrJoinerLinksTx, ensureHrJoinerPortalTx, mailHrJoinerLinkNow, queueHrJoinerMailTx, sendHrJoinerMailsSoon } from "./links.js";
import { openHrCannotJoin, openHrQuestion, sealHrQuestion } from "./secrets.js";
import { getHrJoiningSettings, type HrJoiningSettings } from "./settings.js";
import { HR_JOINER_ENTITY, assertHrManages, assertHrReads, hrJoiningNotAccepted, hrJoiningNotFound, hrManages } from "./shared.js";
import { loadHrJoinerState } from "./state.js";
import { hrDetailsViewOf, isHrFieldGiven, type HrAskedAgain } from "./steps.js";

type Tx = Prisma.TransactionClient;
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

/* ---------- Questions ---------- */

const QUESTION = { id: true, preJoinerId: true, textEnc: true, askedAt: true, answerEnc: true, answeredAt: true, answeredById: true } as const;
type QuestionRow = Prisma.HrJoinerQuestionGetPayload<{ select: typeof QUESTION }>;

async function questionViews(rows: readonly QuestionRow[]): Promise<HrJoinerQuestionView[]> {
  const [joiners, people] = await Promise.all([
    prisma.hrPreJoiner.findMany({ where: { id: { in: rows.map((r) => r.preJoinerId) } }, select: { id: true, name: true } }),
    loadHrOrgPeople(prisma, rows.map((r) => r.answeredById))
  ]);
  return rows.map((q) => ({
    id: q.id,
    joiner: joiners.find((j) => j.id === q.preJoinerId) ?? { id: q.preJoinerId, name: "" },
    text: openHrQuestion(q.id, "text", q.textEnc),
    askedAt: q.askedAt.toISOString(),
    answer: q.answerEnc === null ? null : openHrQuestion(q.id, "answer", q.answerEnc),
    answeredAt: iso(q.answeredAt),
    answeredBy: hrOrgPersonOf(people, q.answeredById)
  }));
}

const listQuery = hrStrictObject({ state: z.enum(["waiting", "all"]).default("waiting"), page: z.string().regex(/^\d{1,4}$/, "Choose a page.").default("1") });
/** Waiting: the oldest first, so nobody waits longest unseen. */
export async function listHrJoinerQuestions(viewer: HrHiringActor, query: unknown): Promise<HrJoinerQuestionList> {
  assertHrReads(viewer);
  const { state, page: text } = listQuery.parse(query);
  const page = Math.max(1, Number(text));
  const where: Prisma.HrJoinerQuestionWhereInput = state === "waiting" ? { answeredAt: null } : {};
  const askedAt = state === "waiting" ? "asc" : "desc";
  const [total, rows] = await Promise.all([
    prisma.hrJoinerQuestion.count({ where }),
    prisma.hrJoinerQuestion.findMany({ where, orderBy: [{ askedAt }, { id: "asc" }], skip: (page - 1) * HR_JOINER_QUESTION_PAGE_SIZE, take: HR_JOINER_QUESTION_PAGE_SIZE, select: QUESTION })
  ]);
  return { items: await questionViews(rows), total, page };
}

/* ---------- The view ---------- */

const JOINER = {
  id: true, name: true, userId: true, status: true, erasedAt: true, personalEmail: true, employmentType: true, siteId: true, managerId: true, designation: true, plannedJoinDate: true, acceptedAt: true
} as const;
type Joiner = Prisma.HrPreJoinerGetPayload<{ select: typeof JOINER }>;

async function joinerOf(id: string): Promise<Joiner> {
  const joiner = await prisma.hrPreJoiner.findUnique({ where: { id }, select: JOINER });
  if (!joiner || joiner.erasedAt !== null) throw hrJoiningNotFound();
  return joiner;
}

type SendRefusal = { code: string; message: string };
/** Why no link can go out. The first that holds. */
function sendRefusal(joiner: Pick<Joiner, "status" | "personalEmail">, moduleOn: boolean, settings: HrJoiningSettings): SendRefusal | null {
  if (!moduleOn) return { code: "HRMS_MODULE_OFF", message: "The onboarding module is switched off." };
  if (!settings.portalEnabled) return { code: "HR_JOINING_PORTAL_OFF", message: "The joining page is switched off in the joining settings." };
  if (!hrKeyRingConfigured()) return { code: "HR_KEYS_MISSING", message: "The server has no encryption keys, so the page could save nothing." };
  if (joiner.status !== "ACCEPTED") return { code: "HR_JOINING_NOT_ACCEPTED", message: "A link is for a joiner who has accepted and has not joined yet." };
  if (joiner.personalEmail === null) return { code: "HR_JOINING_NO_EMAIL", message: "Add the joiner's personal email first." };
  return null;
}

type Approval = HrJoinerPortalView["detailsApproval"];
async function approvalOf(joiner: Joiner, state: string | null): Promise<Approval> {
  if (joiner.userId === null) return state === null ? "NONE" : "NOT_YET";
  // Given up: as after a refusal, they enter them themselves.
  if (state === "FAILED") return "REJECTED";
  const last = await prisma.hrChangeRequest.findFirst({ where: { kind: "JOINING_DETAILS", subjectUserId: joiner.userId }, orderBy: { createdAt: "desc" }, select: { status: true } });
  if (last?.status === "APPROVED") return "APPROVED";
  if (last?.status === "REJECTED" || last?.status === "CANCELLED") return "REJECTED";
  return state === null ? "NONE" : "WAITING";
}

async function linkOf(id: string): Promise<HrJoinerPortalView["link"]> {
  const [links, portal] = await Promise.all([
    prisma.hrJoinerLink.findMany({ where: { preJoinerId: id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { expiresOn: true, endedAt: true, mailedAt: true } }),
    prisma.hrJoinerPortal.findUnique({ where: { preJoinerId: id }, select: { openedAt: true, mailsDue: true, accessEndedAt: true } })
  ]);
  const running = links.filter((l) => l.endedAt === null);
  const last = running.length > 0 ? new Date(Math.max(...running.map((l) => l.expiresOn.getTime()))) : null;
  const due = (portal?.mailsDue as string[] | null) ?? [];
  const live = last !== null && last >= hrToday();
  const over = running.length > 0 ? "EXPIRED" : "ENDED";
  const used = live ? "OPEN" : over;
  return {
    state: links.length === 0 ? "NONE" : used,
    sentAt: iso(links.find((l) => l.mailedAt !== null)?.mailedAt),
    expiresOn: last?.toISOString().slice(0, 10) ?? null,
    openedAt: iso(portal?.openedAt),
    accessEndedAt: iso(portal?.accessEndedAt),
    mailed: links.length === 0 && due.length === 0 ? null : due.length === 0
  };
}

export async function getHrJoinerPortal(viewer: HrHiringActor, id: string): Promise<HrJoinerPortalView> {
  assertHrReads(viewer);
  const joiner = await joinerOf(id);
  const manage = hrManages(viewer);
  const open = joiner.status === "ACCEPTED";
  const [settings, moduleOn, link, details, portal, questionRows] = await Promise.all([
    getHrJoiningSettings(),
    isHrmsModuleOn("onboarding"),
    linkOf(id),
    prisma.hrJoinerDetails.findUnique({ where: { preJoinerId: id }, select: { given: true, state: true } }),
    prisma.hrJoinerPortal.findUnique({ where: { preJoinerId: id }, select: { cannotJoinAt: true, cannotJoinEnc: true } }),
    prisma.hrJoinerQuestion.findMany({ where: { preJoinerId: id }, orderBy: [{ askedAt: "asc" }, { id: "asc" }], select: QUESTION })
  ]);
  const state = open ? await loadHrJoinerState(prisma, joiner as unknown as HrPreJoinerRow, settings) : null;
  // What they typed is shown: that is written down, once an hour for each reader (hr-access-report/record-views.ts).
  if (state && manage && details) await recordHrRecordView(viewer, { area: "joining", preJoinerId: joiner.id });
  const refusal = sendRefusal(joiner, moduleOn, settings);
  const given = (details?.given as HrJoinerField[] | undefined) ?? [];
  const cannotAt = portal?.cannotJoinAt ?? null;
  return {
    joiner: { id: joiner.id, name: joiner.name, status: joiner.status as HrPreJoinerStatus, userId: joiner.userId },
    link,
    steps: state?.steps ?? [],
    details: state && manage ? hrDetailsViewOf(state.data) : null,
    given,
    detailsApproval: await approvalOf(joiner, details?.state ?? null),
    documents: (state?.documents ?? []).flatMap((d) => (d.file ? [{ id: d.file.id, typeName: d.title, status: d.file.status, hints: d.file.hints }] : [])),
    questions: await questionViews(questionRows),
    cannotJoin: cannotAt && { at: cannotAt.toISOString(), note: portal?.cannotJoinEnc ? openHrCannotJoin(id, portal.cannotJoinEnc) : "" },
    sendProblem: refusal?.message ?? null,
    can: { send: manage && refusal === null, end: manage && link.state === "OPEN", sendBack: manage && open && given.length > 0, answer: manage }
  };
}

/* ---------- The link ---------- */

export async function sendHrJoinerLink(actor: HrHiringActor, id: string, body: unknown): Promise<HrJoinerPortalView> {
  assertHrManages(actor);
  const { endOthers } = hrJoinerLinkSchema.parse(body);
  await joinerOf(id);
  await assertHrmsModuleEnabled("onboarding");
  const sent = await mailHrJoinerLinkNow(id, endOthers, actor.id, async (tx, held) => {
    if (held.erasedAt !== null) throw hrJoiningNotFound();
    const settings = await getHrJoiningSettings(tx);
    const { personalEmail } = await tx.hrPreJoiner.findUniqueOrThrow({ where: { id }, select: { personalEmail: true } });
    const refusal = sendRefusal({ status: held.status, personalEmail }, true, settings);
    if (refusal) throw new AppError(refusal.code === "HR_KEYS_MISSING" ? 503 : 409, refusal.message, { code: refusal.code });
    await auditTx(tx, actor.id, "hr.joining_link_sent", HR_JOINER_ENTITY, id, { preJoinerId: id, kind: endOthers ? "ONLY_LINK" : "EXTRA_LINK" }, ipOf(actor));
    return { email: personalEmail!, settings };
  });
  if (!sent) throw new AppError(502, "The email could not be sent, so no link was made. Check the address, then try again.", { code: "HR_JOINING_MAIL_FAILED" });
  return getHrJoinerPortal(actor, id);
}

const nothing = hrStrictObject({});
/** Possible while the module is off, and for a joiner who withdrew. It holds until HR sends a new link: no mail makes one before that. */
export async function endHrJoinerAccess(actor: HrHiringActor, id: string, body: unknown): Promise<HrJoinerPortalView> {
  assertHrManages(actor);
  nothing.parse(body);
  await joinerOf(id);
  await hrOrgTransaction(async (tx) => {
    await lockHrPreJoiner(tx, id, "update");
    const { count } = await endHrJoinerLinksTx(tx, id);
    const { count: ended } = await tx.hrJoinerPortal.updateMany({ where: { preJoinerId: id, accessEndedAt: null }, data: { accessEndedAt: new Date() } });
    // A mail that is still waiting would carry a new link.
    await tx.hrJoinerPortal.updateMany({ where: { preJoinerId: id }, data: { mailsDue: [], mailDueAt: null } });
    if (count + ended > 0) await auditTx(tx, actor.id, "hr.joining_access_ended", HR_JOINER_ENTITY, id, { preJoinerId: id, counts: { links: count } }, ipOf(actor));
  });
  return getHrJoinerPortal(actor, id);
}

/* ---------- Asking again, answering ---------- */

async function emptyFieldsTx(tx: Tx, id: string, fields: readonly HrJoinerField[], reason: string): Promise<HrJoinerField[]> {
  const data = await readHrJoinerData(tx, id);
  const given = hrJoinerFields.filter((f) => fields.includes(f) && isHrFieldGiven(data, f));
  if (given.length === 0) return [];
  await writeHrJoinerData(tx, id, Object.fromEntries(Object.entries(data).filter(([f]) => !given.includes(f as HrJoinerField))));
  const portal = await tx.hrJoinerPortal.findUniqueOrThrow({ where: { preJoinerId: id }, select: { again: true } });
  const at = new Date().toISOString();
  const again: HrAskedAgain = { ...(portal.again as HrAskedAgain | null), ...Object.fromEntries(given.map((f) => [f, { reason, at }])) };
  await tx.hrJoinerPortal.update({ where: { preJoinerId: id }, data: { again: again as unknown as Prisma.InputJsonValue }, select: { preJoinerId: true } });
  return given;
}

export async function sendBackHrJoinerDetails(actor: HrHiringActor, id: string, body: unknown): Promise<HrJoinerPortalView> {
  assertHrManages(actor);
  const { fields, reason } = hrJoinerSendBackSchema.parse(body);
  await joinerOf(id);
  await hrOrgTransaction(async (tx) => {
    const held = await lockHrPreJoiner(tx, id, "update");
    if (held.status !== "ACCEPTED" || held.erasedAt !== null) throw hrJoiningNotAccepted();
    await ensureHrJoinerPortalTx(tx, held, await getHrJoiningSettings(tx));
    const emptied = await emptyFieldsTx(tx, id, fields, reason);
    if (emptied.length === 0) throw new AppError(409, "These details are not filled in, so there is nothing to send back. Load the latest.", { code: "HR_JOINING_CHANGED" });
    await queueHrJoinerMailTx(tx, id, "AGAIN");
    await auditTx(tx, actor.id, "hr.joining_details_sent_back", HR_JOINER_ENTITY, id, { preJoinerId: id, fields: emptied }, ipOf(actor));
  });
  sendHrJoinerMailsSoon(id);
  return getHrJoinerPortal(actor, id);
}

/** One answer each. After they joined it stays with the joiner's record, and no mail goes out. */
export async function answerHrJoinerQuestion(actor: HrHiringActor, questionId: string, body: unknown): Promise<HrJoinerPortalView> {
  assertHrManages(actor);
  const { answer } = hrJoinerAnswerSchema.parse(body);
  const found = await prisma.hrJoinerQuestion.findUnique({ where: { id: questionId }, select: { preJoinerId: true } });
  if (!found) throw hrJoiningNotFound();
  const { preJoinerId } = found;
  await joinerOf(preJoinerId);
  await hrOrgTransaction(async (tx) => {
    const held = await lockHrPreJoiner(tx, preJoinerId, "update");
    const { count } = await tx.hrJoinerQuestion.updateMany({ where: { id: questionId, answeredAt: null }, data: { answerEnc: sealHrQuestion(questionId, "answer", answer), answeredAt: new Date(), answeredById: actor.id } });
    if (count === 0) throw new AppError(409, "This question was answered already. Load the latest.", { code: "HR_JOINING_ANSWERED" });
    if (held.status === "ACCEPTED") await queueHrJoinerMailTx(tx, preJoinerId, "ANSWER");
    await auditTx(tx, actor.id, "hr.joining_question_answered", HR_JOINER_ENTITY, preJoinerId, { preJoinerId, questionId }, ipOf(actor));
  });
  sendHrJoinerMailsSoon(preJoinerId);
  return getHrJoinerPortal(actor, preJoinerId);
}

