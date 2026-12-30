/** Course packages: taking one in, opening it for somebody, and what it reports. The pages themselves come from scorm-host.ts, on the separate address. */
import type { HrLearningLesson, HrTrainingRecord } from "@prisma/client";
import { hrLearningScormCommitSchema, type HrLearningFileView, type HrLearningLaunch, type HrLearningScormCommit } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requestOriginAllowed } from "../../middleware/origin-check.js";
import { AppError } from "../../middleware/error.js";
import { tenantBaseUrl } from "../workspace-directory.service.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import type { HrSupportUpload } from "../hr-support/files.js";
import { afterCourseDone, completeCourseTx } from "./completion.js";
import { isOpenRecord } from "../hr-training/core.js";
import { assertLearner, assertLearningWriter, auditLearning, learningNotFound, lockOpenLesson, publishedLesson, recordFor, type HrLearningActor } from "./core.js";
import { packageTicket } from "./learn.js";
import { storeLearningFile } from "./learning-files.js";
import { readScormManifest } from "./scorm-manifest.js";
import { scormOrigin } from "./scorm-origin.js";
import { findScormEntry, openScormEntry, readScormZip } from "./scorm-zip.js";
import type { LearningTicket } from "./tickets.js";

/** The separate address, or the refusal that says what is missing. Asked before a byte of a package is looked at, and before one is opened. */
function separateAddress(requestHost: string | undefined): URL {
  const found = scormOrigin(requestHost);
  if ("problem" in found) throw new AppError(409, found.problem, { code: "HR_LEARNING_PACKAGES_OFF" });
  return found.url;
}

export async function importScormPackage(actor: HrLearningActor, upload: HrSupportUpload, requestHost: string | undefined): Promise<HrLearningFileView> {
  assertLearningWriter(actor);
  separateAddress(requestHost);
  return storeLearningFile(actor.id, "PACKAGE", upload, async (zip) => {
    const entries = await readScormZip(zip);
    const manifest = findScormEntry(entries, "imsmanifest.xml");
    if (!manifest) throw new AppError(422, "This package can't be used: it has no imsmanifest.xml at the top. Export the course again as SCORM 1.2.", { code: "HR_LEARNING_PACKAGE_INVALID" });
    const [, , offset, packed] = manifest;
    const { title, launch } = readScormManifest(await openScormEntry(manifest, zip.subarray(offset, offset + packed)), entries);
    return async (tx, id) => {
      await tx.hrLearningPackage.create({ data: { id, title, launch, entries: entries.map((e) => [...e]) }, select: { id: true } });
      await auditLearning(tx, actor, "package_imported", "HrLearningFile", id, { files: entries.length });
    };
  });
}

/* ---------- Opening one ---------- */

/** Where the frame may be shown: the app the request came from, when it is one of ours. */
export function appOriginOf(origin: string | undefined, host: string | undefined): string {
  if (origin !== undefined && requestOriginAllowed(origin, host)) {
    const { protocol, origin: clean } = new URL(origin);
    if (/^https?:$/.test(protocol)) return clean;
  }
  return new URL(tenantBaseUrl()).origin;
}
export interface LaunchFrom {
  hostname: string | undefined;
  origin: string | undefined;
  host: string | undefined;
}
const urlOf = (address: URL, ticket: string): HrLearningLaunch => ({ url: `${address.origin}/p/${ticket}/` });

/** The lesson of a course they have finished: to look at again. Nothing is written, and what the package reports changes nothing. */
async function finishedLesson(userId: string, lessonId: string): Promise<{ lesson: HrLearningLesson; record: HrTrainingRecord } | null> {
  await assertLearner(userId);
  const { lesson, course } = await publishedLesson(prisma, lessonId);
  const record = await recordFor(prisma, userId, course.id);
  return lesson.kind === "SCORM" && record?.status === "DONE" ? { lesson, record } : null;
}
export async function launchPackage(actor: HrLearningActor, lessonId: string, from: LaunchFrom): Promise<HrLearningLaunch> {
  const address = separateAddress(from.hostname);
  const again = await finishedLesson(actor.id, lessonId);
  if (again) return urlOf(address, packageTicket(actor.id, "MINE", again.record.id, again.lesson, appOriginOf(from.origin, from.host)));
  const { lesson, record } = await hrOrgTransaction(async (tx) => {
    const open = await lockOpenLesson(tx, actor.id, lessonId);
    if (open.lesson.kind !== "SCORM") throw learningNotFound();
    await tx.hrLearningProgress.upsert({ where: { recordId_lessonId: { recordId: open.record.id, lessonId } }, create: { recordId: open.record.id, lessonId, userId: actor.id }, update: { updatedAt: new Date() }, select: { recordId: true } });
    return open;
  });
  return urlOf(address, packageTicket(actor.id, "MINE", record.id, lesson, appOriginOf(from.origin, from.host)));
}
/** For HR, to look at it. What it reports is dropped. */
export async function launchPackageForHr(actor: HrLearningActor, lessonId: string, from: LaunchFrom): Promise<HrLearningLaunch> {
  assertLearningWriter(actor);
  const address = separateAddress(from.hostname);
  const lesson: HrLearningLesson | null = await prisma.hrLearningLesson.findUnique({ where: { id: lessonId } });
  if (lesson?.kind !== "SCORM" || lesson.retiredAt !== null) throw learningNotFound();
  return urlOf(address, packageTicket(actor.id, "HR", null, lesson, appOriginOf(from.origin, from.host)));
}

/* ---------- What it reports ---------- */

/** What the package gets back when it is opened again. Nothing else is told to it: no name, no email, no id of the person. */
export async function scormState(ticket: LearningTicket): Promise<HrLearningScormCommit> {
  if (ticket.side !== "MINE" || ticket.record === null) return {};
  const row = await prisma.hrLearningProgress.findUnique({ where: { recordId_lessonId: { recordId: ticket.record, lessonId: ticket.lesson } }, select: { scorm: true } });
  return hrLearningScormCommitSchema.safeParse(row?.scorm ?? {}).data ?? {};
}
/** The course of this ticket is finished: the package is told that it is only looked at. */
export const scormReview = async (ticket: LearningTicket): Promise<boolean> =>
  ticket.side === "MINE" && (await prisma.hrTrainingRecord.count({ where: { id: ticket.record ?? "", userId: ticket.user, status: "DONE" } })) > 0;

/**
 * A report is a claim by a program we don't control, so it can do one thing: finish its own lesson, for the person who has it open. The
 * score is kept to look at and decides nothing. A lesson that is done stays done, and a report that comes when the course is finished is
 * taken without changing anything, so the package does not show an error. True: the lesson is done.
 */
export async function commitScorm(ticket: LearningTicket, body: unknown): Promise<boolean> {
  const report = hrLearningScormCommitSchema.parse(body);
  if (ticket.side !== "MINE") return false;
  const { done, courseDone } = await hrOrgTransaction(async (tx) => {
    // Under its lock: the last lesson may be finishing the course at this moment.
    await tx.$queryRaw`SELECT id FROM \`HrTrainingRecord\` WHERE id = ${ticket.record} FOR UPDATE`;
    const named = await tx.hrTrainingRecord.findFirst({ where: { id: ticket.record ?? "", userId: ticket.user } });
    if (named && !isOpenRecord(named)) {
      if (named.status !== "DONE") throw learningNotFound();
      return { done: (await tx.hrLearningProgress.count({ where: { recordId: named.id, lessonId: ticket.lesson, doneAt: { not: null } } })) > 0, courseDone: false };
    }
    const { record, lesson, course, progress } = await lockOpenLesson(tx, ticket.user, ticket.lesson);
    const own = progress.get(ticket.lesson);
    // The record of the ticket and no other: the course may have been given again since.
    if (record.id !== ticket.record || lesson.kind !== "SCORM" || lesson.fileId !== ticket.file || !own) throw learningNotFound();
    const finished = own.doneAt !== null || report.status === "passed" || report.status === "completed";
    const before = hrLearningScormCommitSchema.safeParse(own.scorm ?? {}).data ?? {};
    await tx.hrLearningProgress.update({ where: { recordId_lessonId: { recordId: record.id, lessonId: lesson.id } }, data: { scorm: { ...before, ...report }, doneAt: finished ? (own.doneAt ?? new Date()) : null }, select: { recordId: true } });
    return { done: finished, courseDone: finished && own.doneAt === null && (await completeCourseTx(tx, { id: ticket.user, permissions: [] }, record, course)) };
  });
  afterCourseDone(courseDone, ticket.user);
  return done;
}
