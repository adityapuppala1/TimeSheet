/**
 * WHAT: SUPER_ADMIN-only editor for this org's transactional email templates (subject/body,
 * with `{{variable}}` placeholders) — view/edit/revert-to-default, send a single test, or
 * smoke-test every template at once.
 * WHY: `services/mail-templates.ts` ships a sensible default HTML for every template key; this
 * router is what lets an org customize that default (stored as an `EmailTemplate` row) without
 * a code change, and safely preview the result before it ever reaches a real recipient.
 * HOW: edited HTML is re-sanitized (`utils/sanitize.ts#sanitizeEmailHtml`) before saving — admin
 * authorship is a lower-risk input than external content, but it's still HTML headed for an
 * email client, not a sandboxed browser tab. Test sends use `skipBcc: true` so debug traffic
 * never fans out to every super admin via the workspace's BCC setting.
 * WHO calls this: `apps/web/src/pages/EmailTemplates.tsx`.
 */
import type { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { requireAuth, requireSuperAdmin } from "../middleware/auth.js";
import { AppError } from "../middleware/error.js";
import { validate } from "../middleware/validate.js";
import { audit } from "../services/audit.service.js";
import { analyzeEmailFailure } from "../services/ai.service.js";
import {
  getEmailAnalytics,
  getEmailDomainStats,
  getEmailFailureBreakdown,
  getEmailHourlyBreakdown,
  getEmailTemplateBreakdown,
  logNamesOf
} from "../services/email-analytics.service.js";
import { parseIsoDay } from "../utils/date-window.js";
import { getTransportStatus, sendMail } from "../services/mail.service.js";
import { isPrivateMail } from "../services/private-mail.js";
import { sanitizeEmailHtml } from "../utils/sanitize.js";
import {
  TEMPLATE_DESCRIPTIONS,
  TEMPLATE_KEYS,
  TEMPLATE_VARIABLES,
  applyVars,
  sampleVariables,
  templateDefault
} from "../services/template-store.service.js";
import { noteSignInChange, SIGN_IN_MAILS } from "../services/sign-in-changes.js";

export const emailTemplatesRouter = Router();
emailTemplatesRouter.use(requireAuth, requireSuperAdmin);

emailTemplatesRouter.get("/transport-status", async (_req, res) => {
  res.json(await getTransportStatus());
});

/* Registered ahead of the `/:key` routes below purely for readability — "analytics" is not a
   template key, so `/:key/log` (two segments, second one literally "log") could never shadow it. */
emailTemplatesRouter.get("/analytics", async (_req, res) => {
  res.json(await getEmailAnalytics());
});

const failuresSchema = z.object({
  query: z.object({ days: z.coerce.number().int().min(1).max(365).optional() })
});

emailTemplatesRouter.get("/analytics/failures", validate(failuresSchema), async (req, res) => {
  res.json(await getEmailFailureBreakdown(Number(req.query.days ?? 30)));
});

const domainsSchema = z.object({
  query: z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
  })
});

emailTemplatesRouter.get("/analytics/domains", validate(domainsSchema), async (req, res) => {
  res.json(await getEmailDomainStats(req.query.from as string | undefined, req.query.to as string | undefined));
});

/** A `YYYY-MM-DD` that names a real calendar day — the regex alone would let `2026-02-31` through
 *  to the day-boundary maths, which turns it into an Invalid Date and a 500. */
function realDayKey(raw: unknown, field: string): string | undefined {
  if (raw === undefined || raw === "") return undefined;
  const day = parseIsoDay(raw);
  if (!day || day.toISOString().slice(0, 10) !== raw) throw new AppError(400, `${field} must be a real date (YYYY-MM-DD)`);
  return raw as string;
}

const templatesRangeSchema = z.object({
  query: z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
  })
});

/** The per-template table over a date range (platform calendar, both ends inclusive, both optional). */
emailTemplatesRouter.get("/analytics/templates", validate(templatesRangeSchema), async (req, res) => {
  const from = realDayKey(req.query.from, "from");
  const to = realDayKey(req.query.to, "to");
  if (from && to && from > to) throw new AppError(400, "from must be on or before to");
  res.json(await getEmailTemplateBreakdown(from, to));
});

const hourlySchema = z.object({
  query: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
});

/** One day's sends by hour and template — the drill-in behind a bar on the daily chart. */
emailTemplatesRouter.get("/analytics/hourly", validate(hourlySchema), async (req, res) => {
  res.json(await getEmailHourlyBreakdown(realDayKey(req.query.date, "date")!));
});

const analyzeFailureSchema = z.object({
  body: z.object({
    /** The FNV reason id from GET /analytics/failures — an opaque handle, never free text. */
    reasonId: z.string().min(1).max(32),
    days: z.coerce.number().int().min(1).max(365).optional()
  })
});

/**
 * AI diagnosis of ONE failure group. The client sends only the group's id — the reason text,
 * sample and counts are re-derived here from EmailLog, so the model's input is always what the
 * server measured, never a string a browser composed. (The SMTP text itself is still
 * external-authored; ai.service fences it as data.)
 */
emailTemplatesRouter.post("/analytics/failures/analyze", validate(analyzeFailureSchema), async (req, res) => {
  const days = Number(req.body.days ?? 30);
  const breakdown = await getEmailFailureBreakdown(days);
  const reason = breakdown.reasons.find((r) => r.id === req.body.reasonId);
  if (!reason) throw new AppError(404, "That failure group no longer exists in this window — refresh and retry.");

  const transport = await getTransportStatus();
  const analysis = await analyzeEmailFailure({
    reason: reason.reason,
    sample: reason.sample,
    count: reason.count,
    windowDays: days,
    firstSeen: reason.firstSeen,
    lastSeen: reason.lastSeen,
    templates: reason.templates,
    recipientDomains: reason.domains,
    smtpConfigured: transport.configured,
    userId: req.user!.id
  });
  if (!analysis) throw new AppError(502, "The model returned nothing usable — try again.");
  res.json(analysis);
});

emailTemplatesRouter.get("/", async (_req, res) => {
  const rows = await prisma.emailTemplate.findMany();
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const items = TEMPLATE_KEYS.map((key) => {
    const row = byKey.get(key);
    const shipped = templateDefault(key);
    return {
      key,
      description: TEMPLATE_DESCRIPTIONS[key] ?? "",
      variables: TEMPLATE_VARIABLES[key] ?? [],
      hasOverride: Boolean(row),
      enabled: row?.enabled ?? true,
      subject: row?.subject ?? null,
      bodyHtml: row?.bodyHtml ?? null,
      /**
       * The email this workspace actually SENDS when nothing has been customised — which is the
       * normal case, and which the editor previously could not show. Without these the preview was a
       * three-line stub, and saving from that screen replaced a real email with the stub.
       *
       * Sent for every key, override or not: an administrator editing a customised template still
       * needs to see what they diverged from, and "revert to the shipped version" needs something to
       * revert to.
       */
      defaultSubject: shipped?.subject ?? null,
      defaultHtml: shipped?.html ?? null,
      /**
       * Variables the SHIPPED template uses that this workspace's customised version does not.
       *
       * WHY IT MATTERS: an override wins outright, so a template customised before a field existed
       * keeps sending without it — silently, and forever. When the timesheet emails gained the module,
       * submodule, activity and description an approver needs, every workspace that had ever saved
       * that template carried on sending the old body and nobody would have been told.
       *
       * Reported rather than merged: an override is somebody's deliberate wording, and a system that
       * edits it on their behalf is worse than one that points at the gap. The editor shows these as
       * "your version does not use" beside the Revert button.
       */
      missingVariables:
        row && shipped
          ? (TEMPLATE_VARIABLES[key] ?? []).filter(
              (name) => shipped.html.includes(`{{${name}}}`) && !row.bodyHtml.includes(`{{${name}}}`)
            )
          : [],
      updatedAt: row?.updatedAt ?? null,
      updatedById: row?.updatedById ?? null
    };
  });
  res.json(items);
});

emailTemplatesRouter.get("/:key/log", async (req, res) => {
  const key = String(req.params.key);
  if (!TEMPLATE_KEYS.includes(key)) throw new AppError(404, "Unknown template");
  const logs = await prisma.emailLog.findMany({
    // The real sends of a private notice are not listed at all: when and to whom is what gives a private report away.
    where: { template: { in: isPrivateMail(key) ? [`${key}.test`] : logNamesOf(key) } },
    orderBy: { createdAt: "desc" },
    take: 30
  });
  // An hr.* body names the person an HR change is about and the field changed: HR-confidential, and
  // not every super admin is HR. The row (who, when, status, error) still shows; the body does not.
  // Nor does the metadata, which can hold the exit's or a person's id.
  // Redacted here rather than by not storing it, so a deferred HR send keeps its retry.
  res.json(key.startsWith("hr.") ? logs.map(({ payload: _payload, metadata: _metadata, ...row }) => row) : logs);
});

const upsertSchema = z.object({
  params: z.object({ key: z.string() }),
  body: z.object({
    subject: z.string().min(3).max(255),
    bodyHtml: z.string().min(20),
    enabled: z.boolean().optional()
  })
});

emailTemplatesRouter.put("/:key", validate(upsertSchema), async (req, res) => {
  const key = String(req.params.key);
  if (!TEMPLATE_KEYS.includes(key)) throw new AppError(404, "Unknown template");

  const safeBody = sanitizeEmailHtml(req.body.bodyHtml);
  if (safeBody.length < 20) throw new AppError(422, "Body is empty after sanitization");

  const change = (tx: Prisma.TransactionClient) =>
    tx.emailTemplate.upsert({
      where: { key },
      update: {
        subject: req.body.subject.trim(),
        bodyHtml: safeBody,
        enabled: req.body.enabled ?? true,
        updatedById: req.user!.id
      },
      create: {
        key,
        subject: req.body.subject.trim(),
        bodyHtml: safeBody,
        enabled: req.body.enabled ?? true,
        variables: TEMPLATE_VARIABLES[key] ?? [],
        description: TEMPLATE_DESCRIPTIONS[key] ?? null,
        updatedById: req.user!.id
      }
    });
  const row = await (SIGN_IN_MAILS.has(key) ? noteSignInChange(req, "MAIL_TEXT", { change }) : change(prisma));
  await audit(req.user!.id, "email_template.updated", "EmailTemplate", row.id, { key });
  res.json(row);
});

emailTemplatesRouter.delete("/:key", async (req, res) => {
  const key = String(req.params.key);
  const change = (tx: Prisma.TransactionClient) => tx.emailTemplate.deleteMany({ where: { key } });
  await (SIGN_IN_MAILS.has(key) ? noteSignInChange(req, "MAIL_TEXT", { change }) : change(prisma));
  await audit(req.user!.id, "email_template.reverted", "EmailTemplate", key);
  res.status(204).send();
});

/**
 * Render a saved template with sample vars and dispatch a single test send.
 *
 * `skipBcc: true` — tests are debug events, not transactional. They never
 * trigger the workspace-wide BCC-super-admin behaviour, so the only recipient
 * is the address the operator typed in.
 */
async function dispatchTestSend(key: string, recipient: string, actorId: string) {
  const row = await prisma.emailTemplate.findUnique({ where: { key } });
  const shipped = templateDefault(key);

  /**
   * The override if there is one, otherwise the SHIPPED email.
   *
   * This used to refuse outright — "Template not saved, open the editor and save it first" — for any
   * template nobody had customised, which is most of them and was all twelve of the ones that had no
   * editor entry at all. So "send me a test of this" failed for exactly the templates an
   * administrator most wanted to see, and the message blamed them for not saving something they had
   * no reason to save. Testing what the workspace actually sends should never require editing it
   * first.
   */
  const source = row ? { subject: row.subject, html: row.bodyHtml } : shipped;
  if (!source) {
    return { ok: false, status: "FAILED" as const, errorMessage: `No template body is registered for "${key}" — this is a bug, not a setting.` };
  }

  const samples = sampleVariables(key);
  // The same substitution a real send uses (escaping, line breaks), but a placeholder with no sample
  // stays visible as `{{name}}` rather than vanishing.
  const apply = (input: string, context: "html" | "subject") =>
    input.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) => (samples[name] === undefined ? whole : applyVars(whole, samples, context)));

  return sendMail({
    to: recipient,
    subject: `[Test] ${apply(source.subject, "subject")}`,
    html: apply(source.html, "html"),
    template: `${key}.test`,
    metadata: { triggeredBy: actorId, testSend: true },
    skipBcc: true
  });
}

const testSchema = z.object({
  params: z.object({ key: z.string() }),
  body: z.object({ to: z.string().email().optional() })
});

emailTemplatesRouter.post("/:key/test", validate(testSchema), async (req, res) => {
  const key = String(req.params.key);
  if (!TEMPLATE_KEYS.includes(key)) throw new AppError(404, "Unknown template");

  const recipient = req.body.to ?? req.user!.email;
  const result = await dispatchTestSend(key, recipient, req.user!.id);
  if (!result.ok) {
    throw new AppError(502, `Email NOT delivered: ${result.errorMessage ?? "SMTP transport refused the message"}`);
  }
  res.json({ sent: true, to: recipient, emailLogId: result.emailLogId, messageId: result.messageId });
});

const testAllSchema = z.object({
  body: z.object({ to: z.string().email().optional() })
});

/**
 * Bulk smoke test: send EVERY known template (with sample variables) to a single recipient.
 * Returns a per-template result so the operator can spot which templates succeeded / failed.
 *
 * Templates are sent sequentially with a 200ms gap to stay polite with SMTP rate limits.
 */
emailTemplatesRouter.post("/test-all", validate(testAllSchema), async (req, res) => {
  const recipient = (req.body.to as string | undefined) ?? req.user!.email;

  const results: Array<{ key: string; ok: boolean; status: string; errorMessage?: string; emailLogId?: string }> = [];
  for (const key of TEMPLATE_KEYS) {
    const result = await dispatchTestSend(key, recipient, req.user!.id);
    results.push({
      key,
      ok: result.ok,
      status: result.status,
      errorMessage: result.errorMessage,
      emailLogId: result.emailLogId
    });
    await new Promise((r) => setTimeout(r, 200));
  }

  const sent = results.filter((r) => r.ok).length;
  const failed = results.length - sent;
  await audit(req.user!.id, "email_template.test_all", "EmailTemplate", recipient, { sent, failed });

  res.json({ recipient, sent, failed, total: results.length, results });
});
