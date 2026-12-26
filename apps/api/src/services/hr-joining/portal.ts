/**
 * The joiner's page (programme phase 5 D5 to D10, D20, D21): what the holder of a link reads and sends. Whoever holds the link may be
 * somebody else, so nothing private is ever given back: sealed fields come masked, files and letters cannot be opened, and of other
 * people only names are shown.
 *
 * Every write locks the joiner first and asks again whether the link holds: a conversion, a withdrawal or "send a new link" that came first
 * turns it into the one 404. What the joiner does is audited without an actor id.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  HR_COMPANY_POLICY_TYPE_CODE,
  HR_JOINER_FIELD_GROUP,
  HR_JOINER_QUESTIONS_MAX,
  hrDocumentMimes,
  hrJoinerDetailsSchema,
  hrPublicCannotJoinSchema,
  hrPublicJoiningAcceptSchema,
  hrPublicJoiningAskSchema,
  hrPublicJoiningQuestionSchema,
  type HrDocumentMime,
  type HrJoiningAnswer,
  type HrOfficeView,
  type HrPublicJoining,
  type HrPublicJoiningDocument,
  type HrPublicJoiningPolicy
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { spendHrJoiningAllowance } from "../../middleware/hr-joining-rate-limit.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import { tickHrChecklistActions } from "../hr-checklists/checklist-actions.js";
import { readHrDocumentFile } from "../hr-documents/document-store.js";
import type { HrDocumentDownload } from "../hr-documents/document.service.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { getHrHiringSettings } from "../hr-hiring/settings.js";
import { hrJoiningAiOn } from "../hr-organisation/ai-features.js";
import { hrOrgPersonOf, hrOrgTransaction } from "../hr-organisation/org-shared.js";
import type { HrPreJoinerRow } from "../hr-pre-joiners/pre-joiner-lock.js";
import { askHrJoiningGuides, hrPhotoCheckState } from "../hr-joining-ai/index.js";
import type { HrJoiningGuide } from "../hr-joining-prompts.js";
import { checkedHrJoinerInput, saveHrJoinerDataTx } from "./details.js";
import { ensureHrJoinerPortalTx, holdHrJoinerByToken, hrJoinerOfToken, hrJoiningLinkDead, hrJoiningTokenHash, queueHrJoinerMailTx, sendHrJoinerMailsSoon } from "./links.js";
import { tellHrCannotJoin, tellHrOfQuestion } from "./notices.js";
import { hrFirstWeekOf, hrPlanOf, hrPlanPeople } from "./plan.js";
import { openHrQuestion, sealHrCannotJoin, sealHrQuestion } from "./secrets.js";
import { getHrJoiningSettings, type HrJoiningSettings } from "./settings.js";
import { HR_JOINER_BY, HR_JOINER_ENTITY } from "./shared.js";
import { hrJoinerPolicies, loadHrJoinerState, type HrJoinerAskedDocument, type HrJoinerState } from "./state.js";
import { hrAskedFields, hrDetailsComplete, hrDetailsViewOf, hrDocumentStepState, type HrAskedAgain } from "./steps.js";

type Tx = Prisma.TransactionClient;
const OFFICE_GUIDE = "Office information";
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/* ---------- The page ---------- */

/** The words of an office, or null when nothing is known. A site without its own takes the one for everybody. */
export async function hrOfficeOf(db: Tx, settings: HrJoiningSettings, siteId: string | null): Promise<HrOfficeView | null> {
  const office = settings.offices.find((o) => o.siteId !== null && o.siteId === siteId) ?? settings.offices.find((o) => o.siteId === null);
  const site = siteId === null ? null : await db.attendanceSite.findUnique({ where: { id: siteId }, select: { name: true } });
  if (!office || ![office.address, office.hours, office.bring, office.contact].some((t) => t !== "")) return null;
  return { name: site?.name ?? null, address: office.address, hours: office.hours, bring: office.bring, contact: office.contact };
}

function officeGuide(office: HrOfficeView | null): HrJoiningGuide[] {
  if (office === null) return [];
  const lines = [["Address", office.address], ["Hours", office.hours], ["What to bring", office.bring], ["Contact", office.contact]].filter(([, text]) => text !== "").map(([label, text]) => `${label}: ${text}`);
  return [{ title: OFFICE_GUIDE, body: lines.join("\n") }];
}
/** Everything an answer may come from. Nothing about the person. */
const guidesOf = (settings: HrJoiningSettings, office: HrOfficeView | null): HrJoiningGuide[] => [...settings.guides.map(({ title, body }) => ({ title, body })), ...officeGuide(office)];

/** D21: education documents that are not sensitive, and only photos. Anything else never reaches a model. */
export const mayCheckHrPhoto = (doc: Pick<HrJoinerAskedDocument, "category" | "sensitive" | "file">): boolean =>
  doc.category === "EDUCATION" && !doc.sensitive && doc.file !== null && doc.file.mime.startsWith("image/");

const documentView = (doc: HrJoinerAskedDocument, checkOn: boolean): HrPublicJoiningDocument => {
  const { typeId, title, notice, required, needsExpiry, maskedCopyOnly, file } = doc;
  const state = hrDocumentStepState(file);
  return {
    typeId,
    title,
    notice,
    required,
    needsExpiry,
    maskedCopyOnly,
    state,
    reason: state === "AGAIN" ? (file?.rejectReason ?? null) : null,
    file: file && { id: file.id, mime: file.mime, sentAt: file.sentAt.toISOString(), hints: file.hints },
    canCheck: checkOn && mayCheckHrPhoto(doc)
  };
};

async function policyViews(state: HrJoinerState): Promise<HrPublicJoiningPolicy[]> {
  const ids = state.policies.flatMap((p) => p.documentId ?? []);
  const files = ids.length === 0 ? [] : await prisma.hrDocument.findMany({ where: { id: { in: ids }, deletedAt: null, purgedAt: null }, select: { id: true, mime: true, sizeBytes: true } });
  return state.policies.map((p) => {
    const file = files.find((f) => f.id === p.documentId);
    return { versionId: p.versionId, title: p.title, body: p.body, file: file ? { mime: file.mime as HrDocumentMime, sizeBytes: file.sizeBytes } : null, opened: p.openedAt !== null, acceptedAt: p.acceptedAt?.toISOString() ?? null };
  });
}

async function questionViews(preJoinerId: string): Promise<HrPublicJoining["questions"]> {
  const rows = await prisma.hrJoinerQuestion.findMany({
    where: { preJoinerId },
    orderBy: [{ askedAt: "asc" }, { id: "asc" }],
    select: { id: true, textEnc: true, askedAt: true, answerEnc: true, answeredAt: true }
  });
  return rows.map((q) => ({
    id: q.id,
    text: openHrQuestion(q.id, "text", q.textEnc),
    askedAt: q.askedAt.toISOString(),
    answer: q.answerEnc === null ? null : openHrQuestion(q.id, "answer", q.answerEnc),
    answeredAt: q.answeredAt?.toISOString() ?? null
  }));
}

const JOINER = { id: true, name: true, status: true, erasedAt: true, employmentType: true, siteId: true, managerId: true, designation: true, plannedJoinDate: true, acceptedAt: true } as const;

async function pageOf(preJoinerId: string, token: unknown): Promise<{ view: HrPublicJoining; state: HrJoinerState }> {
  const [joiner, link, settings] = await Promise.all([
    prisma.hrPreJoiner.findUniqueOrThrow({ where: { id: preJoinerId }, select: JOINER }),
    prisma.hrJoinerLink.findUnique({ where: { tokenHash: hrJoiningTokenHash(String(token)) }, select: { expiresOn: true } }),
    getHrJoiningSettings()
  ]);
  if (link === null) throw hrJoiningLinkDead();
  const [state, plan, { careers }, company, check, ai, office, questions, portal] = await Promise.all([
    loadHrJoinerState(prisma, joiner as HrPreJoinerRow, settings),
    hrPlanOf(prisma, { userId: null, preJoinerId, managerId: joiner.managerId }, settings),
    getHrHiringSettings(),
    hrCompanyName(),
    hrPhotoCheckState(),
    hrJoiningAiOn(),
    hrOfficeOf(prisma, settings, joiner.siteId),
    questionViews(preJoinerId),
    prisma.hrJoinerPortal.findUnique({ where: { preJoinerId }, select: { cannotJoinAt: true } })
  ]);
  const people = await hrPlanPeople(prisma, plan, joiner.managerId);
  const week = await hrFirstWeekOf(prisma, plan, joiner.plannedJoinDate, people);
  const view: HrPublicJoining = {
    company,
    accent: careers.accent || null,
    firstName: joiner.name.trim().split(/\s+/)[0],
    designation: joiner.designation,
    joiningDate: dayKey(joiner.plannedJoinDate),
    managerName: hrOrgPersonOf(people, joiner.managerId)?.name ?? null,
    buddyName: hrOrgPersonOf(people, plan.buddyId)?.name ?? null,
    linkExpiresOn: dayKey(link.expiresOn),
    steps: state.steps,
    fields: hrAskedFields(state.rules).map((key) => ({ key, group: HR_JOINER_FIELD_GROUP[key], required: state.rules.fields[key] === "REQUIRED" })),
    details: hrDetailsViewOf(state.data),
    documents: state.documents.map((d) => documentView(d, check === "ON")),
    policies: await policyViews(state),
    // Without the ids of the hosts.
    firstWeek: week.map(({ id, day, date, title, withPerson }) => ({ id, day, date, title, withPerson })),
    office,
    questions,
    askFrom: ai.answers ? guidesOf(settings, office).map((g) => g.title) : [],
    cannotJoinAt: portal?.cannotJoinAt?.toISOString() ?? null
  };
  return { view, state };
}

export async function getHrPublicJoining(token: unknown): Promise<HrPublicJoining> {
  const preJoinerId = await hrJoinerOfToken(token);
  const { count } = await prisma.hrJoinerPortal.updateMany({ where: { preJoinerId, openedAt: null }, data: { openedAt: new Date() } });
  if (count > 0) await prisma.$transaction((tx) => auditTx(tx, undefined, "hr.joining_opened", HR_JOINER_ENTITY, preJoinerId, { preJoinerId }, HR_JOINER_BY));
  return (await pageOf(preJoinerId, token)).view;
}

/** The page after a write, with the checklist's steps ticked that it finished. */
export async function hrPageAfterWrite(preJoinerId: string, token: unknown): Promise<HrPublicJoining> {
  const { view, state } = await pageOf(preJoinerId, token);
  await tickHrChecklistActions({ preJoinerId }, [
    ...(hrDetailsComplete(state.steps) ? (["DETAILS"] as const) : []),
    ...(state.steps.some((s) => s.kind === "POLICIES" && s.state === "DONE") ? (["POLICIES"] as const) : [])
  ]);
  return view;
}

/* ---------- Writing ---------- */

/** One write by the link: the joiner locked, the link asked again, the rules there. */
async function write<T>(token: unknown, preJoinerId: string, work: (tx: Tx, joiner: HrPreJoinerRow) => Promise<T>): Promise<T> {
  return hrOrgTransaction(async (tx) => work(tx, await holdHrJoinerByToken(tx, preJoinerId, token)));
}

export async function saveHrPublicDetails(token: unknown, body: unknown): Promise<HrPublicJoining> {
  const preJoinerId = await hrJoinerOfToken(token);
  await spendHrJoiningAllowance("save", preJoinerId);
  const input = hrJoinerDetailsSchema.parse(body);
  const settings = await getHrJoiningSettings();
  const { bankChanged } = await write(token, preJoinerId, async (tx, joiner) => {
    const portal = await ensureHrJoinerPortalTx(tx, joiner, settings);
    const rules = portal.rules as unknown as HrJoinerState["rules"];
    const saved = await saveHrJoinerDataTx(tx, preJoinerId, checkedHrJoinerInput(input, rules), portal.again as HrAskedAgain | null);
    if (saved.bankChanged) await queueHrJoinerMailTx(tx, preJoinerId, "BANK_CHANGED");
    await auditTx(tx, undefined, "hr.joining_details_saved", HR_JOINER_ENTITY, preJoinerId, { preJoinerId, fields: saved.fields }, HR_JOINER_BY);
    return saved;
  });
  if (bankChanged) sendHrJoinerMailsSoon(preJoinerId);
  return hrPageAfterWrite(preJoinerId, token);
}

const policyChanged = () => new AppError(409, "This policy has a newer version. Reload the page and read it.", { code: "HR_JOINING_POLICY_CHANGED" });
const notOpened = () => new AppError(409, "Open the document first, then confirm.", { code: "HR_JOINING_POLICY_NOT_OPENED" });

/** The policy as this joiner has it now: another audience, an older version and an unknown id are all the same refusal. */
async function policyOf(db: Tx, joiner: Pick<HrPreJoinerRow, "id" | "employmentType" | "siteId">, versionId: string) {
  const { askPolicies } = await getHrJoiningSettings(db);
  const found = askPolicies ? (await hrJoinerPolicies(db, joiner)).find((p) => p.versionId === versionId) : undefined;
  if (!found) throw policyChanged();
  return found;
}

/** As the policy library's own download: it fails closed, and a view that cannot be recorded does not happen. */
export async function readHrPublicPolicyFile(token: unknown, versionId: string): Promise<HrDocumentDownload> {
  const preJoinerId = await hrJoinerOfToken(token);
  await spendHrJoiningAllowance("policy", preJoinerId);
  const joiner = await prisma.hrPreJoiner.findUniqueOrThrow({ where: { id: preJoinerId }, select: { id: true, employmentType: true, siteId: true } });
  const policy = await policyOf(prisma, joiner, versionId);
  const [row, type] = await Promise.all([
    policy.documentId === null
      ? null
      : prisma.hrDocument.findUnique({
          where: { id: policy.documentId },
          select: { id: true, userId: true, preJoinerId: true, typeId: true, fileName: true, mime: true, deletedAt: true, purgedAt: true, storageKey: true, dataKeyEnc: true, sha256: true }
        }),
    prisma.hrDocumentType.findFirst({ where: { code: HR_COMPANY_POLICY_TYPE_CODE, category: "POLICY_ACK" }, select: { id: true } })
  ]);
  // Only a file that belongs to nobody, of the company policy type. A person's document is never served here.
  if (!row || !type || row.userId !== null || row.preJoinerId !== null || row.typeId !== type.id || row.deletedAt !== null || row.purgedAt !== null) throw policyChanged();
  const mime = hrDocumentMimes.find((m) => m === row.mime);
  if (!row.storageKey || !row.dataKeyEnc || !row.sha256 || mime === undefined) throw policyChanged();
  const bytes = await readHrDocumentFile({ id: row.id, storageKey: row.storageKey, dataKeyEnc: row.dataKeyEnc, sha256: row.sha256 });
  try {
    await write(token, preJoinerId, async (tx) => {
      const key = { preJoinerId, versionId };
      await tx.hrJoinerPolicyRead.upsert({ where: { preJoinerId_versionId: key }, create: { ...key, policyId: policy.policyId, openedAt: new Date() }, update: policy.openedAt === null ? { openedAt: new Date() } : {}, select: { id: true } });
      await auditTx(tx, undefined, "hr.policy_viewed", HR_JOINER_ENTITY, preJoinerId, { preJoinerId, policyId: policy.policyId, versionId }, HR_JOINER_BY);
    });
  } catch (error) {
    bytes.fill(0);
    throw error;
  }
  return { bytes, mime, fileName: row.fileName };
}

export async function acceptHrPublicPolicy(token: unknown, versionId: string, body: unknown): Promise<HrPublicJoining> {
  const preJoinerId = await hrJoinerOfToken(token);
  await spendHrJoiningAllowance("save", preJoinerId);
  hrPublicJoiningAcceptSchema.parse(body);
  await write(token, preJoinerId, async (tx, joiner) => {
    const policy = await policyOf(tx, joiner, versionId);
    if (policy.acceptedAt !== null) return;
    if (policy.documentId !== null && policy.openedAt === null) throw notOpened();
    const key = { preJoinerId, versionId };
    const now = new Date();
    // A notice in words was read on the page itself.
    await tx.hrJoinerPolicyRead.upsert({ where: { preJoinerId_versionId: key }, create: { ...key, policyId: policy.policyId, openedAt: now, acceptedAt: now }, update: { acceptedAt: now }, select: { id: true } });
    await auditTx(tx, undefined, "hr.joining_policy_accepted", HR_JOINER_ENTITY, preJoinerId, { preJoinerId, policyId: policy.policyId, versionId }, HR_JOINER_BY);
  });
  return hrPageAfterWrite(preJoinerId, token);
}

const enoughQuestions = () => new AppError(409, "You have asked as many questions as this page takes. Reply to the email we sent you.", { code: "HR_JOINING_QUESTIONS_FULL" });

export async function askHrPublicQuestion(token: unknown, body: unknown): Promise<HrPublicJoining> {
  const preJoinerId = await hrJoinerOfToken(token);
  const { text } = hrPublicJoiningQuestionSchema.parse(body);
  await spendHrJoiningAllowance("question", preJoinerId);
  const joiner = await write(token, preJoinerId, async (tx, held) => {
    if ((await tx.hrJoinerQuestion.count({ where: { preJoinerId } })) >= HR_JOINER_QUESTIONS_MAX) throw enoughQuestions();
    const id = randomUUID();
    await tx.hrJoinerQuestion.create({ data: { id, preJoinerId, textEnc: sealHrQuestion(id, "text", text) }, select: { id: true } });
    await auditTx(tx, undefined, "hr.joining_question_asked", HR_JOINER_ENTITY, preJoinerId, { preJoinerId, questionId: id }, HR_JOINER_BY);
    return held;
  });
  runInBackground(tellHrOfQuestion(joiner), "hr-joining");
  return (await pageOf(preJoinerId, token)).view;
}

/** It only tells HR (D13): a click on a link must not end a job. The first one is kept; a repeat changes nothing. */
export async function sayHrCannotJoin(token: unknown, body: unknown): Promise<HrPublicJoining> {
  const preJoinerId = await hrJoinerOfToken(token);
  await spendHrJoiningAllowance("save", preJoinerId);
  const { note } = hrPublicCannotJoinSchema.parse(body);
  const settings = await getHrJoiningSettings();
  const first = await write(token, preJoinerId, async (tx, joiner) => {
    const portal = await ensureHrJoinerPortalTx(tx, joiner, settings);
    if (portal.cannotJoinAt !== null) return null;
    await tx.hrJoinerPortal.update({ where: { preJoinerId }, data: { cannotJoinAt: new Date(), cannotJoinEnc: sealHrCannotJoin(preJoinerId, note) }, select: { preJoinerId: true } });
    await auditTx(tx, undefined, "hr.joining_cannot_join", HR_JOINER_ENTITY, preJoinerId, { preJoinerId }, HR_JOINER_BY);
    return joiner;
  });
  if (first) runInBackground(tellHrCannotJoin(first), "hr-joining");
  return (await pageOf(preJoinerId, token)).view;
}

/** Nothing about the person goes along, and nothing is stored. */
export async function askHrPublicGuides(token: unknown, body: unknown): Promise<HrJoiningAnswer> {
  const preJoinerId = await hrJoinerOfToken(token);
  const { text } = hrPublicJoiningAskSchema.parse(body);
  await spendHrJoiningAllowance("ask", preJoinerId);
  const [settings, joiner] = await Promise.all([getHrJoiningSettings(), prisma.hrPreJoiner.findUniqueOrThrow({ where: { id: preJoinerId }, select: { siteId: true } })]);
  return askHrJoiningGuides(text, guidesOf(settings, await hrOfficeOf(prisma, settings, joiner.siteId)));
}
