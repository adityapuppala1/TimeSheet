/** What a service says about something it has: a result, a signed file, people who applied. An item that is over changes no more. */
import { z } from "zod";
import { hrCheckResults } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { holdHrResume, HrResumeRefusal, type HeldHrResume } from "../hr-hiring/files.js";
import { isPlainHrName } from "../hr-hiring/careers-application.js";
import { placeHrApplication } from "../hr-hiring/intake.js";
import { noticeNewHrApplication } from "../hr-hiring/notices.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { sendHrFirstContacts, hrCandidateNotice } from "./first-contact.js";
import { addHrServiceEvent, endHrServiceTx, isOver, lockHrService, type HrServiceRow, type Tx } from "./core.js";
import { storeHrServiceFile } from "./files.js";
import { tellHrService } from "./notices.js";
import { hrServiceLink, HrServiceFailure, sha256, type HrIncomingApplication, type HrServiceProvider, type HrServiceState } from "./provider.js";

const LOG = "[hr-services]";

/** Finished, cancelled or erased while the service was asked: what it said is not kept. */
class NotWanted extends Error {}

async function finishTx(tx: Tx, row: HrServiceRow, state: HrServiceState, errorCode: string | null, now: Date): Promise<void> {
  if (isOver(row)) throw new NotWanted();
  const done = state.status === "DONE";
  const result = row.kind === "BACKGROUND_CHECK" && done ? (hrCheckResults.find((r) => r === state.result) ?? "INCOMPLETE") : null;
  await endHrServiceTx(tx, row, done ? "DONE" : "DECLINED", { result, errorCode }, now);
  await addHrServiceEvent(tx, { kind: row.kind, requestId: row.id, direction: "IN", action: done ? "FINISHED" : "DECLINED" });
}

/** A no to this very file: its type, its size, what is in it. Everything else (a scanner that is down, no room, a store that fails) may pass. */
const isRefusedFile = (error: unknown): boolean => error instanceof AppError && (error.statusCode === 413 || error.statusCode === 422);

function missingFileCode(row: HrServiceRow, state: HrServiceState): "FILE_REFUSED" | "FILE_MISSING" | null {
  if (state.file) return "FILE_REFUSED";
  return row.kind === "E_SIGNATURE" && state.status === "DONE" ? "FILE_MISSING" : null;
}

async function finish(row: HrServiceRow, state: HrServiceState): Promise<boolean> {
  const { file } = state;
  try {
    if (file) {
      try {
        await storeHrServiceFile(row.id, { buffer: file.bytes, originalName: file.fileName }, (tx, locked, now) => finishTx(tx, locked, state, null, now));
        return true;
      } catch (error) {
        if (error instanceof NotWanted) throw error;
        console.error(`${LOG} the file for ${row.id} was not stored: ${errorCodeOf(error)}`);
        // A refused file is no reason to lose the answer: a person asks for another one, and uploads it.
        if (!isRefusedFile(error)) throw new HrServiceFailure("FILE_LATER", "NO", true);
      }
    }
    await hrOrgTransaction(async (tx) => {
      const locked = await lockHrService(tx, row.id);
      if (!locked) throw new NotWanted();
      await finishTx(tx, locked, state, missingFileCode(row, state), new Date());
    });
    return true;
  } catch (error) {
    if (error instanceof NotWanted) return false;
    throw error;
  }
}

export async function takeHrServiceState(row: HrServiceRow, provider: Pick<HrServiceProvider, "id" | "test">, state: HrServiceState): Promise<void> {
  if (row.kind === "JOB_BOARD") {
    const code = await takeApplications(row, provider, state.applications ?? []);
    if (code !== "UNCHANGED") await sayHowApplicationsStand(row, code);
  }
  const url = hrServiceLink(state.url);
  if (url !== null && url !== row.url) await prisma.hrServiceRequest.updateMany({ where: { id: row.id, status: "OPEN" }, data: { url } });
  if (state.status === "OPEN") return;
  if (await finish(row, state)) await tellHrService(row, state.status);
}

/* ---------- Applications from a board ---------- */

const short = (max: number) => z.string().trim().max(max).catch("");
/** What a board sends is a stranger's text: the careers page's rules for names, and nothing it calls a field of ours. */
const incoming = z.object({
  id: z.string().min(1).max(500),
  name: z.string().trim().min(1).max(120).refine(isPlainHrName),
  email: z.email().max(254).transform((e) => e.toLowerCase()),
  phone: z.string().trim().regex(/^[+\d][\d\s()./-]{5,29}$/).catch(""),
  currentTitle: short(120),
  currentCompany: short(120),
  location: short(120)
});

/** So one answer, or one wild day of a board, cannot fill the workspace. What is left out is found again at the next look. */
const PER_ANSWER = 100;
const PER_DAY = 500;
const DAY_MS = 86_400_000;
const CLAIM_MS = 10 * 60_000;
type NotAllCode = "NOTICE_MISSING" | "TOO_MANY" | "RESUME_LATER";
const NOT_ALL: NotAllCode[] = ["NOTICE_MISSING", "TOO_MANY", "RESUME_LATER"];

/** Shown with the posting while somebody waits outside, and gone when nobody does. */
async function sayHowApplicationsStand(row: HrServiceRow, code: NotAllCode | null): Promise<void> {
  const seen = code === null ? { errorCode: { in: NOT_ALL } } : {};
  await prisma.hrServiceRequest.updateMany({ where: { id: row.id, status: "OPEN", ...seen }, data: { errorCode: code } });
}

/** Who applied and is not in yet, up to the limits. The answer: why somebody is still outside, or null. UNCHANGED: another runner has them. */
async function takeApplications(row: HrServiceRow, provider: Pick<HrServiceProvider, "id" | "test">, all: readonly HrIncomingApplication[]): Promise<NotAllCode | "UNCHANGED" | null> {
  const keyed = all.map((application) => ({ application, key: `application:${sha256([provider.id, row.externalId, application.id].join(":"))}` }));
  const known = await prisma.hrServiceEvent.findMany({ where: { deliveryKey: { in: keyed.map((k) => k.key) }, outcome: { not: "FAILED" } }, select: { deliveryKey: true } });
  const taken = new Set(known.map((k) => k.deliveryKey));
  const fresh = keyed.filter((k) => !taken.has(k.key));
  if (fresh.length === 0) return null;
  if ((await hrCandidateNotice()) === null) return "NOTICE_MISSING";
  const today = await prisma.hrServiceEvent.count({ where: { kind: row.kind, action: "APPLICATION", outcome: { not: "FAILED" }, at: { gt: new Date(Date.now() - DAY_MS) } } });
  const now = fresh.slice(0, Math.max(0, Math.min(PER_ANSWER, PER_DAY - today)));
  const became = new Set<Taken>();
  for (const { application, key } of now) became.add(await takeApplication(row, provider, application, key));
  if (became.has("LATER")) return "RESUME_LATER";
  if (now.length < fresh.length) return "TOO_MANY";
  return became.has("ELSEWHERE") ? "UNCHANGED" : null;
}

/** One runner takes an application, once. One that was not finished is free again after ten minutes. */
async function claimApplication(row: HrServiceRow, deliveryKey: string): Promise<boolean> {
  const at = new Date();
  const { count } = await prisma.hrServiceEvent.createMany({ data: [{ kind: row.kind, requestId: row.id, direction: "IN", action: "APPLICATION", outcome: "FAILED", code: "FAULT", deliveryKey, at }], skipDuplicates: true });
  if (count === 1) return true;
  const again = await prisma.hrServiceEvent.updateMany({ where: { deliveryKey, outcome: "FAILED", at: { lt: new Date(at.getTime() - CLAIM_MS) } }, data: { at } });
  return again.count === 1;
}

/** "REFUSED": the person applied all the same, and the recruiter asks them for another file. "LATER": the fault is ours, so they wait. */
async function resumeOf(application: HrIncomingApplication): Promise<HeldHrResume | "NONE" | "REFUSED" | "LATER"> {
  if (!application.resume) return "NONE";
  try {
    return await holdHrResume({ buffer: application.resume.bytes, originalName: application.resume.fileName });
  } catch (error) {
    console.error(`${LOG} a résumé from a board was not stored: ${errorCodeOf(error)}`);
    return error instanceof HrResumeRefusal || isRefusedFile(error) ? "REFUSED" : "LATER";
  }
}

const settleClaim = (deliveryKey: string, outcome: "OK" | "REFUSED" | "REPEAT", code: "BAD_ANSWER" | "NOT_POSSIBLE" | null) => prisma.hrServiceEvent.updateMany({ where: { deliveryKey }, data: { outcome, code } });

/** LATER: not now, because of a fault of ours; the claim is free again in ten minutes. ELSEWHERE: claimed less than ten minutes ago. */
type Taken = "SETTLED" | "LATER" | "ELSEWHERE";
async function takeApplication(row: HrServiceRow, provider: Pick<HrServiceProvider, "test">, application: HrIncomingApplication, deliveryKey: string): Promise<Taken> {
  if (!(await claimApplication(row, deliveryKey))) return "ELSEWHERE";
  const parsed = incoming.safeParse(application);
  if (!parsed.success) {
    await settleClaim(deliveryKey, "REFUSED", "BAD_ANSWER");
    return "SETTLED";
  }
  const resume = await resumeOf(application);
  if (resume === "LATER") return "LATER";
  const { name, email, phone, currentCompany, currentTitle, location } = parsed.data;
  try {
    const placed = await placeHrApplication(
      { jobId: row.jobId, origin: "JOB_BOARD", person: { name, email, phone }, details: { currentCompany, currentTitle, experienceYears: null, noticeDays: null, location }, expectedPay: "", answers: null, sourceId: null, keepForOtherJobs: null, notice: null, ipHash: null, byId: null, referral: null, noticeDue: !provider.test, resumeRefused: resume === "REFUSED" },
      typeof resume === "string" ? null : resume
    );
    await settleClaim(deliveryKey, placed.repeat ? "REPEAT" : "OK", null);
    if (placed.repeat) return "SETTLED";
    await noticeNewHrApplication(placed.job, placed.applicationId);
    // The test connection makes people up: nobody is written to.
    if (!provider.test) await sendHrFirstContacts(placed.applicationId);
  } catch (error) {
    if (!(error instanceof AppError) || error.code === "HR_REQUEST_BUSY") throw error;
    // The job closed meanwhile.
    await settleClaim(deliveryKey, "REFUSED", "NOT_POSSIBLE");
  }
  return "SETTLED";
}
