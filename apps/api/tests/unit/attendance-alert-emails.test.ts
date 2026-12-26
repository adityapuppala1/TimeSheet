/**
 * Email for the four attendance alerts that began in-app only: the punch-out reminder
 * (`reminder.punch_out`), the automatic punch-out notice (`attendance.auto_punch_out`), the next-day
 * unexplained-day nudge (`attendance.unexplained_day`) and the weekly unexplained-days digest
 * (`attendance.unexplained_digest`). They ride the EXISTING pipeline, so this pins:
 *
 *   - registration everywhere an admin looks: the settings key (Email channels row), the category ->
 *     column map, the template registry, the seed, the analytics card, and a migration that inserts
 *     exactly the seeded templates with the schema's defaults;
 *   - every gate, through the REAL dispatchNotification: the category toggle, the role matrix, an
 *     inactive recipient; and no super-admin audit BCC;
 *   - content: subject, the link on the tenant's own host (HTML and plain text), nothing sensitive;
 *   - the punch-out sweep end to end: claim first, one email however often it runs, and a failed send
 *     that leaves the bell row and the sweep alone.
 *
 * The SMTP layer (mail.service.ts#sendMail) is mocked throughout: nothing here can send real mail.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PrismaClient } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notificationPreferenceKeys } from "@timesheet/shared";
import { runInTenant } from "../helpers/tenant-context.js";

const HOST = "https://acme.timesphere.test";

vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn().mockResolvedValue({ ok: true, status: "SENT" }) }));
vi.mock("../../src/services/workspace-directory.service.js", () => ({ tenantBaseUrl: () => "https://acme.timesphere.test" }));
vi.mock("../../src/config/env.js", () => ({ serverTimezone: "UTC", env: { APP_BASE_URL: "http://localhost:5173" } }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  isPlanningCapabilityAllowed: async () => true,
  getPlanningEntitlements: async () => ({ attendanceEnabled: true })
}));
vi.mock("../../src/services/attendance-punch.service.js", () => ({ isAttendanceOn: async () => true }));
vi.mock("../../src/services/planning.service.js", () => ({
  getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 })
}));
vi.mock("../../src/services/audit.service.js", () => ({ audit: async () => undefined }));

const { sendMail } = await import("../../src/services/mail.service.js");
const notify = await import("../../src/services/notify.service.js");
const { TEMPLATE_KEYS, TEMPLATE_DEFAULTS } = await import("../../src/services/template-store.service.js");
const { resolveLogTemplate } = await import("../../src/services/email-analytics.service.js");
const { SEED_TEMPLATES } = await import("../../prisma/email-templates-seed.js");
const { templates, unexplainedDigestRows } = await import("../../src/services/mail-templates.js");
const punchOut = await import("../../src/services/attendance-punch-out.service.js");

const CASES = [
  { category: "reminder.punch_out", field: "emailPunchOutReminder", seedDefault: false },
  { category: "attendance.auto_punch_out", field: "emailAutoPunchOut", seedDefault: true },
  { category: "attendance.unexplained_day", field: "emailUnexplainedDayNudge", seedDefault: false },
  { category: "attendance.unexplained_digest", field: "emailUnexplainedDayDigest", seedDefault: false }
] as const;

const MIGRATION = "20261210240000_attendance_alert_emails";
const migrationSql = readFileSync(fileURLToPath(new URL(`../../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url)), "utf8");
const schema = readFileSync(fileURLToPath(new URL("../../prisma/schema.prisma", import.meta.url)), "utf8");

/** The SQL literal that follows `marker`, unescaped (the house parity helper's shape). */
function literalAfter(sql: string, marker: string, from = 0): { value: string; end: number } {
  const start = sql.indexOf("'", sql.indexOf(marker, from) + marker.length) + 1;
  let end = start;
  for (;;) {
    if (sql[end] === "'" && sql[end + 1] === "'") end += 2;
    else if (sql[end] === "'") break;
    else end += 1;
  }
  return { value: sql.slice(start, end).replaceAll("''", "'"), end: end + 1 };
}

/* ================================ registration ================================ */

describe("the four alerts are registered everywhere an admin looks", () => {
  it.each(CASES)("$category has its own Email channels key, settings column and template", ({ category, field }) => {
    expect(notificationPreferenceKeys).toContain(field);
    expect(notify.emailPreferenceKey(category)).toBe(field);
    expect(TEMPLATE_KEYS).toContain(category);
    expect(SEED_TEMPLATES[category]?.bodyHtml).toContain("{{appUrl}}/app/attendance");
    // Spelled like the category, so the delivery analytics card maps its EmailLog rows by identity.
    expect(resolveLogTemplate(category)).toEqual({ cards: [category], isTest: false });
  });

  it("each has a distinct toggle, not one shared with another category", () => {
    expect(new Set(CASES.map((c) => c.field)).size).toBe(4);
  });

  it.each(CASES)("$category never goes to the super-admin audit BCC; the comparable punch-in reminder is unchanged", ({ category }) => {
    expect(notify.skipsAuditBcc(category)).toBe(true);
    expect(notify.skipsAuditBcc("reminder.punch_in")).toBe(false);
  });

  it.each(CASES)("the migration inserts exactly the seeded $category template", ({ category }) => {
    const subject = literalAfter(migrationSql, `'${category}'`);
    expect(subject.value).toBe(SEED_TEMPLATES[category].subject);
    expect(literalAfter(migrationSql, ",", subject.end - 1).value).toBe(SEED_TEMPLATES[category].bodyHtml);
    const escapedKey = category.replace(".", "\\.");
    expect(migrationSql).toMatch(new RegExp(String.raw`INSERT IGNORE INTO \`EmailTemplate\`[^;]*'${escapedKey}'`));
  });

  it.each(CASES)("$field is added with its original default here and ships ON in the schema (20261211140000 flips upgrades: fresh install = upgrade)", ({ field, seedDefault }) => {
    expect(migrationSql).toContain(`ADD COLUMN \`${field}\` BOOLEAN NOT NULL DEFAULT ${seedDefault}`);
    expect(schema).toMatch(new RegExp(String.raw`\b${field}\s+Boolean @default\(true\)`));
  });

  it("the migration is guarded and rerunnable", () => {
    expect(migrationSql).toContain("@rerunnable");
    expect(migrationSql.match(/information_schema\.COLUMNS/g)).toHaveLength(4);
    expect(migrationSql.match(/INSERT IGNORE INTO `EmailTemplate`/g)).toHaveLength(4);
  });
});

/* ================================ the real dispatch path ================================ */

type Person = { id: string; email: string; status: string; deletedAt: null; name: string; managerId: string | null; timezone: string | null; role: { name: string }; userRoles: Array<{ role: { name: string } }> };

const h = {
  mail: {} as Record<string, unknown>,
  attendance: {} as Record<string, unknown>,
  users: [] as Person[],
  records: [] as Array<Record<string, any>>,
  notifications: [] as Array<{ userId: string; category: string; title: string; body: string; link?: string }>,
  emailTemplates: new Map<string, { subject: string; bodyHtml: string; enabled: boolean }>()
};

function matches(row: Record<string, any>, where: Record<string, any>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    const value = row[key];
    if (cond === null) {
      if (value != null) return false;
    } else if (cond instanceof Date) {
      if (!(value instanceof Date) || value.getTime() !== cond.getTime()) return false;
    } else if (typeof cond === "object") {
      if ("not" in cond && value === cond.not) return false;
      if ("gte" in cond && (value as Date).getTime() < cond.gte.getTime()) return false;
    } else if (value !== cond) return false;
  }
  return true;
}

const client = {
  user: { findUnique: async ({ where }: any) => h.users.find((u) => u.id === where.id) ?? null },
  notification: { create: async ({ data }: any) => h.notifications.push(data) },
  globalNotificationSettings: { upsert: async () => ({ id: "global", emailRoleMutes: null, bccSuperAdminOnAllEmails: true, ...h.mail }), findUnique: async () => h.mail },
  emailTemplate: { findUnique: async ({ where }: any) => h.emailTemplates.get(where.key) ?? null },
  globalAttendanceSettings: { upsert: async () => h.attendance, findUnique: async () => h.attendance },
  attendanceRecord: {
    findMany: async ({ where }: any) =>
      h.records.filter((r) => matches(r, where)).map((r) => ({ ...r, user: h.users.find((u) => u.id === r.userId)! })),
    updateMany: async ({ where, data }: any) => {
      const hits = h.records.filter((r) => matches(r, where));
      for (const r of hits) Object.assign(r, data);
      return { count: hits.length };
    }
  },
  attendanceRegularizationRequest: { findMany: async () => [] },
  attendanceRosterDay: { findMany: async () => [] },
  attendanceShiftAssignment: { findMany: async () => [] }
} as unknown as PrismaClient;

const inTenant = <T>(fn: () => Promise<T>) => runInTenant(client, fn, "org-1", "acme");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const mailCalls = () => vi.mocked(sendMail).mock.calls.map((c) => c[0] as any);

const ASHA: Person = {
  id: "asha",
  email: "asha@acme.test",
  status: "ACTIVE",
  deletedAt: null,
  name: "Asha Rao",
  managerId: "meera",
  timezone: "UTC",
  role: { name: "EMPLOYEE" },
  userRoles: []
};

function allOn() {
  return Object.fromEntries(CASES.map((c) => [c.field, true]));
}

beforeEach(() => {
  vi.mocked(sendMail).mockReset().mockResolvedValue({ ok: true, status: "SENT" } as never);
  h.mail = allOn();
  h.attendance = {
    attendanceEnabled: true,
    expectedStartMinute: 600, // workspace day 10:00-18:00 UTC
    regularizationEnabled: true,
    punchOutReminderEnabled: true,
    punchOutReminderAfterMinutes: 30,
    autoPunchOutEnabled: true,
    autoPunchOutAfterMinutes: 240
  };
  h.users = [{ ...ASHA }];
  h.records = [];
  h.notifications = [];
  h.emailTemplates = new Map();
});

/** One representative dispatch per category, built the way each sender builds it. */
function payloadFor(category: (typeof CASES)[number]["category"]) {
  const base = { userId: "asha", category, title: "t", body: "b", link: "/app/attendance" };
  switch (category) {
    case "reminder.punch_out":
      return { ...base, email: { templateKey: category, vars: { name: "Asha Rao", date: "2026-12-09", endTime: "18:00" }, fallback: { subject: "You are still punched in (2026-12-09)", html: templates.punchOutReminder({ name: "Asha Rao", date: "2026-12-09", endTime: "18:00" }) }, text: punchOut.plainText("t", "b", "/app/attendance") } };
    case "attendance.auto_punch_out": {
      const vars = { name: "Asha Rao", date: "2026-12-09", closedAt: "at your shift end (18:00)", fixHint: "Request a correction if the time is wrong.", actionLabel: "Request a correction" };
      return { ...base, email: { templateKey: category, vars, fallback: { subject: "s", html: templates.autoPunchOut(vars) }, text: punchOut.plainText("t", "b", "/app/attendance?day=2026-12-09") } };
    }
    case "attendance.unexplained_day":
      return { ...base, email: { templateKey: category, vars: { name: "Asha Rao", date: "2026-12-09" }, fallback: { subject: "Nothing recorded for 2026-12-09", html: templates.unexplainedDay({ name: "Asha Rao", date: "2026-12-09" }) }, text: "t\n\n{{appUrl}}/app/attendance?day=2026-12-09\n" } };
    case "attendance.unexplained_digest": {
      const rowsHtml = unexplainedDigestRows([{ name: "Ravi", days: 2 }]);
      const vars = { name: "Asha Rao", totalDays: 2, peopleCount: 1, windowDays: 14, rowsHtml };
      return { ...base, email: { templateKey: category, vars, fallback: { subject: "s", html: templates.unexplainedDigest(vars) }, text: "t\n\n{{appUrl}}/app/attendance/team?view=insights\n" } };
    }
  }
}

describe.each(CASES)("$category through dispatchNotification", ({ category, field }) => {
  const send = () => inTenant(() => notify.dispatchNotification(payloadFor(category) as never)).then(flush);

  it("sends when every gate is open: its own category, recipient only, no audit BCC, plain text on the tenant host", async () => {
    await send();
    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = mailCalls()[0];
    expect(mail).toMatchObject({ to: "asha@acme.test", template: category, preferenceKey: field, skipBcc: true });
    expect(mail.html).toContain(HOST);
    expect(mail.text).toContain(`${HOST}/app/attendance`);
    expect(mail.text).not.toContain("{{appUrl}}");
    expect(h.notifications).toHaveLength(1);
  });

  it("the category toggle off stops the email, never the bell", async () => {
    h.mail = { ...allOn(), [field]: false };
    await send();
    expect(sendMail).not.toHaveBeenCalled();
    expect(h.notifications).toHaveLength(1);
  });

  it("a column that is not there yet (code ahead of the migration) reads as off", async () => {
    const rest: Record<string, unknown> = allOn();
    delete rest[field];
    h.mail = rest;
    await send();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("honours the Email channels role matrix", async () => {
    h.mail = { ...allOn(), emailRoleMutes: { [field]: ["EMPLOYEE"] } };
    await send();
    expect(sendMail).not.toHaveBeenCalled();
    expect(h.notifications).toHaveLength(1);
  });

  it("an inactive recipient gets nothing", async () => {
    h.users = [{ ...ASHA, status: "DEACTIVATED" }];
    await send();
    expect(sendMail).not.toHaveBeenCalled();
    expect(h.notifications).toHaveLength(0);
  });

  it("a failing send never breaks the bell row or the caller", async () => {
    vi.mocked(sendMail).mockRejectedValue(new Error("SMTP down"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(send()).resolves.toBeUndefined();
    expect(h.notifications).toHaveLength(1);
    quiet.mockRestore();
  });

  it("an administrator's stored template is used, with the link still on the tenant host", async () => {
    const seed = SEED_TEMPLATES[category];
    h.emailTemplates.set(category, { subject: seed.subject, bodyHtml: seed.bodyHtml, enabled: true });
    await send();
    const mail = mailCalls()[0];
    expect(mail.html).toContain(`${HOST}/app/attendance`);
    expect(mail.html).not.toMatch(/\{\{\s*\w+\s*\}\}/);
    expect(mail.subject).not.toContain("{{");
  });
});

describe("content carries nothing sensitive", () => {
  it.each(CASES)("the $category default never asks for a location, a birth date or anybody's contact details", ({ category }) => {
    const variables = (TEMPLATE_DEFAULTS[category].html.match(/\{\{\s*(\w+)\s*\}\}/g) ?? []).join(" ");
    for (const word of ["lat", "lng", "latitude", "longitude", "coordinates", "birth", "dob", "email", "phone", "address", "reason"]) {
      expect(variables.toLowerCase()).not.toContain(word);
    }
  });

  it("the digest's table escapes names and shows counts only", () => {
    const html = unexplainedDigestRows([{ name: "<script>x</script>", days: 3 }]);
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toMatch(/2026-\d\d-\d\d/);
  });
});

/* ================================ the punch-out sweep, end to end ================================ */

const WORK_DATE = "2026-12-09"; // a Wednesday; Asha's workspace day ends 18:00 UTC

function openDay() {
  h.records.push({
    id: "rec-1",
    userId: "asha",
    workDate: new Date(`${WORK_DATE}T00:00:00Z`),
    punchInAt: new Date(`${WORK_DATE}T09:55:00Z`),
    punchOutAt: null,
    voidedAt: null,
    autoClosedAt: null,
    punchOutReminderAt: null,
    source: "WEB"
  });
}

describe("punch-out reminder email", () => {
  const AFTER_REMINDER = new Date(`${WORK_DATE}T18:40:00Z`);

  it("emails once, after the claim, however often the sweep runs", async () => {
    openDay();
    const first = await inTenant(() => punchOut.runPunchOutSweep(AFTER_REMINDER));
    const again = await inTenant(() => punchOut.runPunchOutSweep(new Date(`${WORK_DATE}T18:50:00Z`)));
    await flush();
    expect(first.reminded).toBe(1);
    expect(again.reminded).toBe(0);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = mailCalls()[0];
    expect(mail.subject).toBe(`You are still punched in (${WORK_DATE})`);
    expect(mail.html).toContain(`${HOST}/app/attendance`);
    expect(mail.html).toContain("18:00");
    expect(mail.skipBcc).toBe(true);
    expect(h.records[0].punchOutReminderAt).toBeInstanceOf(Date);
  });

  it("two workers at the same moment send one email", async () => {
    openDay();
    await Promise.all([inTenant(() => punchOut.runPunchOutSweep(AFTER_REMINDER)), inTenant(() => punchOut.runPunchOutSweep(AFTER_REMINDER))]);
    await flush();
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(h.notifications).toHaveLength(1);
  });

  it("off by default in a workspace: the bell still rings, the inbox stays quiet", async () => {
    h.mail = { ...allOn(), emailPunchOutReminder: false };
    openDay();
    await inTenant(() => punchOut.runPunchOutSweep(AFTER_REMINDER));
    await flush();
    expect(h.notifications.map((n) => n.category)).toEqual(["reminder.punch_out"]);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("the attendance switch off means no bell and no email", async () => {
    h.attendance.punchOutReminderEnabled = false;
    h.attendance.autoPunchOutEnabled = false;
    openDay();
    await inTenant(() => punchOut.runPunchOutSweep(AFTER_REMINDER));
    await flush();
    expect(h.notifications).toHaveLength(0);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("a failed send leaves the claim, the bell row and the count intact", async () => {
    vi.mocked(sendMail).mockRejectedValue(new Error("SMTP down"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    openDay();
    const result = await inTenant(() => punchOut.runPunchOutSweep(AFTER_REMINDER));
    await flush();
    expect(result.reminded).toBe(1);
    expect(h.notifications).toHaveLength(1);
    // And a later sweep does not retry it as a second reminder.
    vi.mocked(sendMail).mockResolvedValue({ ok: true, status: "SENT" } as never);
    await inTenant(() => punchOut.runPunchOutSweep(new Date(`${WORK_DATE}T19:00:00Z`)));
    await flush();
    expect(h.notifications).toHaveLength(1);
    quiet.mockRestore();
  });
});

describe("automatic punch-out email", () => {
  const AFTER_CLOSE = new Date(`${WORK_DATE}T22:10:00Z`);

  it("emails once with a correction button for that day on the tenant host", async () => {
    openDay();
    const first = await inTenant(() => punchOut.runPunchOutSweep(AFTER_CLOSE));
    const again = await inTenant(() => punchOut.runPunchOutSweep(new Date(`${WORK_DATE}T22:20:00Z`)));
    await flush();
    expect(first.closed).toBe(1);
    expect(again.closed).toBe(0);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = mailCalls()[0];
    expect(mail.template).toBe("attendance.auto_punch_out");
    expect(mail.subject).toBe(`Your punch-out for ${WORK_DATE} was closed automatically`);
    expect(mail.html).toContain(`${HOST}/app/attendance?day=${WORK_DATE}`);
    expect(mail.html).toContain("Request a correction");
    expect(mail.text).toContain(`${HOST}/app/attendance?day=${WORK_DATE}`);
    expect(mail.skipBcc).toBe(true);
  });

  it("points to My attendance, not a correction, when corrections are off", async () => {
    h.attendance.regularizationEnabled = false;
    openDay();
    await inTenant(() => punchOut.runPunchOutSweep(AFTER_CLOSE));
    await flush();
    expect(mailCalls()[0].html).toContain("Open My attendance");
    expect(mailCalls()[0].html).toContain("Ask your manager");
  });

  it("the toggle off keeps the notice in the bell only", async () => {
    h.mail = { ...allOn(), emailAutoPunchOut: false };
    openDay();
    await inTenant(() => punchOut.runPunchOutSweep(AFTER_CLOSE));
    await flush();
    expect(h.notifications.map((n) => n.category)).toEqual(["attendance.auto_punch_out"]);
    expect(sendMail).not.toHaveBeenCalled();
  });
});
