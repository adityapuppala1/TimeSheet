/**
 * HRMS phase 3a (plan 3a Task 6, D16): the one notice of the HR documents feature. The subject is told
 * a document of theirs was checked or not accepted, with FIXED copy: never the document type, the
 * reject reason or a file name (any of them can say "medical" or carry an ID number). Category
 * hr.document_decided: BCC-exempt by its `hr.` prefix, the leave-decided toggle, an editable template.
 * Mail is mocked: the dev box sends REAL email.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  inApp: [] as Array<Record<string, any>>,
  users: {} as Record<string, Record<string, any>>,
  failDispatch: false,
  failRead: false
}));

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }: any) => {
        if (state.failRead) throw Object.assign(new Error("read failed for sam@acme.test"), { code: "P1001" });
        return state.users[where.id] ?? null;
      })
    }
  }
}));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/notify.service.js")>();
  return {
    ...real,
    dispatchNotification: vi.fn(async (n: Record<string, any>) => {
      if (state.failDispatch) throw Object.assign(new Error("smtp down for sam@acme.test"), { code: "ECONNREFUSED" });
      state.inApp.push(n);
    })
  };
});

const notify = await import("../../src/services/notify.service.js");
const { noticeHrDocumentDecided } = await import("../../src/services/hr-documents/document-notices.js");
const { TEMPLATE_KEYS, TEMPLATE_VARIABLES, TEMPLATE_DESCRIPTIONS, TEMPLATE_DEFAULTS, sampleVariables } = await import("../../src/services/template-store.service.js");

const DOC = "d0c00000-0000-4000-8000-000000000001";
/** What must never reach a notice: a type name, a reject reason, an uploader's file name, an ID number. */
const SECRETS = ["Test fitness certificate", "PAN card", "MEDICAL", "unmasked digits", "PAN_ABCDE1234F", "ABCDE1234F", ".pdf"];

let logged: string[];

beforeEach(() => {
  state.inApp = [];
  state.failDispatch = false;
  state.failRead = false;
  state.users = {
    sam: { id: "sam", name: "Sam Subject", email: "sam@acme.test", status: "ACTIVE", deletedAt: null, isAgent: false },
    gone: { id: "gone", name: "Gone Test", email: "gone@acme.test", status: "INACTIVE", deletedAt: null, isAgent: false },
    removed: { id: "removed", name: "Removed Test", email: "removed@acme.test", status: "ACTIVE", deletedAt: new Date(), isAgent: false },
    bot: { id: "bot", name: "Agent Test", email: "agent@acme.test", status: "ACTIVE", deletedAt: null, isAgent: true }
  };
  logged = [];
  vi.restoreAllMocks();
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

describe("noticeHrDocumentDecided", () => {
  it("sends the fixed copy for VERIFIED and REJECTED, category hr.document_decided, link /app/profile/hr", async () => {
    await noticeHrDocumentDecided("sam", DOC, "VERIFIED");
    await noticeHrDocumentDecided("sam", DOC, "REJECTED");
    expect(state.inApp).toHaveLength(2);
    const [verified, rejected] = state.inApp;
    expect(verified).toMatchObject({
      userId: "sam",
      category: "hr.document_decided",
      title: "HR document checked",
      body: "HR checked one of your documents.",
      link: "/app/profile/hr"
    });
    expect(rejected).toMatchObject({
      userId: "sam",
      category: "hr.document_decided",
      title: "An HR document needs another look",
      body: "HR couldn't accept one of your documents. Open My HR profile > Documents to see why.",
      link: "/app/profile/hr"
    });
    for (const n of state.inApp) {
      expect(n.email.templateKey).toBe("hr.document_decided");
      expect(n.email.vars).toEqual({ name: "Sam Subject", subject: n.title, message: n.body });
      expect(n.email.fallback.subject).toBe(n.title);
      // The email button opens the person's own HR profile.
      expect(n.email.fallback.html).toMatch(/href="[^"]*\/app\/profile\/hr"/);
      // The outcome only: the metadata is kept in EmailLog, where a document id would say which
      // document a person was told about (the in-app row needs no id: its link is the fixed profile path).
      expect(n.metadata).toEqual({ outcome: n === verified ? "VERIFIED" : "REJECTED" });
      expect(JSON.stringify(n)).not.toContain(DOC);
    }
  });

  it("never includes the type name, the reason or a file name in the title, body or email vars", async () => {
    await noticeHrDocumentDecided("sam", DOC, "VERIFIED");
    await noticeHrDocumentDecided("sam", DOC, "REJECTED");
    const everything = JSON.stringify(state.inApp);
    for (const secret of SECRETS) expect(everything).not.toContain(secret);
    // The function takes no type, reason or name at all: the copy cannot carry one.
    expect(noticeHrDocumentDecided.length).toBe(3);
  });

  it("goes to an active human only: never an inactive or deleted user, never an AI agent identity", async () => {
    for (const id of ["gone", "removed", "bot", "nobody"]) await noticeHrDocumentDecided(id, DOC, "VERIFIED");
    expect(state.inApp).toEqual([]);
  });

  it("hr.document_decided is BCC-exempt by prefix and has a template-store entry with the four vars", () => {
    expect(notify.skipsAuditBcc("hr.document_decided")).toBe(true);
    expect(notify.emailPreferenceKey("hr.document_decided")).toBe("emailLeaveDecided");
    expect(TEMPLATE_KEYS).toContain("hr.document_decided");
    expect(TEMPLATE_VARIABLES["hr.document_decided"]).toEqual(["name", "subject", "message", "appUrl"]);
    expect(TEMPLATE_DESCRIPTIONS["hr.document_decided"]).toBe(
      "HR documents: the person is told one of their documents was verified or not accepted. Never the document type, the reason or a file name."
    );
    expect(TEMPLATE_DEFAULTS["hr.document_decided"].subject).toBe("{{subject}}");
    expect(TEMPLATE_DEFAULTS["hr.document_decided"].html).toMatch(/\/app\/profile\/hr/);
    const sample = sampleVariables("hr.document_decided");
    expect(Object.keys(sample).sort()).toEqual(["appUrl", "message", "name", "subject"]);
    for (const secret of SECRETS) expect(JSON.stringify(sample)).not.toContain(secret);
  });

  it("a dispatch failure is logged by document id and code and never throws", async () => {
    state.failDispatch = true;
    await expect(noticeHrDocumentDecided("sam", DOC, "REJECTED")).resolves.toBeUndefined();
    state.failDispatch = false;
    state.failRead = true;
    await expect(noticeHrDocumentDecided("sam", DOC, "VERIFIED")).resolves.toBeUndefined();
    expect(logged).toHaveLength(2);
    expect(logged[0]).toContain(DOC);
    expect(logged[0]).toContain("ECONNREFUSED");
    expect(logged[1]).toContain(DOC);
    expect(logged[1]).toContain("P1001");
    // Never the message (it can carry an address), never a name.
    const all = logged.join("\n");
    for (const leak of ["sam@acme.test", "smtp down", "read failed", "Sam Subject"]) expect(all).not.toContain(leak);
  });
});
