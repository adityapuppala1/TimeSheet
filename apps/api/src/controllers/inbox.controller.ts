/**
 * WHAT: the Inbox — triage over this person's own notifications, plus the daily brief.
 *
 * WHY EVERY ROUTE IS SCOPED TO `req.user!.id` AND NOTHING ELSE: a notification is addressed to a
 * person. There is no admin view of somebody else's inbox and no id-based lookup that could be
 * pointed at another user's row — every write is `updateMany` filtered on the owner, so a guessed
 * id updates nothing rather than somebody else's queue. That is deliberate: an inbox is the one
 * surface where "who is this for" IS the authorisation.
 *
 * WHY NO PERMISSION AND NO ENTITLEMENT GATE: see inbox.service.ts's header. This is the caller's
 * own queue, and the brief only ever counts what they can already see — the two sections that read
 * beyond their own work (timesheet approvals, project risk) are included only when they hold the
 * permission that already grants those pages.
 *
 * WHO MOUNTS THIS: `app.ts`, after the blanket `resolveTenant`.
 */
import { permissions } from "@timesheet/shared";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { buildDailyBrief, inboxCounts, listInbox, listWaitingSignOffs, type InboxFilter } from "../services/inbox.service.js";

export const inboxRouter = Router();
inboxRouter.use(requireAuth);

const FILTERS: InboxFilter[] = ["unhandled", "snoozed", "handled", "all"];

inboxRouter.get("/", async (req, res) => {
  const requested = String(req.query.filter ?? "unhandled") as InboxFilter;
  const filter = FILTERS.includes(requested) ? requested : "unhandled";
  res.json(await listInbox(req.user!.id, filter));
});

inboxRouter.get("/brief", async (req, res) => {
  res.json(await buildDailyBrief({ id: req.user!.id, permissions: req.user!.permissions, deniedModules: req.user!.deniedModules }));
});

/** The caller's own waiting sign-offs. The `tickets.signoffs` module gates it through the access catalogue, as it does the count. */
inboxRouter.get("/sign-offs", requirePermission(permissions.TICKETS_VIEW), async (req, res) => {
  res.json(await listWaitingSignOffs(req.user!.id));
});

const patchSchema = z.object({
  body: z
    .object({
      handled: z.boolean().optional(),
      read: z.boolean().optional(),
      /** ISO instant, or null to un-snooze. Bounded to a year out: a five-year snooze is a delete
       *  wearing a friendlier label, and the row should not silently outlive the work. */
      snoozeUntil: z.string().datetime().nullable().optional(),
      /**
       * Every row the entry on screen stands for. The queue collapses repeats of one notice into a
       * single entry (see inbox.service.ts's rollUpInbox), so "mark done" has to reach all of them
       * or the other 488 would reappear the moment the list refreshed.
       *
       * Safe to take from the client because the update is still filtered on the owner: an id
       * belonging to somebody else matches nothing. The only thing a caller can do with a bad id is
       * change nothing. Bounded so one request cannot ask for an unbounded IN clause.
       */
      ids: z.array(z.string().min(1).max(64)).max(500).optional()
    })
    .strict()
});

inboxRouter.patch("/:id", validate(patchSchema), async (req, res) => {
  const body = req.body as z.infer<typeof patchSchema>["body"];
  const data: Record<string, unknown> = {};
  if (body.handled !== undefined) data.handledAt = body.handled ? new Date() : null;
  if (body.read !== undefined) data.readAt = body.read ? new Date() : null;
  // Done implies seen, exactly as "Clear all" (handle-all) and snoozing already treat it. Marking an
  // unread row done used to leave it unread, so the brief kept counting a notification the bell had
  // stopped showing. An explicit `read` in the same request still wins.
  else if (body.handled === true) data.readAt = new Date();
  if (body.snoozeUntil !== undefined) {
    if (body.snoozeUntil === null) data.snoozedUntil = null;
    else {
      const until = new Date(body.snoozeUntil);
      const maxima = new Date(Date.now() + 365 * 86_400_000);
      if (until > maxima) data.snoozedUntil = maxima;
      else data.snoozedUntil = until;
      // Snoozing implies having seen it. Leaving it unread would make the bell keep insisting
      // about something the person has explicitly deferred.
      if (until > new Date()) data.readAt = data.readAt ?? new Date();
    }
  }

  // updateMany + the owner filter: a guessed id belonging to somebody else matches zero rows.
  // The path id stays the entry's own row, so a caller that knows nothing about grouping still works.
  const ids = body.ids?.length ? body.ids : [String(req.params.id)];
  const result = await prisma.notification.updateMany({ where: { id: { in: ids }, userId: req.user!.id }, data });
  if (result.count === 0) {
    res.status(404).json({ message: "Notification not found." });
    return;
  }
  res.json(await inboxCounts(req.user!.id));
});

/** Clears the whole visible queue. Marks handled, never deletes: the row is the record that the
 *  person was told, and a support question a month later is answered by it. */
inboxRouter.post("/handle-all", async (req, res) => {
  const now = new Date();
  await prisma.notification.updateMany({
    where: {
      userId: req.user!.id,
      handledAt: null,
      OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }]
    },
    data: { handledAt: now, readAt: now }
  });
  res.json(await inboxCounts(req.user!.id));
});
