/**
 * What connected outside services call (hr-connectors/incoming.ts): POST /api/hr-services/webhook/:orgSlug/<postings|checks|signatures>.
 * Mounted before the JSON parser, because the signature is over the raw bytes, and before the tenant, which the path names. The answer is
 * 200 for whoever holds the key and one and the same 404 for everybody else.
 */
import express, { Router, type ErrorRequestHandler } from "express";
import { HR_SERVICE_PATHS, hrServiceKinds } from "@timesheet/shared";
import { withOrgTenant } from "../config/with-org-tenant.js";
import { AppError } from "../middleware/error.js";
import { takeHrServiceMessage } from "../services/hr-connectors/incoming.js";
import { runHrServiceTasks } from "../services/hr-connectors/outbox.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runInBackground } from "../utils/run-in-background.js";

export const HR_SERVICE_MESSAGE_LIMIT = "32kb";
export const hrServicesPublicRouter = Router();

hrServicesPublicRouter.post("/webhook/:orgSlug/:part", express.raw({ type: () => true, limit: HR_SERVICE_MESSAGE_LIMIT, inflate: false }), async (req, res) => {
  res.set("Cache-Control", "no-store");
  const kind = hrServiceKinds.find((k) => HR_SERVICE_PATHS[k] === req.params.part);
  if (!kind) throw new AppError(404, "Not found.");
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  // While a workspace waits for its payment nothing runs here, as in the worker. What it missed is asked for every hour once it is back.
  await withOrgTenant(
    String(req.params.orgSlug),
    async () => {
      const requestId = await takeHrServiceMessage(kind, { headers: req.headers, raw });
      if (requestId !== null) runInBackground(runHrServiceTasks({ requestId }), "hr-services");
    },
    undefined,
    { workingOnly: true }
  );
  res.json({ received: true });
});

/** Nothing about why: a stranger learns nothing, and our own faults say only that they are ours, so the service sends it again. */
const answer: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  const status = Number((error as { status?: unknown; statusCode?: unknown }).statusCode ?? (error as { status?: unknown }).status);
  if (status === 413) {
    res.status(413).json({ message: "This message is too large." });
    return;
  }
  if (status >= 400 && status < 500) {
    res.status(404).json({ message: "Not found." });
    return;
  }
  console.error(`[hr-services] a message could not be taken: ${errorCodeOf(error)}`);
  res.status(503).json({ message: "Send this again later." });
};
hrServicesPublicRouter.use(answer);
