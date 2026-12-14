/**
 * HRMS (People (HR)) routes, mounted at /api/hr. Phase 1a: the workspace settings and the status.
 * Phase 1b: the approvals inbox. Phase 2: My HR profile and the People directory. Later phases add
 * their routes here.
 *
 *   GET /status   - any signed-in user. The web gates the People nav from it, so it answers
 *                   booleans (HrmsStatusView); the document storage quota is zeroed, and
 *                   hasChangeRequests is false, for a caller without hr:view. Served from a
 *                   30-second per-tenant cache (a save drops it); both are per caller, so they are
 *                   applied here, after the cache. hasChangeRequests (plan 2 D6) keeps the "HR
 *                   approvals" link reachable after a downgrade or a switch-off while requests exist;
 *                   a request of a kind hidden from the caller (plan 3a: a document purge without
 *                   hr:documents:sensitive) does not count (hasVisibleHrChangeRequests).
 *   GET /settings - hr:view. Stays readable after a plan downgrade.
 *   PUT /settings - hr:config. The service parses the body (validate() discards its parse),
 *                   refuses a false-to-true switch the plan lacks, and audits.
 *   /approvals    - the HR maker-checker inbox (hr-approvals.controller.ts): list and read
 *                   (hr:view), reveal (hr:sensitive:view, rate limited, no-store), approve and
 *                   reject (hr:approve), cancel (signed in; the service decides). No create route.
 *   /profile      - the caller's own HR record (hr-profile.controller.ts): read, low-risk save,
 *                   reveal (shared reveal allowance), sensitive-change requests and their list.
 *                   Signed in; no hr:* key needed.
 *   /people       - HR's directory and person profile (hr-profile.controller.ts): list, read and
 *                   the subject's requests (hr:view), save and request (hr:manage), reveal
 *                   (hr:sensitive:view, shared reveal allowance).
 *   /documents    - phase 3a, HR documents (hr-documents.controller.ts): document types (list signed
 *                   in, writes hr:config), the verification queue (hr:view), download (signed in, own
 *                   download allowance), verify / reject / purge request (hr:manage), delete (signed
 *                   in; the service decides).
 *   /profile/me/documents       - the caller's own documents: list and upload (signed in, own upload
 *                   allowance, multipart). Mounted BEFORE /profile.
 *   /people/:userId/documents   - a person's documents: list (hr:view), upload (hr:manage, upload
 *                   allowance, multipart). Mounted BEFORE /people.
 *
 * Gates are permission keys, never role names (requireHrAccess, middleware/hr-access.ts).
 * SUPER_ADMIN passes through its seeded hr:* grants like anyone else; ADMIN holds every key except
 * hr:*, so "is an admin" is exactly the check that must not appear here.
 */
import { Router } from "express";
import { canViewHrms, permissions, type HrmsStatusView } from "@timesheet/shared";
import { requireAuth } from "../middleware/auth.js";
import { requireHrAccess } from "../middleware/hr-access.js";
import { hasVisibleHrChangeRequests } from "../services/hr-change/hr-change.service.js";
import { getHrmsSettings, getHrmsStatusCached, saveHrmsSettings } from "../services/hrms-settings.service.js";
import { hrApprovalsRouter } from "./hr-approvals.controller.js";
import { hrDocumentsRouter, hrMyDocumentsRouter, hrPersonDocumentsRouter } from "./hr-documents.controller.js";
import { hrPeopleRouter, hrProfileRouter } from "./hr-profile.controller.js";

/** Re-exported: the gate's home is middleware/hr-access.ts. */
export { requireHrAccess } from "../middleware/hr-access.js";

export const hrmsRouter = Router();
hrmsRouter.use(requireAuth);

hrmsRouter.get("/status", async (req, res) => {
  const status = await getHrmsStatusCached();
  const hrViewer = canViewHrms(req.user);
  // Per caller, never cached: only an hr:view holder asks the table at all.
  const user = req.user!;
  const hasChangeRequests = hrViewer && (await hasVisibleHrChangeRequests({ id: user.id, role: user.role, permissions: user.permissions ?? [] }));
  const view: HrmsStatusView = {
    entitled: status.entitled,
    enabled: status.enabled,
    documentStorageMb: hrViewer ? status.documentStorageMb : 0,
    hasChangeRequests
  };
  res.json(view);
});

hrmsRouter.get("/settings", requireHrAccess(permissions.HR_VIEW), async (_req, res) => {
  res.json(await getHrmsSettings());
});

hrmsRouter.put("/settings", requireHrAccess(permissions.HR_CONFIG), async (req, res) => {
  res.json(await saveHrmsSettings({ id: req.user!.id, ip: req.ip }, req.body));
});

hrmsRouter.use("/approvals", hrApprovalsRouter);
hrmsRouter.use("/documents", hrDocumentsRouter);
// The two person-scoped document routers BEFORE /profile and /people, which would otherwise answer them.
hrmsRouter.use("/profile/me/documents", hrMyDocumentsRouter);
hrmsRouter.use("/people/:userId/documents", hrPersonDocumentsRouter);
hrmsRouter.use("/profile", hrProfileRouter);
hrmsRouter.use("/people", hrPeopleRouter);
