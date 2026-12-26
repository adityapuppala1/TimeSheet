/**
 * HRMS 1b (Task 6): the daily sweep that expires HR change requests nobody decided within their 14
 * days (spec 3.2). 02:40 server time, for every org, once across replicas (`runOncePerTick`, one
 * claim per day), and one org's failure never stops another (`runForEveryOrg` logs and goes on).
 *
 * Expiry is a status flip, not an apply, so it needs no module gate (D9: requests stay closable).
 * Idempotent by construction: the flip is conditional on PENDING, so a re-run or a racing replica
 * expires nothing twice. Each expired row's maker is told AFTER its transaction committed, batch by
 * batch as the sweep goes (notifyExpiredHrChanges never throws), so a failure later in the sweep
 * never loses a notice for a row already flipped; the notice names the field and the person, never
 * a value. One row that cannot be flipped is logged and skipped by the sweep itself.
 *
 * The same daily tick, per org, also forgets work-email swaps past both of their windows
 * (forgetWorkEmailSwaps: email-swap.ts#forgetExpiredWorkEmailSwaps, spec 7 retention). It runs first
 * and never throws, so it can neither stop nor be stopped by the expiry; it logs a count, never an
 * address.
 *
 * Then, per org, the purged-file sweep (HRMS plan 3a D10, Task 7: sweepPurgedHrDocumentFiles in
 * services/hr-documents/document-purge.handler.ts). A purge's approval shreds the document's wrapped data
 * key in its own transaction, so the bytes are unreadable from that commit on; this unlinks the file
 * afterwards and clears the row's storageKey (an unlink inside the transaction would lose the bytes of an
 * approval that rolled back). Row-driven and idempotent; it never throws, and logs a count only (a
 * failing row is logged by document id and error code by the sweep itself). It needs no module gate: the
 * purge was already approved.
 *
 * Then the dead storage reservations (gap fix D1: sweepDeadHrStorageReservations in document-quota.ts): an
 * upload that crashed between reserving its bytes and storing its row leaves a reservation (dead after an
 * hour, so it already stopped counting) and maybe an orphan file. This deletes the reservation and, when no
 * document has its id, the file. Never throws; logs a count only.
 *
 * Then the proposed documents nobody asked about (HR document changes R8: sweepUnrequestedHrDocumentProposals): a crash between storing a
 * person's new copy and making its request leaves one behind. It runs before the purged-file sweep, so the bytes go in the same tick.
 * Never throws; logs a count only.
 *
 * Then the shredded resumes (programme phase 3 D9: sweepShreddedHrCandidateFiles): the bytes of replaced and erased ones that could
 * not be removed at once. Never throws; logs a count only.
 *
 * Then the support modules (programme phase 7: services/hr-support/ticks.ts): private reports past their keeping time, and shredded
 * files of HR cases and expenses. Never throws.
 *
 * Outside any SLA_ENABLED gate on purpose: this is not an SLA feature. Mail goes through the normal
 * mail service, so a dev box sends real mail only when a request actually expired.
 */
import cron from "node-cron";
import { requireTenantContext } from "../config/tenant-context.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { expireDueHrChangeRequests, notifyExpiredHrChanges } from "../services/hr-change/hr-change.service.js";
import { forgetExpiredWorkEmailSwaps } from "../services/hr-profile/email-swap.js";
import { sweepUnrequestedHrDocumentProposals } from "../services/hr-documents/document-change.handler.js";
import { sweepPurgedHrDocumentFiles } from "../services/hr-documents/document-purge.handler.js";
import { sweepDeadHrStorageReservations } from "../services/hr-documents/document-quota.js";
import { sweepShreddedHrCandidateFiles } from "../services/hr-hiring/files.js";
import { runHrSupportDaily } from "../services/hr-support/ticks.js";
import { runForEveryOrg } from "./run-for-every-org.js";
import { errorCodeOf } from "../utils/error-code.js";

let started = false;
let running = false;

/** One org's sweep. Exported for tests and a manual run. */
export async function runHrChangeExpiry(now: Date = new Date()): Promise<number> {
  let count = 0;
  await expireDueHrChangeRequests(now, async (batch) => {
    count += batch.length;
    await notifyExpiredHrChanges(batch);
  });
  if (count > 0) console.info(`[hr-change-expiry] ${requireTenantContext().orgSlug}: expired ${count} request(s).`);
  return count;
}

/** One org's work-email swap tidy. Never throws (a failure is logged by code only). Exported for tests and a manual run. */
export async function forgetWorkEmailSwaps(now: Date = new Date()): Promise<number> {
  try {
    const cleared = await forgetExpiredWorkEmailSwaps(now);
    if (cleared > 0) console.info(`[hr-change-expiry] ${requireTenantContext().orgSlug}: forgot ${cleared} past work-email change(s).`);
    return cleared;
  } catch (error) {
    console.error(`[hr-change-expiry] forgetting past work-email changes failed: ${errorCodeOf(error)}`);
    return 0;
  }
}

/** One org's proposed documents no request is about (a crash's leftovers). Never throws (a failure is logged by code only). Exported for
 *  tests and a manual run. */
export async function sweepUnrequestedProposals(now: Date = new Date()): Promise<number> {
  try {
    const shredded = await sweepUnrequestedHrDocumentProposals(now);
    if (shredded > 0) console.info(`[hr-change-expiry] ${requireTenantContext().orgSlug}: discarded ${shredded} proposed HR document(s) nobody asked about.`);
    return shredded;
  } catch (error) {
    console.error(`[hr-change-expiry] the proposed HR document sweep failed: ${errorCodeOf(error)}`);
    return 0;
  }
}

/** One org's purged-file sweep. Never throws (a failure is logged by code only). Exported for tests and a manual run. */
export async function sweepPurgedDocumentFiles(): Promise<number> {
  try {
    const removed = await sweepPurgedHrDocumentFiles();
    if (removed > 0) console.info(`[hr-change-expiry] ${requireTenantContext().orgSlug}: removed ${removed} purged HR document file(s).`);
    return removed;
  } catch (error) {
    console.error(`[hr-change-expiry] the purged HR document file sweep failed: ${errorCodeOf(error)}`);
    return 0;
  }
}

/** One org's dead storage reservations (gap fix D1: a crash between an upload's reservation and its commit). Never throws (a failure
 *  is logged by code only). Exported for tests and a manual run. */
export async function sweepDeadStorageReservations(now: Date = new Date()): Promise<number> {
  try {
    const released = await sweepDeadHrStorageReservations(now);
    if (released > 0) console.info(`[hr-change-expiry] ${requireTenantContext().orgSlug}: released ${released} dead HR storage reservation(s).`);
    return released;
  } catch (error) {
    console.error(`[hr-change-expiry] the HR storage reservation sweep failed: ${errorCodeOf(error)}`);
    return 0;
  }
}

/** One org's shredded resumes whose bytes are still on disk. Never throws. Exported for tests and a manual run. */
export async function sweepShreddedCandidateFiles(): Promise<number> {
  try {
    const removed = await sweepShreddedHrCandidateFiles();
    if (removed > 0) console.info(`[hr-change-expiry] ${requireTenantContext().orgSlug}: removed ${removed} shredded candidate file(s).`);
    return removed;
  } catch (error) {
    console.error(`[hr-change-expiry] the shredded candidate file sweep failed: ${errorCodeOf(error)}`);
    return 0;
  }
}

export function startHrChangeExpiryWorker(): void {
  if (started) return;
  started = true;
  cron.schedule("40 2 * * *", () => {
    if (running) return;
    running = true;
    runOncePerTick("hr-change-expiry", "day", () => runForEveryOrg("hr-change-expiry", async () => {
        await forgetWorkEmailSwaps();
        await sweepUnrequestedProposals();
        await sweepPurgedDocumentFiles();
        await sweepDeadStorageReservations();
        await sweepShreddedCandidateFiles();
        await runHrSupportDaily();
        await runHrChangeExpiry();
      }))
      .catch((error) => console.error(`[hr-change-expiry] run failed: ${errorCodeOf(error)}`))
      .finally(() => {
        running = false;
      });
  });
  console.info("[hr-change-expiry] worker scheduled (02:40 daily).");
}
