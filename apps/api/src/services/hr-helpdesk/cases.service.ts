/**
 * HR cases: raising, answering and working on them (programme phase 7 D6 to D12).
 *
 * RACES (D11): every write locks the case first and reads it again. Changes of status, assignee, category or priority send the version
 * they were looking at, 409 HR_CASE_CHANGED when it is another. A reply sends none: two people may write at once, and one that comes
 * after "resolve" opens the case again. Notices go out after the commit.
 */
import type { Prisma } from "@prisma/client";
import {
  canChangeHrSettings,
  HR_CASE_PRIORITY_LABELS,
  hrCaseCloseSchema,
  hrCaseRaiseSchema,
  hrCaseRatingSchema,
  hrCaseReopenSchema,
  hrCaseReplySchema,
  hrCaseResolveSchema,
  hrCaseTargetMinutes,
  hrCaseUpdateSchema,
  type HrCaseCategory,
  type HrCasePriority,
  type HrCaseUpdateInput,
  type HrCaseView,
  type HrHelpAccess,
  type HrHelpdeskSettingsInput,
  type HrHelpOptions
} from "@timesheet/shared";
import { randomUUID } from "node:crypto";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { HR_CASE_FILE_ENTITY } from "../hr-documents/document-store.js";
import { hrSupportAiOn } from "../hr-organisation/ai-features.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { nextHrCodes } from "../hr-positions/position-shared.js";
import { getPrivateAccess } from "../hr-private-cases/committee.js";
import { readHrSupportFile, STORED_HR_SUPPORT_FILE, withHrSupportFiles, type HrSupportUpload } from "../hr-support/files.js";
import { tellHrCaseWork, tellHrHelpUpdate } from "../hr-support/notices.js";
import { activeHrPeople } from "../hr-support/people.js";
import { assertHrKeysReady, sealHrText } from "../hr-support/seal.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import { assertModule } from "../module-access.service.js";
import { HR_CASE_MODULE, assignableTo, caseForbidden, caseNotFound, isOnDesk, loadCaseFor, lockCaseFor, ownerFor, queueAudience, worksOnCategory, type HrCaseRecord, type HrCaseSide } from "./access.js";
import { hrAddWorkingMinutes, hrMinutesLeft, loadHrCaseDays, type HrCaseDays } from "./case-clock.js";
import { addCaseEvent, attachCaseFiles } from "./case-records.js";
import { getHrCase, getHrCaseAfterChange, isLive, reopenUntilOf } from "./case-views.js";
import { getHrHelpdeskSettings, hrCaseCategoryNamed, hrCaseCategoryOf, shareHrHelpdeskSettingsTx } from "./settings.js";

type Tx = Prisma.TransactionClient;
type CaseData = Prisma.HrCaseUncheckedUpdateInput;

const caseInvalid = (message: string) => new AppError(422, message, { code: "HR_CASE_INVALID" });
const caseChanged = () => new AppError(409, "Somebody else changed this case. Load the latest, then try again.", { code: "HR_CASE_CHANGED" });
const caseState = (message: string) => new AppError(409, message, { code: "HR_CASE_STATE" });
const personInvalid = (message: string) => new AppError(422, message, { code: "HR_CASE_PERSON_INVALID" });
const closedAlready = () => caseState("This case is closed. Reopen it, or raise a new one.");

/* ---------- The page and the form ---------- */

export async function getHrHelpAccess(actor: HrHiringActor): Promise<HrHelpAccess> {
  const [helpdesk, settings, own, committee, ai] = await Promise.all([isHrmsModuleOn("helpdesk"), getHrHelpdeskSettings(), prisma.hrCase.count({ where: { personId: actor.id, erasedAt: null } }), getPrivateAccess(actor.id), hrSupportAiOn()]);
  return {
    helpdesk,
    desk: await isOnDesk(actor, settings),
    configure: canChangeHrSettings(actor),
    hasCases: own > 0,
    privateKinds: helpdesk ? committee.kinds : [],
    committee: committee.member,
    ai: { policyAnswers: helpdesk && ai.policyAnswers, category: helpdesk && ai.caseCategory }
  };
}

export async function getHrHelpOptions(actor: HrHiringActor): Promise<HrHelpOptions> {
  const { categories } = await getHrHelpdeskSettings();
  return { categories: categories.filter((c) => !c.archived).map((c) => ({ id: c.id, name: c.name, targetDays: c.targetDays, desk: worksOnCategory(actor, c), aiAllowed: c.aiAllowed })) };
}

/* ---------- Helpers ---------- */

const describe = (c: Pick<HrCaseRecord, "id" | "code" | "categoryId">, settings: HrHelpdeskSettingsInput) => ({ id: c.id, code: c.code, category: hrCaseCategoryNamed(settings, c.categoryId).name });

const nameOf = async (db: Tx, id: string | null) => (id === null ? null : ((await db.user.findUnique({ where: { id }, select: { name: true } }))?.name ?? "Former user").slice(0, 191));

/** Who works on a case now: whoever has it, else everyone who may take it. */
async function workersOf(db: Tx, c: Pick<HrCaseRecord, "assigneeId" | "personId">, category: HrCaseCategory | undefined): Promise<string[]> {
  const active = await activeHrPeople(db, [c.assigneeId]);
  return active.size > 0 ? [...active] : queueAudience(db, category, c.personId);
}

/** The clock of a case that starts anew, with nobody having answered yet. */
const freshClock = (target: number, now: Date, days: HrCaseDays) => ({ targetMinutes: target, dueAt: hrAddWorkingMinutes(now, target, days), minutesLeft: null, waitingSince: null, remindedAt: null, escalatedAt: null });
const stoppedClock = (c: HrCaseRecord, now: Date, days: HrCaseDays) => ({ dueAt: null, minutesLeft: hrMinutesLeft(c, now, days) });
const runningClock = (c: HrCaseRecord, now: Date, days: HrCaseDays) => ({ dueAt: hrAddWorkingMinutes(now, c.minutesLeft ?? 0, days), minutesLeft: null, waitingSince: null, remindedAt: null });

/** News for the side that did not act. */
const newsFor = (side: HrCaseSide, now: Date): CaseData => (side === "person" ? { deskNewsAt: now } : { personNewsAt: now });

const auditCase = (tx: Tx, actor: HrHiringActor, action: string, c: Pick<HrCaseRecord, "id" | "code" | "personId">, meta: Record<string, unknown> = {}) =>
  auditTx(tx, actor.id, `hr.case_${action}`, "HrCase", c.id, { code: c.code, subjectUserId: c.personId, ...meta }, ipOf(actor));

/* ---------- Raising ---------- */

/** The category as it is now, and whether this person may raise a case in it for that one. */
function categoryFor(actor: HrHiringActor, settings: HrHelpdeskSettingsInput, categoryId: string, personId: string): HrCaseCategory {
  assertModule(actor, HR_CASE_MODULE[personId === actor.id ? "person" : "desk"]);
  const category = hrCaseCategoryOf(settings, categoryId);
  if (!category || category.archived) throw caseInvalid("Choose a category from the list.");
  if (personId !== actor.id && !worksOnCategory(actor, category)) throw caseForbidden();
  return category;
}

export async function raiseHrCase(actor: HrHiringActor, body: unknown, uploads: readonly HrSupportUpload[]): Promise<HrCaseView> {
  const input = hrCaseRaiseSchema.parse(body);
  await assertHrmsModuleEnabled("helpdesk");
  assertHrKeysReady();
  const personId = input.forPersonId ?? actor.id;
  // Before any file is stored; asked again below, with the settings held still.
  categoryFor(actor, await getHrHelpdeskSettings(), input.categoryId, personId);
  if (!(await activeHrPeople(prisma, [personId])).has(personId)) throw personInvalid("Choose an active person.");
  const days = await loadHrCaseDays(personId, new Date());
  const { row, settings, workers } = await withHrSupportFiles(uploads, HR_CASE_FILE_ENTITY, (held) =>
    hrOrgTransaction(async (tx) => {
      const settings = await shareHrHelpdeskSettingsTx(tx);
      const category = categoryFor(actor, settings, input.categoryId, personId);
      const now = new Date();
      const assigneeId = await ownerFor(tx, category, personId);
      const id = randomUUID();
      const [code] = await nextHrCodes(tx, "CASE");
      const forOther = personId !== actor.id;
      const row = await tx.hrCase.create({
        data: {
          id,
          code,
          personId,
          raisedById: actor.id,
          categoryId: category.id,
          subject: input.subject,
          detailsEnc: sealHrText("HrCase", id, "details", input.details),
          priority: input.priority,
          status: assigneeId ? "ASSIGNED" : "NEW",
          assigneeId,
          ...freshClock(hrCaseTargetMinutes(category, input.priority), now, days),
          deskNewsAt: now,
          personNewsAt: forOther ? now : null,
          createdAt: now
        }
      });
      await addCaseEvent(tx, id, { kind: "RAISED", byId: actor.id }, now);
      if (assigneeId) await addCaseEvent(tx, id, { kind: "ASSIGNED", byId: null, to: await nameOf(tx, assigneeId) }, now);
      await attachCaseFiles(tx, id, held, null, actor.id);
      await auditCase(tx, actor, "raised", row, { categoryId: category.id, priority: input.priority, files: held.files.length });
      return { row, settings, workers: await workersOf(tx, row, category) };
    })
  );
  tellHrCaseWork(workers.filter((id) => id !== actor.id), describe(row, settings), "is new");
  if (personId !== actor.id) tellHrHelpUpdate([personId]);
  return getHrCaseAfterChange(actor, row.id);
}

/* ---------- Replies and notes ---------- */

interface ReplyMove {
  data: CaseData;
  /** Written after the message. */
  events: Array<Parameters<typeof addCaseEvent>[2]>;
}
const MOVED = { version: { increment: 1 } } as const;

function personReply(c: HrCaseRecord, target: number, now: Date, days: HrCaseDays): ReplyMove {
  const status = c.assigneeId ? "ASSIGNED" : "NEW";
  if (c.status === "WAITING") return { data: { ...MOVED, status, ...runningClock(c, now, days) }, events: [] };
  if (c.status === "RESOLVED") return { data: { ...MOVED, status, ...freshClock(target, now, days), resolvedAt: null, rating: null, ratingCommentEnc: null }, events: [{ kind: "REOPENED", byId: c.personId }] };
  return { data: {}, events: [] };
}

async function deskReply(tx: Tx, actor: HrHiringActor, c: HrCaseRecord, wait: boolean, now: Date, days: HrCaseDays): Promise<ReplyMove> {
  if (wait && !isLive(c.status)) throw caseState("This case is resolved already. Reopen it to ask the employee something.");
  // Answering a new case takes it.
  const taken = c.status === "NEW";
  const events: ReplyMove["events"] = taken ? [{ kind: "ASSIGNED", byId: actor.id, to: await nameOf(tx, actor.id) }] : [];
  const data: CaseData = taken ? { ...MOVED, status: "ASSIGNED", assigneeId: actor.id } : {};
  if (!wait) return { data, events };
  events.push({ kind: "WAITING", byId: actor.id });
  return { data: { ...data, ...MOVED, status: "WAITING", ...stoppedClock(c, now, days), waitingSince: now, remindedAt: null }, events };
}

export async function replyHrCase(actor: HrHiringActor, id: string, body: unknown, uploads: readonly HrSupportUpload[]): Promise<HrCaseView> {
  const { text, internal, waitForEmployee } = hrCaseReplySchema.parse(body);
  assertHrKeysReady();
  const assertMay = (side: HrCaseSide) => {
    if (side === "person" && (internal || waitForEmployee)) throw caseForbidden();
  };
  // Before any file is stored for somebody who may not write here.
  const before = await loadCaseFor(actor, id, "any");
  assertMay(before.side);
  const days = await loadHrCaseDays(before.row.personId, new Date());
  const { row, side, settings, workers } = await withHrSupportFiles(uploads, HR_CASE_FILE_ENTITY, (held) =>
    hrOrgTransaction(async (tx) => {
      const { row, side, settings } = await lockCaseFor(tx, actor, id, "any");
      assertMay(side);
      if (row.status === "CLOSED") throw closedAlready();
      const now = new Date();
      const eventId = await addCaseEvent(tx, id, { kind: internal ? "NOTE" : "MESSAGE", byId: actor.id, text }, now);
      await attachCaseFiles(tx, id, held, eventId, actor.id);
      const category = hrCaseCategoryOf(settings, row.categoryId);
      if (internal) {
        await tx.hrCase.update({ where: { id }, data: { deskNewsAt: now }, select: { id: true } });
      } else {
        const target = category ? hrCaseTargetMinutes(category, row.priority as HrCasePriority) : row.targetMinutes;
        const { data, events } = side === "person" ? personReply(row, target, now, days) : await deskReply(tx, actor, row, waitForEmployee, now, days);
        for (const e of events) await addCaseEvent(tx, id, e, now);
        // The other people of the desk see an answer as news too.
        await tx.hrCase.update({ where: { id }, data: { ...data, ...newsFor(side, now), deskNewsAt: now }, select: { id: true } });
      }
      await auditCase(tx, actor, internal ? "noted" : "replied", row, { files: held.files.length, waiting: waitForEmployee });
      return { row, side, settings, workers: await workersOf(tx, row, category) };
    })
  );
  const told = workers.filter((p) => p !== actor.id);
  if (side === "person") tellHrCaseWork(told, describe(row, settings), "has an answer");
  else if (!internal) tellHrHelpUpdate([row.personId]);
  return getHrCaseAfterChange(actor, id);
}

/* ---------- Assignee, category, priority ---------- */

interface Planned {
  category: HrCaseCategory | undefined;
  priority: HrCasePriority;
  assigneeId: string | null;
}

async function plan(tx: Tx, c: HrCaseRecord, input: HrCaseUpdateInput, settings: HrHelpdeskSettingsInput): Promise<Planned> {
  const moved = input.categoryId !== undefined && input.categoryId !== c.categoryId;
  const category = hrCaseCategoryOf(settings, input.categoryId ?? c.categoryId);
  if (moved && (!category || category.archived)) throw caseInvalid("Choose a category from the list.");
  const priority = input.priority ?? (c.priority as HrCasePriority);
  if (input.assigneeId === null) return { category, priority, assigneeId: null };
  if (input.assigneeId === undefined && !moved) return { category, priority, assigneeId: c.assigneeId };
  const allowed = await assignableTo(tx, category, c.personId);
  if (input.assigneeId !== undefined) {
    if (input.assigneeId !== c.assigneeId && !allowed.includes(input.assigneeId)) throw personInvalid("Choose somebody who works on this category.");
    return { category, priority, assigneeId: input.assigneeId };
  }
  // Another category: its owner, else whoever has it now if they work there too, else the queue.
  const kept = c.assigneeId !== null && allowed.includes(c.assigneeId) ? c.assigneeId : null;
  return { category, priority, assigneeId: (await ownerFor(tx, category, c.personId)) ?? kept };
}

/** A new target, less the working time used already (D9). */
function movedClock(c: HrCaseRecord, target: number, now: Date, days: HrCaseDays): CaseData {
  if (target === c.targetMinutes) return {};
  const left = hrMinutesLeft(c, now, days) + target - c.targetMinutes;
  const clock = c.dueAt === null ? { minutesLeft: left } : { dueAt: hrAddWorkingMinutes(now, left, days) };
  // Late once more counts as late once more.
  return { targetMinutes: target, ...clock, ...(left > 0 ? { escalatedAt: null } : {}) };
}

export async function updateHrCase(actor: HrHiringActor, id: string, body: unknown): Promise<HrCaseView> {
  const input = hrCaseUpdateSchema.parse(body);
  const before = await loadCaseFor(actor, id, "desk");
  await assertHrmsModuleEnabled("helpdesk");
  const days = await loadHrCaseDays(before.row.personId, new Date());
  const told = await hrOrgTransaction(async (tx) => {
    const settings = await shareHrHelpdeskSettingsTx(tx);
    const { row } = await lockCaseFor(tx, actor, id, "desk");
    if (row.version !== input.version) throw caseChanged();
    if (!isLive(row.status)) throw caseState("This case is resolved. Reopen it to change it.");
    const next = await plan(tx, row, input, settings);
    const categoryId = next.category?.id ?? row.categoryId;
    const now = new Date();
    const changed: string[] = [];
    if (categoryId !== row.categoryId) {
      changed.push("category");
      await addCaseEvent(tx, id, { kind: "CATEGORY", byId: actor.id, from: hrCaseCategoryNamed(settings, row.categoryId).name, to: hrCaseCategoryNamed(settings, categoryId).name }, now);
    }
    if (next.priority !== row.priority) {
      changed.push("priority");
      await addCaseEvent(tx, id, { kind: "PRIORITY", byId: actor.id, from: HR_CASE_PRIORITY_LABELS[row.priority as HrCasePriority], to: HR_CASE_PRIORITY_LABELS[next.priority] }, now);
    }
    if (next.assigneeId !== row.assigneeId) {
      changed.push("assignee");
      await addCaseEvent(tx, id, { kind: "ASSIGNED", byId: actor.id, from: await nameOf(tx, row.assigneeId), to: await nameOf(tx, next.assigneeId) }, now);
    }
    if (changed.length === 0) return null;
    const live = next.assigneeId ? "ASSIGNED" : "NEW";
    const target = next.category ? hrCaseTargetMinutes(next.category, next.priority) : row.targetMinutes;
    const data: CaseData = { ...MOVED, categoryId, priority: next.priority, assigneeId: next.assigneeId, status: row.status === "WAITING" ? "WAITING" : live, ...movedClock(row, target, now, days), deskNewsAt: now };
    const saved = await tx.hrCase.update({ where: { id }, data });
    await auditCase(tx, actor, "updated", row, { changed, categoryId, priority: next.priority, assigneeId: next.assigneeId, status: saved.status });
    // Whoever has it already, or left the queue as it was, hears nothing.
    const isNews = next.assigneeId !== row.assigneeId || (next.assigneeId === null && categoryId !== row.categoryId);
    return { saved, settings, assigned: next.assigneeId !== null, workers: isNews ? await workersOf(tx, saved, next.category) : [] };
  });
  if (told) tellHrCaseWork(told.workers.filter((p) => p !== actor.id), describe(told.saved, told.settings), told.assigned ? "is yours now" : "is new");
  return getHrCaseAfterChange(actor, id);
}

/* ---------- Resolve, close, reopen, rate ---------- */

export async function resolveHrCase(actor: HrHiringActor, id: string, body: unknown): Promise<HrCaseView> {
  const { version, text } = hrCaseResolveSchema.parse(body);
  assertHrKeysReady();
  const before = await loadCaseFor(actor, id, "desk");
  const days = await loadHrCaseDays(before.row.personId, new Date());
  await hrOrgTransaction(async (tx) => {
    const { row } = await lockCaseFor(tx, actor, id, "desk");
    if (row.version !== version) throw caseChanged();
    if (!isLive(row.status)) throw caseState("This case is resolved already.");
    const now = new Date();
    const assigneeId = row.assigneeId ?? actor.id;
    if (row.assigneeId === null) await addCaseEvent(tx, id, { kind: "ASSIGNED", byId: actor.id, to: await nameOf(tx, actor.id) }, now);
    await addCaseEvent(tx, id, { kind: "RESOLVED", byId: actor.id, text }, now);
    await tx.hrCase.update({ where: { id }, data: { ...MOVED, status: "RESOLVED", assigneeId, resolvedAt: now, ...stoppedClock(row, now, days), waitingSince: null, remindedAt: null, personNewsAt: now, deskNewsAt: now }, select: { id: true } });
    await auditCase(tx, actor, "resolved", row);
  });
  tellHrHelpUpdate([before.row.personId]);
  return getHrCaseAfterChange(actor, id);
}

/** The person at any time; the desk once it is resolved. */
export async function closeHrCase(actor: HrHiringActor, id: string, body: unknown): Promise<HrCaseView> {
  const { version } = hrCaseCloseSchema.parse(body);
  const before = await loadCaseFor(actor, id, "any");
  const days = await loadHrCaseDays(before.row.personId, new Date());
  await hrOrgTransaction(async (tx) => {
    const { row, side } = await lockCaseFor(tx, actor, id, "any");
    if (row.version !== version) throw caseChanged();
    if (row.status === "CLOSED") throw closedAlready();
    if (side === "desk" && row.status !== "RESOLVED") throw caseState("Resolve the case first, so the employee can check it.");
    const now = new Date();
    await addCaseEvent(tx, id, { kind: "CLOSED", byId: actor.id }, now);
    await tx.hrCase.update({ where: { id }, data: { ...MOVED, status: "CLOSED", closedAt: now, ...stoppedClock(row, now, days), waitingSince: null, remindedAt: null, ...newsFor(side, now), deskNewsAt: now }, select: { id: true } });
    await auditCase(tx, actor, "closed", row);
  });
  if (before.side === "desk") tellHrHelpUpdate([before.row.personId]);
  return getHrCaseAfterChange(actor, id);
}

export async function reopenHrCase(actor: HrHiringActor, id: string, body: unknown): Promise<HrCaseView> {
  const { version, text } = hrCaseReopenSchema.parse(body);
  assertHrKeysReady();
  const before = await loadCaseFor(actor, id, "any");
  await assertHrmsModuleEnabled("helpdesk");
  const days = await loadHrCaseDays(before.row.personId, new Date());
  const { row, side, settings, workers } = await hrOrgTransaction(async (tx) => {
    const { row, side, settings } = await lockCaseFor(tx, actor, id, "any");
    if (row.version !== version) throw caseChanged();
    if (isLive(row.status)) throw caseState("This case is open already.");
    const until = reopenUntilOf(row, settings.reopenDays);
    if (until !== null && hrChecklistToday() > until) throw caseState("This case was closed too long ago to be opened again. Raise a new one.");
    const now = new Date();
    const category = hrCaseCategoryOf(settings, row.categoryId);
    // Somebody who has left does not keep it.
    const assigneeId = (await activeHrPeople(tx, [row.assigneeId])).size > 0 ? row.assigneeId : await ownerFor(tx, category, row.personId);
    const target = category ? hrCaseTargetMinutes(category, row.priority as HrCasePriority) : row.targetMinutes;
    await addCaseEvent(tx, id, { kind: "REOPENED", byId: actor.id, text }, now);
    await tx.hrCase.update({
      where: { id },
      data: { ...MOVED, status: assigneeId ? "ASSIGNED" : "NEW", assigneeId, ...freshClock(target, now, days), resolvedAt: null, closedAt: null, rating: null, ratingCommentEnc: null, ...newsFor(side, now), deskNewsAt: now },
      select: { id: true }
    });
    await auditCase(tx, actor, "reopened", row);
    return { row, side, settings, workers: await workersOf(tx, { assigneeId, personId: row.personId }, category) };
  });
  tellHrCaseWork(workers.filter((p) => p !== actor.id), describe(row, settings), "was opened again");
  if (side === "desk") tellHrHelpUpdate([row.personId]);
  return getHrCaseAfterChange(actor, id);
}

export async function rateHrCase(actor: HrHiringActor, id: string, body: unknown): Promise<HrCaseView> {
  const { rating, comment } = hrCaseRatingSchema.parse(body);
  assertHrKeysReady();
  await hrOrgTransaction(async (tx) => {
    const { row } = await lockCaseFor(tx, actor, id, "person");
    if (isLive(row.status)) throw caseState("You can rate the answer once the case is resolved.");
    const ratingCommentEnc = comment === "" ? null : sealHrText("HrCase", id, "ratingComment", comment);
    await tx.hrCase.update({ where: { id }, data: { rating, ratingCommentEnc, deskNewsAt: new Date() }, select: { id: true } });
    await auditCase(tx, actor, "rated", row);
  });
  return getHrCase(actor, id);
}

/* ---------- Files ---------- */

/** A file of the case, for either side; one of an internal note for the desk only. The opening is on record before anything is sent. */
export async function openHrCaseFile(actor: HrHiringActor, id: string, fileId: string): Promise<{ bytes: Buffer; mime: string; name: string }> {
  const { row, side } = await loadCaseFor(actor, id, "any");
  const file = await prisma.hrCaseFile.findFirst({ where: { id: fileId, caseId: id, shreddedAt: null }, select: { ...STORED_HR_SUPPORT_FILE, eventId: true } });
  if (!file) throw caseNotFound();
  if (side === "person" && file.eventId !== null) {
    const event = await prisma.hrCaseEvent.findUnique({ where: { id: file.eventId }, select: { kind: true } });
    if (event?.kind !== "MESSAGE") throw caseNotFound();
  }
  await auditTx(prisma, actor.id, "hr.case_file_opened", "HrCase", id, { code: row.code, subjectUserId: row.personId, fileId }, ipOf(actor));
  const opened = await readHrSupportFile(file, HR_CASE_FILE_ENTITY);
  if (!opened) throw caseNotFound();
  return opened;
}

