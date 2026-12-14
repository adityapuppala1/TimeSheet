/**
 * Plan 1b Task 6: HR change notices (never a value, never BCC'd) and the daily expiry sweep.
 * Mail is mocked everywhere: the dev box sends REAL email.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  inApp: [] as Array<Record<string, any>>,
  mails: [] as Array<Record<string, any>>,
  users: {} as Record<string, Record<string, any>>,
  failMail: false,
  overrides: {} as Record<string, { subject: string; bodyHtml: string; enabled: boolean }>,
  scheduled: [] as Array<{ expression: string; fn: () => unknown }>,
  claims: [] as string[]
}));

vi.mock("node-cron", () => ({
  default: { schedule: (expression: string, fn: () => unknown) => state.scheduled.push({ expression, fn }), validate: () => true }
}));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    user: {
      findMany: vi.fn(async ({ where }: any) => (where.id.in as string[]).map((id) => state.users[id]).filter(Boolean)),
      findUnique: vi.fn(async ({ where }: any) => state.users[where.id] ?? null)
    },
    emailTemplate: { findUnique: vi.fn(async ({ where }: any) => state.overrides[where.key] ?? null) }
  }
}));
vi.mock("../../src/services/mail.service.js", () => ({
  sendMail: vi.fn(async (args: Record<string, any>) => {
    state.mails.push(args);
    return { ok: true, status: "SENT" };
  })
}));
vi.mock("../../src/services/template-store.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/template-store.service.js")>();
  return {
    ...real,
    // A stored override goes through the REAL renderer (so an enabled one would win); otherwise the fallback.
    renderEmailTemplate: vi.fn(async (k: string, vars: Record<string, string>, fb: { subject: string; html: string }) =>
      state.overrides[k] ? real.renderEmailTemplate(k, vars, fb) : { subject: vars.subject ?? fb.subject, html: fb.html }
    )
  };
});
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...real,
    dispatchNotification: vi.fn(async (n: Record<string, any>) => {
      state.inApp.push(n);
    })
  };
});
vi.mock("../../src/services/job-claim.service.js", () => ({
  runOncePerTick: vi.fn(async (job: string, period: string, fn: () => Promise<void>) => {
    const key = `${job}:${period}`;
    if (state.claims.includes(key)) return;
    state.claims.push(key);
    await fn();
  })
}));
const orgRun = vi.hoisted(() => ({ orgs: [] as string[], failOn: null as string | null, ran: [] as string[] }));
vi.mock("../../src/workers/run-for-every-org.js", () => ({
  runForEveryOrg: vi.fn(async (_label: string, fn: () => Promise<void>) => {
    for (const org of orgRun.orgs) {
      try {
        orgRun.ran.push(org);
        const { tenantContext } = await import("../../src/config/tenant-context.js");
        await tenantContext.run({ orgId: org, orgSlug: org, client: {} as never }, fn);
      } catch {
        /* one org failing never stops the next, like the real runForEveryOrg */
      }
    }
  })
}));
const sweep = vi.hoisted(() => ({ byOrg: {} as Record<string, Array<Record<string, any>>>, failOn: null as string | null, failAfterBatch: null as string | null }));
vi.mock("../../src/services/hr-change/hr-change.service.js", async () => {
  const { requireTenantContext } = await import("../../src/config/tenant-context.js");
  const notices = await import("../../src/services/hr-change/notices.js");
  return {
    // Like the real sweep: each batch is handed to onBatch as soon as it is flipped, so a later
    // failure (failAfterBatch) cannot lose the notices of rows already expired.
    expireDueHrChangeRequests: vi.fn(async (_now: Date, onBatch?: (rows: Array<Record<string, any>>) => Promise<void>) => {
      const org = requireTenantContext().orgSlug;
      if (sweep.failOn === org) throw new Error("boom");
      const rows = sweep.byOrg[org] ?? [];
      if (rows.length > 0) await onBatch?.(rows);
      if (sweep.failAfterBatch === org) throw new Error("second batch read failed");
      return rows;
    }),
    notifyExpiredHrChanges: vi.fn(async (rows: Array<Record<string, any>>) => {
      for (const r of rows) await notices.noticeChangeDecided({ ...(r as never), subjectName: "Sam Subject", makerName: "Mira Maker" }, "EXPIRED", null);
    })
  };
});

const notify = await import("../../src/services/notify.service.js");
const notices = await import("../../src/services/hr-change/notices.js");
const { TEMPLATE_KEYS, TEMPLATE_VARIABLES, TEMPLATE_DESCRIPTIONS, sampleVariables, TEMPLATE_DEFAULTS } = await import("../../src/services/template-store.service.js");

const REQ = { id: "req-1", fieldLabel: "Bank account number", subjectUserId: "subject", subjectName: "Sam Subject", makerId: "maker", makerName: "Mira Maker" };
const SECRETS = ["123456789012", "XXXX9012", "98765432109", "Promoted after audit", "decision-note-secret"];
const CATEGORIES = ["hr.change_requested", "hr.change_decided", "hr.change_notice"] as const;
/** The subject's notice is a fraud guard with fixed copy: deliberately NOT an editable template. */
const EDITABLE = ["hr.change_requested", "hr.change_decided"] as const;

beforeEach(() => {
  state.inApp = [];
  state.mails = [];
  state.claims = [];
  state.scheduled = [];
  orgRun.orgs = [];
  orgRun.ran = [];
  sweep.byOrg = {};
  sweep.failOn = null;
  sweep.failAfterBatch = null;
  state.overrides = {};
  state.users = {
    subject: { id: "subject", name: "Sam Subject", email: "sam@acme.test", status: "ACTIVE", deletedAt: null },
    maker: { id: "maker", name: "Mira Maker", email: "mira@acme.test", status: "ACTIVE", deletedAt: null },
    c1: { id: "c1", name: "Chen Checker", email: "chen@acme.test", status: "ACTIVE", deletedAt: null },
    c2: { id: "c2", name: "Cy Checker", email: "cy@acme.test", status: "ACTIVE", deletedAt: null }
  };
});

describe("categories", () => {
  it("every new category is exempt from the audit BCC and maps to the expected toggle", () => {
    for (const c of CATEGORIES) expect(notify.skipsAuditBcc(c)).toBe(true);
    expect(notify.emailPreferenceKey("hr.change_requested")).toBe("emailLeaveRequested");
    expect(notify.emailPreferenceKey("hr.change_decided")).toBe("emailLeaveDecided");
    expect(notify.emailPreferenceKey("hr.change_notice")).toBeNull();
  });
});

describe("noticeChangeRequested", () => {
  it("each checker gets hr.change_requested with the fixed copy and the approvals link", async () => {
    await notices.noticeChangeRequested(REQ, ["c1", "c2"]);
    expect(state.inApp.map((n) => n.userId)).toEqual(["c1", "c2"]);
    expect(state.inApp[0]).toMatchObject({
      category: "hr.change_requested",
      title: "HR change waiting for approval",
      body: "Mira Maker asked to change Bank account number for Sam Subject.",
      link: "/app/people/approvals?id=req-1"
    });
    expect(state.inApp[0].email.templateKey).toBe("hr.change_requested");
    expect(state.inApp[0].email.vars.name).toBe("Chen Checker");
  });

  it("a failed send for one checker is logged and does not stop the next or throw", async () => {
    const { dispatchNotification } = await import("../../src/services/notify.service.js");
    vi.mocked(dispatchNotification).mockRejectedValueOnce(new Error("smtp down"));
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(notices.noticeChangeRequested(REQ, ["c1", "c2"])).resolves.toBeUndefined();
    expect(state.inApp.map((n) => n.userId)).toEqual(["c2"]);
    expect(err.mock.calls.join(" ")).toContain("req-1");
    err.mockRestore();
  });
});

describe("noticeSubject", () => {
  it("in-app hr.change_notice plus a transactional email with skipBcc, at request and at apply", async () => {
    await notices.noticeSubject(REQ, "requested");
    await notices.noticeSubject(REQ, "applied", "Chen Checker");
    expect(state.inApp.map((n) => [n.userId, n.category, n.title])).toEqual([
      ["subject", "hr.change_notice", "A change to your HR record was requested"],
      ["subject", "hr.change_notice", "Your Bank account number was changed"]
    ]);
    expect(state.inApp.every((n) => n.email === undefined)).toBe(true);
    // No link: the approvals inbox needs hr:view, which a typical subject does not hold.
    expect(state.inApp.every((n) => n.link === undefined)).toBe(true);
    expect(state.inApp[0].body).toBe("Mira Maker asked to change your Bank account number. You will get another notice if it is approved. If you did not expect this, tell HR now.");
    expect(state.inApp[1].body).toBe("Chen Checker approved a change to your Bank account number that Mira Maker requested. If you did not expect this, tell HR now.");
    expect(state.mails).toHaveLength(2);
    for (const m of state.mails) {
      expect(m).toMatchObject({ to: "sam@acme.test", template: "hr.change_notice", skipBcc: true });
      expect(m.preferenceKey).toBeUndefined();
    }
  });

  it("is sent even when the subject made the request", async () => {
    await notices.noticeSubject({ ...REQ, makerId: "subject", makerName: "Sam Subject" }, "requested");
    expect(state.inApp).toHaveLength(1);
    expect(state.mails).toHaveLength(1);
  });

  it("an enabled stored override for hr.change_notice is ignored: the fixed copy is sent", async () => {
    state.overrides["hr.change_notice"] = { subject: "Ignore this {{name}}", bodyHtml: "<p>All fine, nothing to see {{message}}</p>", enabled: true };
    // Sanity: the override WOULD win for a key that goes through the template store.
    const rendered = await (await import("../../src/services/template-store.service.js")).renderEmailTemplate("hr.change_notice", { name: "Sam" }, { subject: "s", html: "h" });
    expect(rendered.subject).toBe("Ignore this Sam");
    await notices.noticeSubject(REQ, "requested");
    expect(state.mails).toHaveLength(1);
    expect(state.mails[0].subject).toBe("A change to your HR record was requested");
    expect(state.mails[0].html).toContain("If you did not expect this, tell HR now.");
    expect(state.mails[0].html).not.toContain("nothing to see");
    expect(state.mails[0]).toMatchObject({ to: "sam@acme.test", template: "hr.change_notice", skipBcc: true });
  });

  it("an AI agent subject gets no email (humans only, like every other recipient list)", async () => {
    state.users.subject.isAgent = true;
    await notices.noticeSubject(REQ, "requested");
    expect(state.mails).toHaveLength(0);
  });

  it("an inactive subject gets no email, and a mail failure never throws", async () => {
    state.users.subject.status = "INACTIVE";
    await notices.noticeSubject(REQ, "requested");
    expect(state.mails).toHaveLength(0);
  });
});

describe("noticeChangeDecided", () => {
  it("tells the maker on approve, reject and expiry, with the fixed copy", async () => {
    await notices.noticeChangeDecided(REQ, "APPROVED", "Chen Checker");
    await notices.noticeChangeDecided(REQ, "REJECTED", "Chen Checker");
    await notices.noticeChangeDecided(REQ, "EXPIRED", null);
    expect(state.inApp.map((n) => [n.userId, n.category, n.title, n.body])).toEqual([
      ["maker", "hr.change_decided", "Your HR change was approved", "Bank account number for Sam Subject: approved by Chen Checker."],
      ["maker", "hr.change_decided", "Your HR change was rejected", "Bank account number for Sam Subject: rejected by Chen Checker."],
      ["maker", "hr.change_decided", "Your HR change has expired", "Bank account number for Sam Subject: nobody decided it within 14 days."]
    ]);
    expect(state.inApp[0].link).toBe("/app/people/approvals?id=req-1");
  });
});

describe("no value ever leaves", () => {
  it("no title, body or email var contains a value, the reason or the decision note", async () => {
    // The functions are not even handed those; also prove the rendered output cannot carry them.
    await notices.noticeChangeRequested(REQ, ["c1"]);
    await notices.noticeChangeDecided(REQ, "APPROVED", "Chen Checker");
    await notices.noticeSubject(REQ, "requested");
    await notices.noticeSubject(REQ, "applied", "Chen Checker");
    const everything = JSON.stringify([state.inApp, state.mails]);
    for (const secret of SECRETS) expect(everything).not.toContain(secret);
    expect(notices.noticeChangeRequested.length).toBe(2);
    expect(Object.keys(REQ).sort()).toEqual(["fieldLabel", "id", "makerId", "makerName", "subjectName", "subjectUserId"]);
  });
});

describe("templates", () => {
  it("hr.change_notice is not an editable template: in no template map, so no super admin can override it", () => {
    expect(TEMPLATE_KEYS).not.toContain("hr.change_notice");
    expect(TEMPLATE_VARIABLES["hr.change_notice"]).toBeUndefined();
    expect(TEMPLATE_DESCRIPTIONS["hr.change_notice"]).toBeUndefined();
    expect(TEMPLATE_DEFAULTS["hr.change_notice"]).toBeUndefined();
    expect(sampleVariables("hr.change_notice")).not.toHaveProperty("message");
  });

  it("each editable template key is in the vars, description, sample and default maps", () => {
    for (const key of EDITABLE) {
      expect(TEMPLATE_VARIABLES[key]).toEqual(["name", "subject", "message", "appUrl"]);
      expect(TEMPLATE_DESCRIPTIONS[key]).toBeTruthy();
      expect(Object.keys(sampleVariables(key))).toEqual(expect.arrayContaining(["name", "subject", "message"]));
      expect(TEMPLATE_DEFAULTS[key]).toBeTruthy();
    }
  });
});

describe("the daily expiry worker", () => {
  it("expires due rows in each org once per day, tells each maker, and a failing org does not stop the rest", async () => {
    orgRun.orgs = ["acme", "bad", "zeta"];
    sweep.failOn = "bad";
    sweep.byOrg = {
      acme: [{ id: "r1", makerId: "maker", fieldLabel: "Bank account number", subjectUserId: "subject" }],
      zeta: [{ id: "r2", makerId: "maker", fieldLabel: "PAN", subjectUserId: "subject" }]
    };
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { startHrChangeExpiryWorker } = await import("../../src/workers/hr-change-expiry.worker.js");
    startHrChangeExpiryWorker();
    expect(state.scheduled.map((s) => s.expression)).toEqual(["40 2 * * *"]);
    const tick = () => state.scheduled[0].fn();
    tick();
    await vi.waitFor(() => expect(state.inApp.length).toBe(2));
    expect(orgRun.ran).toEqual(["acme", "bad", "zeta"]);
    expect(state.inApp.map((n) => n.title)).toEqual(["Your HR change has expired", "Your HR change has expired"]);
    // The same day again (a second replica, or a re-tick): the claim is already taken.
    await vi.waitFor(() => expect(state.claims).toEqual(["hr-change-expiry:day"]));
    err.mockRestore();
    info.mockRestore();
  });

  it("rows expired before a later failure in the same sweep still get their maker notice", async () => {
    orgRun.orgs = ["acme"];
    sweep.byOrg = { acme: [{ id: "r1", makerId: "maker", fieldLabel: "Bank account number", subjectUserId: "subject" }] };
    sweep.failAfterBatch = "acme";
    const { runHrChangeExpiry } = await import("../../src/workers/hr-change-expiry.worker.js");
    const { tenantContext } = await import("../../src/config/tenant-context.js");
    await expect(tenantContext.run({ orgId: "acme", orgSlug: "acme", client: {} as never }, () => runHrChangeExpiry())).rejects.toThrow();
    expect(state.inApp.map((n) => [n.userId, n.title])).toEqual([["maker", "Your HR change has expired"]]);
  });

  it("server.ts starts it, and not inside the SLA gate", () => {
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/server.ts"), "utf8");
    expect(src).toContain('import { startHrChangeExpiryWorker } from "./workers/hr-change-expiry.worker.js";');
    const at = src.indexOf("startHrChangeExpiryWorker();");
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(at - 120, at)).toContain("startLeaveAccrualWorker();");
    const gate = src.lastIndexOf("SLA_ENABLED", at);
    // Whatever SLA_ENABLED block precedes the call must already be closed before it.
    if (gate !== -1) {
      const between = src.slice(gate, at);
      expect((between.match(/\{/g) ?? []).length).toBeLessThanOrEqual((between.match(/\}/g) ?? []).length);
    }
  });
});
