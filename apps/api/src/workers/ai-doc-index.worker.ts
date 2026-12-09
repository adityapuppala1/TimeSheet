/**
 * Ask AI document index: registers the write hook and runs the catch-up sweep every 15 minutes,
 * per tenant. The sweep is also the one-shot backfill — each tick indexes up to a batch of tickets
 * that have no chunks yet, so a workspace switching document search on is fully indexed within a
 * few ticks without a separate script. See services/ai-doc-index.service.ts.
 */
import cron from "node-cron";
import { setDocSourceWriteListener } from "../config/doc-index-hook.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { scheduleTicketReindex, sweepDocIndex } from "../services/ai-doc-index.service.js";
import { runOncePerTick } from "../services/job-claim.service.js";
import { runForEveryOrg } from "./run-for-every-org.js";

let started = false;
let running = false;

export function runDocIndexSweep(): Promise<unknown> {
  if (running) return Promise.resolve();
  running = true;
  return runOncePerTick("ai-doc-index", "minute", () =>
    runForEveryOrg("ai-doc-index", async () => {
      const r = await sweepDocIndex();
      if (r.written + r.deleted + r.embedded > 0) {
        console.info(`[ai-doc-index] ${requireTenantContext().orgSlug}: ${r.tickets} ticket(s), ${r.written} written, ${r.deleted} deleted, ${r.embedded} embedded.`);
      }
    })
  )
    .catch((error) => console.error("[ai-doc-index] sweep failed:", (error as Error).message))
    .finally(() => {
      running = false;
    });
}

export function startAiDocIndexWorker(): void {
  if (started) return;
  started = true;
  setDocSourceWriteListener(scheduleTicketReindex);
  cron.schedule("*/15 * * * *", () => void runDocIndexSweep());
  console.info("[ai-doc-index] worker scheduled (every 15 minutes).");
}
