/**
 * WHAT: builds and configures the Express `app` — security middleware stack (helmet, CORS
 * allow-list, rate limiting, cookies, compression, static uploads), then mounts every
 * controller router in a specific, load-bearing order.
 * WHY the order matters: three groups of routes (`/api/chat/*` webhooks, `/api/auth/sso/*`,
 * `/api/platform-admin/*`) are mounted BEFORE the blanket `app.use("/api", resolveTenant)` —
 * each has its own reason (see the inline comment above each mount point), but the common
 * thread is that none of them can rely on the normal Host-header subdomain tenant resolution
 * every other route depends on. Getting this order wrong either breaks tenant isolation or
 * silently swallows a route (see `controllers/sso.controller.ts`'s header comment for a past
 * real bug of exactly this kind).
 * HOW: see docs/ARCHITECTURE.md §5 for the full table of specially-mounted routes and why each
 * one is special.
 * WHO calls this: `server.ts` (`app.listen(...)`), and the Playwright suite's `webServer` config.
 */
import compression from "compression";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { BUDDY_PRIVATE_LIMITS } from "@timesheet/shared";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import morgan from "morgan";
import { isWorkspaceOrigin, originLooksLikeWorkspace } from "./config/origins.js";
import { requestOriginAllowed, webOriginAllowList } from "./middleware/origin-check.js";
import { env } from "./config/env.js";
import { avatarsDir, documentReadDirs, isOrgSegment, uploadsPathIsPrivate } from "./config/storage-paths.js";
import { tenantContext } from "./config/tenant-context.js";
import { appVersion } from "./config/version.js";
import { decodeFileKey, signFileUrlsDeep, verifyFileGrant } from "./utils/file-url.js";
import { resolveStoredFile } from "./services/attachment-storage.service.js";
import { remoteUploadsHandler } from "./services/file-store/serve-remote-upload.js";
import { getUpdateStatus } from "./services/update-check.service.js";
import { activityTypeRouter } from "./controllers/activity-type.controller.js";
import { aiRouter } from "./controllers/ai.controller.js";
import { aiChatRouter } from "./controllers/ai-chat.controller.js";
import { auditRouter } from "./controllers/audit.controller.js";
import { authRouter } from "./controllers/auth.controller.js";
import { appConfigRouter, appShellRouter } from "./controllers/app-shell.controller.js";
import { brandingRouter } from "./controllers/branding.controller.js";
import { billingRouter, billingWebhookRouter } from "./controllers/billing.controller.js";
import { chatIntegrationsRouter } from "./controllers/chat-integrations.controller.js";
import { chatWebhookRouter } from "./controllers/chat-webhook.controller.js";
import { devopsWebhookRouter } from "./controllers/devops-webhook.controller.js";
import { gitConnectionRouter } from "./controllers/git-connection.controller.js";
import { gitWebhookRouter } from "./controllers/git-webhook.controller.js";
import { hrServicesPublicRouter } from "./controllers/hr-services-public.controller.js";
import { mcpRouter } from "./controllers/mcp.controller.js";
import { publicApiRouter } from "./controllers/public-api.controller.js";
import { scimRouter } from "./controllers/scim.controller.js";
import { emailIntakeRouter } from "./controllers/email-intake.controller.js";
import { findingRoutingRouter } from "./controllers/finding-routing.controller.js";
import { faceRouter } from "./controllers/face.controller.js";
import { emailTemplatesRouter } from "./controllers/email-templates.controller.js";
import { practiceUpdateRouter } from "./controllers/practice-update.controller.js";
import { labelRouter } from "./controllers/label.controller.js";
import { notificationRouter } from "./controllers/notification.controller.js";
import { planRouter } from "./controllers/plan.controller.js";
import { planningRouter } from "./controllers/planning.controller.js";
import { platformAdminRouter } from "./controllers/platform-admin.controller.js";
import { platformAdminConsoleRouter } from "./controllers/platform-admin-console.controller.js";
import { platformPublicRouter } from "./controllers/platform-public.controller.js";
import { aiProposalRouter } from "./controllers/ai-proposal.controller.js";
import { requirementsDocRouter } from "./controllers/requirements-doc.controller.js";
import { agentRunRouter } from "./controllers/agent-run.controller.js";
import { approvalPublicRouter, approvalRouter } from "./controllers/approval.controller.js";
import { blueprintRouter } from "./controllers/blueprint.controller.js";
import { dashboardRouter } from "./controllers/dashboard.controller.js";
import { agentRouter } from "./controllers/agent.controller.js";
import { automationFlowRouter } from "./controllers/automation-flow.controller.js";
import { changeRouter } from "./controllers/change.controller.js";
import { attendanceSettingsRouter } from "./controllers/attendance-settings.controller.js";
import { attendanceRosterRouter } from "./controllers/attendance-roster.controller.js";
import { attendanceRouter } from "./controllers/attendance.controller.js";
import { lateMarkRouter } from "./controllers/attendance-late-mark.controller.js";
import { kioskAdminRouter, kioskRouter } from "./controllers/attendance-kiosk.controller.js";
import { buddyRouter } from "./controllers/buddy.controller.js";
import { pushRouter } from "./controllers/push.controller.js";
import { weatherRouter } from "./controllers/weather.controller.js";
import { deviceKeysRouter } from "./controllers/device-keys.controller.js";
import { leaveRouter } from "./controllers/leave.controller.js";
import { calendarFeedRouter } from "./controllers/calendar-feed.controller.js";
import { learningMediaRouter } from "./controllers/hr-learning.controller.js";
import { scormHost } from "./services/hr-learning/scorm-host.js";
import { leftOutOfAccessLog, redactUrlForLog } from "./utils/log-redact.js";
import { attendanceSourcesRouter } from "./controllers/attendance-sources.controller.js";
import { hrStatusRouter, probationRouter, wfhRouter } from "./controllers/hr-policies.controller.js";
import { hrmsRouter } from "./controllers/hrms.controller.js";
// Side effect: registers the HR maker-checker handlers (none in phase 1b, plan decision D1).
import "./services/hr-change/handlers/index.js";
// Side effect: HRMS gap fix C4, the probation-length freeze wraps the attendance settings save (settings-save.service.ts).
import "./services/hr-probation/probation-months-freeze.js";
import { dataTransferRouter } from "./controllers/data-transfer.controller.js";
import { attendanceWebhookRouter } from "./controllers/attendance-webhook.controller.js";
import { WEBHOOK_BODY_LIMIT } from "./services/attendance-webhook.service.js";
import { goalRouter } from "./controllers/goal.controller.js";
import { inboxRouter } from "./controllers/inbox.controller.js";
import { portfolioRouter } from "./controllers/portfolio.controller.js";
import { proofRouter } from "./controllers/proof.controller.js";
import { hrCareersPublicRouter } from "./controllers/hr-careers-public.controller.js";
import { hrJoiningPublicRouter } from "./controllers/hr-joining-public.controller.js";
import { hrOffersPublicRouter } from "./controllers/hr-offers-public.controller.js";
import { requestFormPublicRouter } from "./controllers/request-form-public.controller.js";
import { requestFormRouter } from "./controllers/request-form.controller.js";
import { resourceRouter } from "./controllers/resource.controller.js";
import { projectRouter } from "./controllers/project.controller.js";
import { reportRouter } from "./controllers/report.controller.js";
import { attestationRouter } from "./controllers/attestation.controller.js";
import { attestationPublicRouter } from "./controllers/attestation-public.controller.js";
import { settingsRouter } from "./controllers/settings.controller.js";
import { companyDomainsRouter } from "./controllers/company-domains.controller.js";
import { roleAccessRouter } from "./controllers/role-access.controller.js";
import { maintenanceRouter } from "./controllers/maintenance.controller.js";
import { ssoRouter } from "./controllers/sso.controller.js";
import { teamRouter } from "./controllers/team.controller.js";
import { ticketRouter } from "./controllers/ticket.controller.js";
import { searchRouter } from "./controllers/search.controller.js";
import { sprintRouter } from "./controllers/sprint.controller.js";
import { ticketTypeRouter } from "./controllers/ticket-type.controller.js";
import { timesheetRouter } from "./controllers/timesheet.controller.js";
import { userRouter } from "./controllers/user.controller.js";
import { joinRequestRouter } from "./controllers/join-request.controller.js";
import { AppError, errorHandler, notFound } from "./middleware/error.js";
import { buddyLiveAllowance } from "./middleware/buddy-live-allowance.js";
import { privateAnswers } from "./middleware/private-answers.js";
import { addressCeiling, allowanceEach, faceLimits, generalAllowance } from "./middleware/request-limits.js";
import { recordApiRequest } from "./middleware/request-telemetry.js";
import { resolveTenant } from "./middleware/tenant.js";
import { signupRouter, signupStatusHandler } from "./controllers/signup.controller.js";
import { mountSignupRoutes } from "./middleware/signup-limits.js";
import { HR_CAREERS_REQUESTS_PER_MINUTE } from "./middleware/hr-careers-rate-limit.js";
import { mountDeviceKeyLimiter, mountMailRouteLimiters } from "./middleware/auth-limits.js";
import { clearRefreshCookieUpFront } from "./utils/refresh-cookie.js";
import { responseErrorsHandled, sendStream } from "./utils/send-safely.js";
import { salesLeadRouter } from "./controllers/sales-lead.controller.js";

export const app = express();

/**
 * How many reverse proxies sit in front of this process. Everything that limits "per IP" — the
 * 20/min login limiter most importantly, plus the webhook and public-form limiters — reads
 * `req.ip`, and Express only derives that from `X-Forwarded-For` when this is set. Behind a proxy
 * with it left at 0, `req.ip` is the PROXY's address for every caller on earth, so each of those
 * limiters silently degrades into one shared global bucket: a single attacker exhausts the login
 * limit for every user, and one noisy tenant throttles everyone.
 *
 * WHY A HOP COUNT AND NOT `true`: `trust proxy: true` tells Express to believe the left-most
 * X-Forwarded-For entry, which is client-supplied — anyone can then forge `req.ip` and bypass
 * every per-IP limit, and poison the IP hash the public request form stores. A number means
 * "trust exactly the last N entries", which is only correct if it matches the real topology.
 * Hence the default of 0 (direct exposure, `req.ip` is the socket address, always truthful) and
 * an explicit opt-in per deployment: one proxy = 1, Cloudflare in front of nginx = 2.
 * See docs/DEPLOYMENT.md.
 */
app.set("trust proxy", env.TRUST_PROXY_HOPS);

app.use(responseErrorsHandled);

/**
 * Before every route: the separate address of course packages (LEARNING_SCORM_ORIGIN) is answered here and nowhere else, so foreign program code on
 * it finds no page, API or cookie of the app. See services/hr-learning/scorm-host.ts.
 */
app.use(scormHost);

app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));

/**
 * CORS allow-list.
 *
 * `WEB_ORIGIN` may be a comma-separated list (e.g. `http://localhost:5173,http://192.168.1.10:5173`).
 * In development we also accept any private LAN IP so testing from a phone / second machine
 * on the same Wi-Fi doesn't require constantly editing .env.
 *
 * In production set `NODE_ENV=production` and pin `WEB_ORIGIN` to your real domain(s) only.
 */
/* The allow-list and the per-request rule live in middleware/origin-check.ts, shared with the auth
   routes that check Origin themselves. */

/**
 * Why one origin was refused, phrased for whoever has to fix it.
 *
 * TWO MESSAGES, BECAUSE THERE ARE TWO CAUSES AND ONLY ONE OF THEM IS THE ALLOW-LIST. An origin
 * shaped like `acme.example.com` is a WORKSPACE, and workspaces cannot be enumerated in a static
 * list — `ROOT_DOMAIN` is what accepts every subdomain of it at once (config/origins.ts). Somebody
 * told only "add it to WEB_ORIGIN" adds one customer and meets the same wall on the next.
 *
 * Its own function so the ternary is not nested inside a template literal, which the lint ratchet
 * counts and which reads worse than this does.
 */
function corsRefusalMessage(origin: string | undefined, hostHeader: string | undefined): string {
  // `undefined` cannot reach here — `isOriginAllowed` returns true for a request with no Origin at
  // all, because that is not a cross-origin request. Typed to match the cors callback rather than
  // asserted away, so a future caller cannot be surprised.
  // A real workspace calling a DIFFERENT workspace's API — refused on purpose (security audit #13),
  // and not a configuration problem, so it must not send anybody off to edit WEB_ORIGIN.
  if (origin && isWorkspaceOrigin(origin, webOriginAllowList(), env.ROOT_DOMAIN)) {
    return `Origin ${origin} is a different workspace than ${hostHeader ?? "this one"}. A workspace's pages may only make signed-in requests to that same workspace.`;
  }
  if (!originLooksLikeWorkspace(origin)) {
    return `Origin ${origin} is not in this server's allow-list. Add it to WEB_ORIGIN (comma-separated, exact scheme/host/port) and restart the API. Private LAN addresses are accepted automatically in development; public addresses and domains never are, and must be listed.`;
  }
  const rootState = env.ROOT_DOMAIN ? `"${env.ROOT_DOMAIN}", which it is not under` : "not set";
  return `Origin ${origin} looks like a workspace subdomain, and ROOT_DOMAIN is ${rootState}. Set ROOT_DOMAIN to the domain your workspaces hang off and restart the API — every subdomain of it is then accepted, which a comma-separated list of customers could never be. See docs/DEPLOYMENT.md. (You can also add this one origin to WEB_ORIGIN, but the next workspace will fail the same way.)`;
}

app.use(
  // The DELEGATE form, because the decision now depends on the request: a `*.ROOT_DOMAIN` origin is
  // allowed only for a request to that same host (config/origins.ts#isOriginAllowedForHost).
  cors((req, callback) => {
    const origin = req.headers.origin;
    if (requestOriginAllowed(origin, req.headers.host)) return callback(null, { origin: true, credentials: true, exposedHeaders: ["Content-Disposition"] });
    // A plain Error here falls through errorHandler.ts's generic 500 branch (logged as a
    // server error) even though this is an expected, correctly-enforced rejection, not a
    // bug — AppError gives disallowed-origin attempts their own clean 403 instead of noise
    // in the error log that could mask real 500s.
    //
    // The message names the FIX, not just the refusal. Reaching this product over a public IP or a
    // new domain is an ordinary thing to do, and "not allowed by CORS" sent the last person who hit
    // it looking at their network rather than at one environment variable. An attacker learns
    // nothing from it that the 403 did not already tell them.
    callback(
      new AppError(
        403,
        // NAMES THE LIKELY FIX, and for a multi-workspace deployment that is usually not the
        // allow-list at all. An origin like `acme.example.com` is a WORKSPACE, and workspaces
        // cannot be enumerated in a static list — `ROOT_DOMAIN` is what makes every subdomain of
        // it acceptable at once (config/origins.ts#isWorkspaceOrigin). Somebody who reads only
        // "add it to WEB_ORIGIN" will add one customer and hit the same wall on the next.
        corsRefusalMessage(origin, req.headers.host)
      )
    );
  })
);

// Inbound chat webhook receivers (Slack/Teams/Google Chat) mounted BEFORE express.json()
// below — Slack's Events API posts as application/json, and Express body parsers only read
// the request stream once, so if the global json() parser ran first it would already have
// consumed the body before this router's own express.raw() (needed to verify Slack's HMAC
// signature against the exact raw bytes) ever saw it. Also mounted before tenant resolution
// for the same reason SSO/platform-admin are below: these routes resolve their own org from
// the URL path, not a subdomain — see controllers/chat-webhook.controller.ts's header comment.
// These handlers always respond directly (never call next()), so they never reach the
// blanket 300/min limiter mounted below — without this, they'd be the only routes in the
// app with no rate limit at all, despite doing a DB lookup + secret decryption per request.
// Per-IP (not per-org: :orgSlug is a route param inside chatWebhookRouter, not yet parsed at
// this mount point) — 120/min is generous enough for legitimate high-frequency bot traffic
// from a single chat platform's egress IPs while still bounding abuse.
const chatWebhookLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true });
app.use("/api", privateAnswers);
app.use("/api/chat", chatWebhookLimiter, chatWebhookRouter);

// GitHub repo push/PR webhooks — also needs express.raw() (see git-webhook.controller.ts's own
// route-level middleware) so it must be mounted before the global express.json() below, same
// reasoning as chatWebhookRouter immediately above.
const gitWebhookLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true });
app.use("/api/git", gitWebhookLimiter, gitWebhookRouter);

// Messages of connected HR services: signed over the raw bytes and naming the workspace in the path, as above.
const hrServiceMessageLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true });
app.use("/api/hr-services", hrServiceMessageLimiter, hrServicesPublicRouter);

// Stripe webhook — same "signature computed over raw bytes, must precede express.json()"
// reasoning as gitWebhookRouter above. Control-plane only (Organization.planTier), never
// touches a tenant database, so it needs no tenant resolution at all.
const billingWebhookLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true });
app.use("/api/billing", billingWebhookLimiter, billingWebhookRouter);

/**
 * Login brute-force defence. `skipSuccessfulRequests` is the load-bearing option: only FAILED
 * attempts count toward the 20/min budget, which is precisely the brute-force surface — a
 * password guesser only ever produces failures, so its budget is unchanged, while people who
 * type their password correctly are never punished.
 *
 * WHY it matters beyond tidiness: this limiter is per IP, and an office behind one NAT is a
 * single IP. Counting successes meant ~20 colleagues signing in at 9am could lock out the 21st
 * — and it silently broke this app's own Playwright suite, which logs in per test across five
 * viewport projects (~75 successful logins). Late-suite specs then 429'd on login and failed as
 * "element not visible", which is exactly the long-standing "hamburger drawer flake" that
 * passed in isolation and failed under full-suite load. The real anti-brute-force control is
 * the per-ACCOUNT lockout in auth.service.ts (5 failures, then escalating locks); this is the coarse
 * per-IP backstop under it.
 */
const authLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, skipSuccessfulRequests: true });
app.use("/api/auth/login", authLimiter);
app.use("/api/auth/reset-password", authLimiter);
// The two routes that SEND MAIL to an address the caller supplies — forgot-password and the
// workspace finder's `start` — are NOT on the limiter above: they always answer 202, which it counts
// as success and skips, so it never counted one of them. They get their own, which counts every
// request (middleware/auth-limits.ts, security audit #5). `verify` stays above because the 6-digit
// code is guessable at scale if the only ceiling is the per-token attempt counter: five guesses per
// token times unlimited tokens is not five guesses, and a wrong guess IS a failure.
mountMailRouteLimiters(app);
mountDeviceKeyLimiter(app);
// Asks for the password of somebody who is signed in.
app.use("/api/auth/device-keys/options", authLimiter);
app.use("/api/auth/workspaces/verify", authLimiter);
// Platform-admin login is the single highest-privilege account type in the system (cross-org
// CRUD, plan-tier edits) — it must never be less protected than a regular tenant login, but
// it's mounted after the blanket limiter below so it needs its own explicit guard here too.
app.use("/api/platform-admin/auth/login", authLimiter);
/*
 * The second factor gets its OWN, tighter limiter rather than leaning on the line above.
 *
 * `app.use("/…/auth/login")` does match `/…/auth/login/totp` by prefix, so the challenge route is
 * not literally unguarded — but inheriting a limiter by URL-shape accident is not a control. It
 * shares the login budget, it evaporates the day somebody moves the route to `/auth/totp`, and
 * `skipSuccessfulRequests` means a correct-but-replayed code costs an attacker nothing. A
 * six-digit code has a million values and a 30-second life; 10 attempts a minute per IP, counting
 * the successes, is what makes guessing it hopeless rather than merely slow.
 */
const mfaLimiter = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true });
app.use("/api/platform-admin/auth/login/totp", mfaLimiter);

// This ceiling has been raised twice on EVIDENCE, so mind the reasoning before lowering it:
// 120/min (2 req/s) tripped on a single admin's tabs; 300/min still tripped on legitimate
// traffic because the limit was PER IP, not per user — one office NAT is one IP, a single page
// load fans out ~10 React Query fetches, and the dashboard re-polls summaries every 30s. The
// observable failure mode is nasty: random requests 429 mid-session and features appear to
// "randomly break" (this app's own full Playwright suite reproduced it — late-suite specs got
// 429s on ticket fetches and looked like flaky UI bugs).
// So it is counted for each signed-in PERSON now, and by address only for the rest: 900/min each
// (RATE_LIMIT_PER_MINUTE), with a ceiling of ten times that for one address before any token is
// looked at. Signing in, signing up and links stay by address whatever token is sent along. The rules are in
// middleware/request-limits.ts. The strict limiters above and below (auth 20/min, webhooks)
// are deliberately NOT tunable by it.
app.use(buddyLiveAllowance);
app.use(addressCeiling);
app.use(generalAllowance);
app.use(compression());
app.use(cookieParser());
// Signed attendance webhooks (V17 A3) need the exact bytes that were signed. Reading them as raw
// here, BEFORE json(), is what makes json() skip them (a body parser leaves an already-read body
// alone); the router itself is mounted after resolveTenant below, because the Host names the
// tenant. Per-IP limit for the same reason as the receivers above: an unauthenticated POST that
// decrypts a secret per request.
app.use(
  "/api/integrations/attendance",
  rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true }),
  express.raw({ type: () => true, limit: WEBHOOK_BODY_LIMIT })
);
// Before the general parser, which then finds the body already read.
app.use("/api/buddy/private", express.json({ limit: BUDDY_PRIVATE_LIMITS.bodyMaxBytes }));
app.use(express.json({ limit: "2mb" }));
/**
 * Nothing under `/uploads` may address a private subtree.
 *
 * Biometric imagery defaults to `<storage root>/face`, and the documents static mount below is
 * rooted at the storage root — so before this guard existed, `/uploads/face/<orgId>/<userId>/<file>`
 * was served by an UNAUTHENTICATED handler to anyone who could guess a filename, in direct
 * contradiction of face.service.ts's own documented contract. Mounted ahead of every /uploads
 * handler so it applies to the avatar mount, the gzip handler and the documents mount alike, and
 * expressed as containment against the RESOLVED directory rather than a "/face" string match, so
 * it keeps holding when an operator relocates the tree with STORAGE_FACE_DIR.
 *
 * C8 (HRMS phase 3a): the guard now resolves the request path against EVERY directory a static
 * mount below serves (the storage root, each documents read dir, and avatars), not the root alone,
 * and the private subtrees include the HR documents tree. A private tree nested inside a relocated
 * documents dir (e.g. STORAGE_FACE_DIR=<docs>/face) was served by a PLAIN path, `/uploads/face/...`,
 * that a root-only check resolved to a harmless `<root>/face/...` and let through. See
 * storage-paths.ts#uploadsPathIsPrivate.
 */
app.use("/uploads", (req, _res, next) => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(req.path);
  } catch {
    // Malformed percent-encoding ("%ZZ"). Nothing legitimate produces it, and letting the
    // URIError propagate would turn a bad URL into a 500 in the error log.
    return next(new AppError(404, "Not found"));
  }
  if (uploadsPathIsPrivate(decoded.replace(/^\/+/, ""))) return next(new AppError(404, "Not found"));
  next();
});

/**
 * `/uploads` IS NO LONGER PUBLIC. Every request needs a signed, expiring, org-bound grant.
 *
 * The finding this closes: the static mounts below serve the storage root to anyone, and until
 * this pass filenames were `<millisecond timestamp>-<the uploader's own filename>` in a single
 * flat directory shared by every tenant. That is a guess, not a capability — an unauthenticated
 * stranger who knew roughly when a colleague attached `invoice.pdf` could find it, from any
 * workspace's hostname.
 *
 * WHY A SIGNATURE AND NOT `requireAuth`: these URLs are consumed by `<a href>`, `<img src>` and
 * an unauthenticated guest reviewer (see utils/file-url.ts for the full argument). None of those
 * requests can carry a Bearer token, and the guest genuinely has no session to check. So the
 * capability rides in the URL and the API mints it only into responses it has already authorised
 * — the `/api` signer below.
 *
 * Ordered AFTER the private-subtree guard on purpose: biometric imagery must 404 as "there is
 * nothing here", not 403 as "you need a better link", even for a caller holding a valid grant.
 *
 * No filesystem access happens here, so a missing file and an unsigned request are refused
 * identically — this gate cannot be used to probe what exists.
 */
app.use("/uploads", (req, res, next) => {
  const key = decodeFileKey(req.path.replace(/^\/+/, ""));
  if (!key) return next(new AppError(404, "Not found"));

  const grant = verifyFileGrant(key, req.query);
  if (!grant) {
    return next(new AppError(403, "This file link has expired or isn't valid. Reopen the item to get a fresh one."));
  }

  // Defence in depth against a future caller signing a path it shouldn't: for the org-segmented
  // layout the tenancy is visible IN the path, so it has to agree with the grant. Legacy flat
  // names (and `avatars/<userId>/…`) have no org segment to check — for those the grant itself is
  // the whole control, which is why the segmentation exists going forward.
  const [firstSegment, ...rest] = key.split("/");
  if (rest.length > 0 && isOrgSegment(firstSegment) && firstSegment !== grant.orgId) {
    return next(new AppError(403, "This file belongs to a different workspace."));
  }
  // The org this request may read from, for the remote-store handler below (storage phase C): a flat
  // legacy name or an avatar path has no org segment of its own.
  res.locals.fileGrantOrgId = grant.orgId;
  next();
});

// STORAGE PHASE C: with STORAGE_DRIVER=s3|azure, the bytes come from the bucket (this workspace's own
// prefix), still behind both gates above. A not-found falls through to the disk mounts below, so a file
// written before the switch keeps serving. On the local driver (the default) this is a pass-through.
app.use("/uploads", remoteUploadsHandler());

// Avatars are re-encoded through sharp on upload (see middleware/upload.ts) and are always
// real images, so they stay inline-renderable for <img> tags. Registered before the general
// /uploads handler below so this more specific prefix wins.
app.use("/uploads/avatars", express.static(avatarsDir(), { maxAge: "1d", etag: true }));

// Transparent decompression for attachments stored gzipped by
// services/attachment-storage.service.ts. Runs BEFORE the static handler and only claims a
// request when a `<name>.gz` twin exists, so every legacy file — everything uploaded before that
// pipeline — falls straight through to `express.static` and behaves exactly as it always has.
//
// Decompressed server-side rather than served with `Content-Encoding: gzip` because the
// `compression()` middleware above would otherwise have to be taught not to re-encode an
// already-encoded body, and getting that subtly wrong corrupts downloads. The CPU cost is
// negligible: only text and source files are ever gzipped.
app.use("/uploads", async (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  try {
    const resolved = await resolveStoredFile(req.path.replace(/^\//, ""));
    if (!resolved?.gunzip || !resolved.stream) return next();

    res.setHeader("Content-Disposition", "attachment");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // No Content-Length: the decompressed size isn't known without reading the whole file, and a
    // wrong one truncates the download.
    await sendStream(resolved.stream, res, { gunzip: true });
  } catch (error) {
    next(error);
  }
});

// Ticket/timesheet attachments are user-uploaded and, even after the extension allow-list in
// upload.ts, are forced to download (Content-Disposition: attachment) rather than render
// inline — defense-in-depth so an allowed-but-unexpected file type can never execute as a
// script in the API's origin just by someone opening its /uploads URL directly in a browser.
// One mount per directory in documentReadDirs(): the configured documents directory, plus the
// pre-move root when STORAGE_DOCUMENTS_DIR relocated it. The second mount is what stops a
// relocation from 404-ing every attachment uploaded before it — the same reasoning as
// resolveStoredFile's fallback list, applied to the non-gzipped path.
for (const dir of documentReadDirs()) {
  app.use(
    "/uploads",
    express.static(dir, {
      maxAge: "1d",
      etag: true,
      setHeaders: (res) => {
        res.setHeader("Content-Disposition", "attachment");
        res.setHeader("X-Content-Type-Options", "nosniff");
      }
    })
  );
}
// Routed through console.info rather than morgan's default process.stdout so config/logger.ts's
// console capture mirrors HTTP access lines into the rotating files too — access logs are the
// first thing anyone asks for when diagnosing a production incident. stdout is unchanged: the
// patched console still calls the original first.
// 7.0.0: a calendar feed URL carries its only credential in the path; the access log never sees it.
morgan.token("url", (req) => redactUrlForLog((req as { originalUrl?: string; url?: string }).originalUrl ?? (req as { url?: string }).url ?? ""));
app.use(morgan("tiny", { skip: (req) => leftOutOfAccessLog((req as { originalUrl?: string }).originalUrl ?? ""), stream: { write: (message) => console.info(message.trimEnd()) } }));

/**
 * Liveness probes. Both mounted here, BEFORE `app.use("/api", resolveTenant)` and before every
 * authed router, so they answer with no session, no tenant subdomain and no database round-trip —
 * a health check that needs the database can't tell you the process is up when the database is
 * the thing that's down.
 *
 * WHY two paths for one handler:
 *  - `/health` is the infra/k8s/load-balancer probe (unchanged, do not remove).
 *  - `/api/health` is for the BROWSER (see apps/web/src/hooks/use-backend-health.ts). The web app
 *    talks to the API on the relative `/api` prefix, and in dev the Vite proxy forwards ONLY
 *    `/api` and `/uploads` (apps/web/vite.config.ts). A browser probe to bare `/health` would be
 *    served by Vite itself and return 200 with the SPA's index.html — i.e. it would report
 *    "healthy" while the API was completely down, which is worse than having no check at all.
 */
// `version` rides on the health probe the web app ALREADY polls every 15 seconds
// (hooks/use-backend-health.ts): when the served version stops matching the version baked into
// the running bundle, the client knows the server was upgraded underneath it and can offer a
// refresh. Piggybacking costs zero additional requests, which is the whole reason it lives here
// rather than on its own polled endpoint.
const healthHandler = (_req: express.Request, res: express.Response) =>
  res.json({ ok: true, version: appVersion.version });
app.get("/health", healthHandler);
app.get("/api/health", healthHandler);

/**
 * Full identity — version, git SHA, build date. Public on purpose: it's on every /health response
 * anyway, the /app/whats-new page reads it before login state resolves, and update.sh curls it to
 * verify an upgrade actually landed. Nothing here is a secret; pretending otherwise would only
 * complicate three legitimate readers.
 */
app.get("/api/system/version", (_req, res) => res.json(appVersion));

/**
 * Update availability + release-note history for the What's-new page. Public like /version:
 * everything in the response is already public (this repo's GitHub releases) or already exposed
 * (the current version, on every /health). The URL it fetches is FIXED — no parameter reaches the
 * outbound request — and the hourly single-flight cache means hammering this endpoint cannot make
 * the server hammer GitHub. Never errors: disabled or offline degrades to "no information".
 */
app.get("/api/system/updates", async (_req, res) => res.json(await getUpdateStatus()));

// SSO start/callback deliberately mounted BEFORE the blanket tenant-resolution middleware —
// see controllers/sso.controller.ts's header comment for why these two routes resolve their
// own org (from the Host header for /start, from the signed `state` param for /callback)
// instead of going through the normal subdomain-based middleware below.
app.use("/api/auth/sso", ssoRouter);

// Platform-admin console routes — also cross-tenant by nature (org CRUD, plan tiers,
// cross-org analytics), so mounted before tenant resolution for the same reason as SSO above.
// Its own auth entirely (middleware/platform-admin-auth.ts), never the tenant requireAuth.
app.use("/api/platform-admin", platformAdminRouter);
app.use("/api/platform-admin", platformAdminConsoleRouter);

// The two doors a lapsed customer opens from a retention email — feedback and "restore my
// workspace". Cross-tenant by construction (the workspace is suspended or gone), so mounted here,
// before tenant resolution, and rate-limited because the token in the URL is the only credential.
const platformPublicLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true });
app.use("/api/public", platformPublicLimiter, platformPublicRouter);

// Ingest-only security/CI webhook receiver (SAST/DAST/SSAT/SSCT findings, test runs) — see
// controllers/devops-webhook.controller.ts's header comment. Same "external caller has no
// Host-header subdomain" reasoning as chatWebhookRouter above, and the same per-IP rate-limit
// rationale (a public POST endpoint doing DB writes needs a limiter even though it's mounted
// before the blanket one below).
const devopsWebhookLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true });
app.use("/api/devops", devopsWebhookLimiter, devopsWebhookRouter);

// Inbound SCIM 2.0 provisioning — see controllers/scim.controller.ts's header comment. Same
// "external caller (the IdP) has no Host-header subdomain" reasoning as the receivers above.
const scimLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true });
app.use("/api/scim", scimLimiter, scimRouter);

// GitHub OAuth callback — see controllers/git-connection.controller.ts's header comment for
// why this needs the same pre-tenant-resolution mounting as SSO above (one fixed callback URL,
// org identity carried in the signed `state` param instead of the Host header).
app.use("/api/git", gitConnectionRouter);

// Self-serve signup, mounted BEFORE tenant resolution for the obvious reason: it is the route that
// creates the tenant, so there is nothing yet for `resolveTenant` to resolve. It is also the only
// public route in the product that provisions infrastructure, hence its own limits — five codes an
// hour per network, and a looser budget for the steps that spend one (middleware/signup-limits.ts).
mountSignupRoutes(app, { router: signupRouter, statusHandler: signupStatusHandler });

// The public contact form. Mounted here for the same reason signup is — there is no tenant, and for
// most of these rows there never will be one — and given its OWN limiter rather than a path on
// /api/public: the routes there are addressed by a signed token and sized for somebody clicking a
// link they were sent, while this is an open write with two emails behind it. Sharing a mount would
// mean the next person to relax the retention doors relaxed this too. Five an hour, in the spirit of
// signup's limiter above; a company sends one enquiry, a script sends thousands.
const salesLeadLimiter = rateLimit({ windowMs: 60 * 60_000, limit: 5, standardHeaders: true });
app.use("/api/contact", salesLeadLimiter, salesLeadRouter);

// Sign-out removes the refresh cookie even when the workspace can no longer be resolved (suspended,
// deleted): the clearing Set-Cookie goes on the response HERE, before `resolveTenant` can refuse, and
// rides out on whatever answer follows. The route itself does the revocation. Security audit #9.
app.post("/api/auth/logout", clearRefreshCookieUpFront);

// The service worker's kill switch: it must answer when no workspace can be reached.
app.use("/api/app", appConfigRouter);

// Every other /api/* route needs to know which tenant it's serving before it can touch
// `prisma` — mounted after /health, /uploads, and the SSO routes (none of which need the
// normal resolved-tenant path) and before every controller router below (all of which do).
app.use("/api", resolveTenant);

/**
 * The other half of the `/uploads` lockdown: every `/uploads/...` path leaving this API in a JSON
 * body is rewritten into a signed, expiring, org-bound URL.
 *
 * WHY HERE AND NOT IN EACH CONTROLLER: file references leave through a dozen routes — ticket and
 * timesheet attachments, the proofing panel, every avatar on every user summary, email-intake
 * attachments, the guest approval payload — and a scheme that depends on each of them remembering
 * to sign is a scheme that will be one forgotten route away from the hole it just closed. Signing
 * at the boundary makes it structural: a route cannot emit an unsigned link, including routes
 * written after this comment.
 *
 * Mounted immediately after `resolveTenant` so the org is known, and BEFORE every router so it
 * wraps all of them. It is deliberately inside the tenant-scoped prefix: the cross-tenant surfaces
 * mounted above (platform admin, SCIM, the webhook receivers) have no single org to bind a grant
 * to, and none of them return file URLs.
 *
 * The UNAUTHENTICATED public routers — guest approvals, shared attestations — sit under `/api` too
 * and are signed by the same pass. That is what keeps `approval.controller.ts`'s guest-reviewer
 * flow working: the reviewer's link is authorised by their guest token when the payload is built,
 * and the signature carries that authorisation to a static file request that has no session.
 */
app.use("/api", (_req, res, next) => {
  const ctx = tenantContext.getStore();
  if (!ctx) return next();
  const sendJson = res.json.bind(res);
  res.json = ((body?: unknown) => sendJson(signFileUrlsDeep(body, ctx.orgId))) as typeof res.json;
  next();
});

// Request telemetry, mounted here for two reasons that both point at this exact line: the row it
// writes goes to the TENANT's database (so it must be after resolveTenant), and it has to wrap the
// whole of every handler below to time it (so it must be before all of them). Off by default and a
// single boolean check when off — see middleware/request-telemetry.ts's hot-path contract.
app.use("/api", recordApiRequest);

app.use("/api/auth", authRouter);
app.use("/api/auth", deviceKeysRouter);
// Branding's GET half is deliberately unauthenticated (the login page renders the workspace's
// logo before anyone signs in) while its writes carry requireAuth + requireSuperAdmin on the
// routes themselves. Mounted here, AFTER resolveTenant, because which logo to serve is a
// per-tenant question answered by the request's host — exactly like /api/auth/sso-methods.
app.use("/api/branding", brandingRouter);
// The manifest and the icons of the installed app: as public as the logo, and for the same reason.
app.use("/api/app", appShellRouter);
app.use("/api/billing", billingRouter);
app.use("/api/users", userRouter);
// Users → Requests: people from the company's domain asking to join (signup Phase 1). Same gate as
// /api/users, because approving one creates an account.
app.use("/api/join-requests", joinRequestRouter);
app.use("/api/projects", projectRouter);
app.use("/api/timesheets", timesheetRouter);
app.use("/api/tickets", ticketRouter);
app.use("/api/search", searchRouter);
app.use("/api/sprints", sprintRouter);
app.use("/api/ticket-types", ticketTypeRouter);
// The activity catalog behind the timesheet form's "Activity" field. Mounted next to
// /api/ticket-types because it is the same shape of thing for the other half of the product.
app.use("/api/activity-types", activityTypeRouter);
app.use("/api/ai", aiRouter);
app.use("/api/ai-chat", aiChatRouter);
app.use("/api/email-intake", emailIntakeRouter);
app.use("/api/chat-integrations", chatIntegrationsRouter);
// Where an ingested security finding belongs: repository -> project, file path -> module.
// Mounted next to the other two intake-routing surfaces because it is the third one, and an admin
// who has met email/chat routing rules already knows how these order themselves.
app.use("/api/finding-routing", findingRoutingRouter);
app.use("/api/labels", labelRouter);
// Planning layer (V6) — workspace planning toggles, plan-tier entitlements, custom workflows and
// custom fields. An ordinary per-tenant router: nothing here needs to precede tenant resolution.
app.use("/api/planning", planningRouter);
// The planning FEATURES, split from the planning CONFIGURATION above: /planning is what a
// super admin sets once, /plan and /portfolios are what everyone uses daily. Different
// permissions (plan:write vs SUPER_ADMIN), different read volumes, different gates.
app.use("/api/plan", planRouter);
app.use("/api/portfolios", portfolioRouter);
// Goals sit beside the portfolio rather than under /plan: they are gated on their own toggle and
// entitlement (goals align work whether or not the Gantt is in use — see
// planning.service.ts#assertGoalsEnabled), and reading them needs no permission at all.
app.use("/api/goals", goalRouter);
app.use("/api/changes", changeRouter);
// HRMS: settings and status (1a), the approvals inbox (1b), My HR profile and the People directory
// (phase 2); later phases add their routes under /api/hr (controllers/hrms.controller.ts).
app.use("/api/hr", hrmsRouter);
// Before the settings router: its prefix is longer, and its own entitlement gate must not run for
// /settings requests (it would lock the tab's read on a plan without integrations).
app.use("/api/attendance/admin/kiosks", kioskAdminRouter);
app.use("/api/attendance/admin/integrations", attendanceSourcesRouter);
app.use("/api/attendance/admin", attendanceSettingsRouter);
app.use("/api/integrations/attendance", attendanceWebhookRouter);
// The punch is idempotent but writes evidence and may spend a face check. For each person, because a
// whole office behind one NAT arrives at 9:00; 120 a minute still stops a loop.
app.use("/api/attendance/punch-in", allowanceEach(120));
// 7.0.0 kiosk / QR punch: the device route is public (device token), rate-limited in the router.
app.use("/api/attendance/kiosk", kioskRouter);
// 7.x late marks: before the attendance router, whose prefix is shorter.
app.use("/api/attendance/late-marks", lateMarkRouter);
// 7.6 HR policies (work from home, probation): before the attendance router, whose prefix is shorter.
app.use("/api/attendance/hr", hrStatusRouter);
app.use("/api/attendance/wfh", wfhRouter);
app.use("/api/attendance/probation", probationRouter);
app.use("/api/attendance/transfer", dataTransferRouter);
// HRMS programme phase 9: the weekly roster, before the attendance router, whose prefix is shorter.
app.use("/api/attendance/roster", attendanceRosterRouter);
app.use("/api/attendance", attendanceRouter);
// V17 Phase B leave: employee, approver and super-admin routes, all behind the leave gate.
app.use("/api/leave", leaveRouter);
app.use("/api/buddy", buddyRouter);
app.use("/api/calendar", calendarFeedRouter);
// The inbox is a personal surface: no permission, no entitlement, every route scoped to the
// caller's own rows. It sits beside /notifications rather than inside it because the bell is a
// glance and the inbox is a queue with triage state — see controllers/inbox.controller.ts.
app.use("/api/inbox", inboxRouter);
// The agent roster. Reading needs tickets:view (anybody working alongside a teammate may ask what
// it is); creating one mints a service identity and is SUPER_ADMIN, like every other
// workspace-wide switch. See controllers/agent.controller.ts.
app.use("/api/agents", agentRouter);
// The Workflow Studio. Same gate as the roster (it composes the same capability family), reading at
// tickets:view because "what automation touches my work" is a fair question for the person whose
// work it touches. See controllers/automation-flow.controller.ts.
app.use("/api/flows", automationFlowRouter);
app.use("/api/resources", resourceRouter);
app.use("/api/request-forms", requestFormRouter);
app.use("/api/blueprints", blueprintRouter);
app.use("/api/approvals", approvalRouter);
app.use("/api/proofs", proofRouter);
app.use("/api/ai-proposals", aiProposalRouter);
app.use("/api/requirements-docs", requirementsDocRouter);
app.use("/api/agent-runs", agentRunRouter);
app.use("/api/dashboards", dashboardRouter);
app.use("/api/reports", reportRouter);
app.use("/api/attestations", attestationRouter);
// Unauthenticated attestation share links. Its own tighter limiter (30/min) because this is
// the only public read surface in the app — see the controller header for the full posture.
app.use("/api/shared/attestations", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true }), attestationPublicRouter);
// Unauthenticated request-form intake — the only endpoint in the app that lets a stranger WRITE.
// 20/min per IP is the coarse backstop; the real control is the per-FORM hourly cap the form's
// own author sets (see request-form-public.controller.ts), because per-IP alone is useless
// against a distributed flood and punishes a genuine office behind one NAT.
app.use("/api/shared/request-forms", rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true }), requestFormPublicRouter);
// The careers page: a stranger reads, and sends a file (hr-careers-public.controller.ts; its own, tighter limits are in
// middleware/hr-careers-rate-limit.ts).
app.use("/api/shared/careers", rateLimit({ windowMs: 60_000, limit: HR_CAREERS_REQUESTS_PER_MINUTE, standardHeaders: true }), hrCareersPublicRouter);
// The candidate's offer page: the holder of a link reads and answers an offer (hr-offers-public.controller.ts). Its limits are its own
// (middleware/hr-offer-rate-limit.ts): shared between replicas, and they refuse when they cannot be read.
app.use("/api/shared/offers", hrOffersPublicRouter);
// The joiner's page: the holder of a link gives details and documents before the first day (hr-joining-public.controller.ts; its limits
// are in middleware/hr-joining-rate-limit.ts).
app.use("/api/shared/joining", hrJoiningPublicRouter);
// The video or document of a lesson, by its signed address (rate limited in the router).
app.use("/api/learning-media", learningMediaRouter);
// Unauthenticated guest approvals. Tighter still: a reviewer loads one page and clicks once, so
// anything beyond a handful a minute from one address is not a person reviewing a deliverable.
app.use("/api/shared/approvals", rateLimit({ windowMs: 60_000, limit: 15, standardHeaders: true }), approvalPublicRouter);
app.use("/api/notifications", notificationRouter);
// Push notifications on a person's devices. Each route is scoped to the caller's own rows; the workspace's switch is for super admins.
app.use("/api/push", pushRouter);
app.use("/api/weather", weatherRouter);
app.use("/api/audit", auditRouter);
app.use("/api/team", teamRouter);
// Ahead of settingsRouter, which would otherwise answer the path first (company-domains.controller.ts).
app.use("/api/settings/company-domains", companyDomainsRouter);
// Roles & access (role-access.controller.ts), ahead of settingsRouter for the same reason.
app.use("/api/settings/role-access", roleAccessRouter);
app.use("/api/settings", settingsRouter);
// Carries an unauthenticated read surface (GET /status — the lockout page's poll), but unlike
// the attestation links its availability IS the feature: during a real window, every locked-out
// user in an office polls it every 20s through the SAME NAT egress IP. 30/min (the first cut)
// saturated at ~10 locked-out colleagues — and flaked the e2e suite the same way. 240/min for each
// person whose token still counts; without one it is by address, and covers ~80 locked-out people
// behind one IP (3 req/min each). A 429 only makes that page ask again 20s later. It stays a real
// brake on abuse: one primary-key read per hit. Admin routes under it are auth-gated anyway.
app.use("/api/maintenance", allowanceEach(240), maintenanceRouter);
// Tighter than the general one: every /verify costs ~150-400ms of CPU-bound wasm inference
// PER FRAME, which makes unthrottled retries a self-inflicted DoS as much as a brute-force
// surface. 60 a minute for each person (status + challenge + two-frame verify is ~4 requests per
// attempt), ten of them checks, and 60 checks for each address: middleware/request-limits.ts.
app.use("/api/face", ...faceLimits, faceRouter);
app.use("/api/email-templates", emailTemplatesRouter);
  app.use("/api/practice-update", practiceUpdateRouter);
// Bearer-API-key auth, not JWT — see middleware/public-api-auth.ts's header for why this is
// still mounted after resolveTenant (unlike the CI/chat webhook receivers above) rather than
// before it. Its own lighter rate limit reflects "external integration polling," not "human
// clicking a UI."
app.use("/api/public/v1", rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true }), publicApiRouter);
// TimeSphere AS an MCP server — see controllers/mcp.controller.ts's header. Mounted after
// resolveTenant for the same reason as the public REST API directly above: the client connects to
// its own workspace's URL, so the Host header has already chosen the database and no MCP tool
// needs (or gets) an org parameter. Same 120/min ceiling too — an agent taking a few tool turns
// per human message is external-integration traffic, not a UI fanning out ten fetches per page.
app.use("/api/mcp", rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true }), mcpRouter);

app.use(notFound);
app.use(errorHandler);
