/**
 * The process log names an email by its email log row, template and Message-ID: never by an address, a subject, a name or the SMTP
 * server's reply, which usually repeats the recipient. Candidates have no account here and must not appear in the log.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { runInTenant } from "../helpers/tenant-context.js";

const smtp = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ verify: () => Promise.resolve(true), sendMail: smtp.send, close: () => undefined }) } }));

const { sendMail } = await import("../../src/services/mail.service.js");

const { drainMailQueue } = await import("../../src/workers/mail-queue.worker.js");

const TO = "priya@mail.test";
const update = vi.fn();
const deleteMany = vi.fn();
let logged: string[] = [];
let run = 0;

const send = (template = "hr.candidate_message") => {
  const client = {
    globalMailSettings: { findUnique: vi.fn().mockResolvedValue({ id: "global", host: "smtp.acme.test", port: 587, secure: false, user: "u", password: null, fromAddress: "support@acme.test" }) },
    globalNotificationSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    emailLog: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "log-1", ...data })), update, deleteMany },
    user: { findMany: vi.fn().mockResolvedValue([]) }
  } as unknown as PrismaClient;
  const message = { to: TO, cc: ["cc@mail.test"], subject: "Priya Nair, about your application", html: "<p>Hi Priya</p>", template, skipBcc: true };
  return runInTenant(client, () => sendMail(message), `org-mail-log-${++run}`);
};
const refusal = (responseCode: number) => Object.assign(new Error(`${responseCode} 5.1.1 <${TO}>: recipient refused`), { code: "EENVELOPE", responseCode });
const lines = () => logged.filter((l) => l.startsWith("[mail]") && l.includes("log-1"));

beforeEach(() => {
  logged = [];
  update.mockReset().mockResolvedValue({});
  deleteMany.mockReset().mockResolvedValue({ count: 1 });
  smtp.send.mockReset();
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
});
afterEach(() => {
  expect(logged.join("\n")).not.toMatch(/@mail\.test|Priya/);
  vi.restoreAllMocks();
});

describe("the mail log lines", () => {
  it("sent: the row, the template and the Message-ID", async () => {
    smtp.send.mockResolvedValue({ messageId: "<m-1@acme.test>", response: `250 OK <${TO}>` });
    expect((await send()).status).toBe("SENT");
    expect(lines()).toEqual(["[mail] SENT on attempt 1 (emailLogId=log-1, template=hr.candidate_message, messageId=<m-1@acme.test>)"]);
  });

  it("given up: the code only, with the server's words on the row", async () => {
    smtp.send.mockRejectedValue(refusal(550));
    expect((await send()).status).toBe("FAILED");
    expect(lines()).toEqual(["[mail] GAVE UP after 1 attempt(s), permanent failure (emailLogId=log-1, template=hr.candidate_message): EENVELOPE 550"]);
    expect(update.mock.calls[0][0].data.errorMessage).toContain(TO);
  });

  it("a private notice leaves no line, sent, given up or deferred: a line would say that one went out, and when", async () => {
    smtp.send.mockResolvedValueOnce({ messageId: "<m-1@acme.test>", response: "250 OK" }).mockRejectedValueOnce(refusal(550)).mockRejectedValueOnce(refusal(451));
    expect([(await send("hr.help_update")).status, (await send("hr.help_update")).status, (await send("hr.help_update")).status]).toEqual(["SENT", "FAILED", "QUEUED"]);
    // Nor a row, except while it waits for another try.
    expect(deleteMany).toHaveBeenCalledTimes(2);
    expect(update.mock.calls.map(([q]) => q.data.status)).toEqual(["QUEUED"]);
    expect(logged.filter((l) => !l.includes("SMTP transport ready"))).toEqual([]);
  });

  it("the queue's counts leave a private notice out", async () => {
    const row = { id: "log-1", to: TO, subject: "S", attempts: 1, metadata: {}, payload: { html: "x" } };
    const client = {
      globalMailSettings: { findUnique: vi.fn().mockResolvedValue({ id: "global", host: "smtp.acme.test", port: 587, secure: false, user: "u", password: null, fromAddress: "support@acme.test" }) },
      emailLog: { findMany: vi.fn().mockResolvedValue([{ ...row, template: "hr.help_update" }, { ...row, template: "hr.help_update", payload: null }, { ...row, template: "welcome" }]), update, updateMany: async () => ({ count: 1 }), deleteMany }
    } as unknown as PrismaClient;
    smtp.send.mockResolvedValue({ messageId: "<m-1@acme.test>", response: "250 OK" });
    expect(await runInTenant(client, () => drainMailQueue(), `org-mail-log-${++run}`)).toEqual({ attempted: 1, sent: 1, deferred: 0, failed: 0 });
    expect(smtp.send).toHaveBeenCalledTimes(2);
  });

  it("deferred: the code and when it is tried again", async () => {
    smtp.send.mockRejectedValue(refusal(451));
    expect((await send()).status).toBe("QUEUED");
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatch(/^\[mail\] deferred, attempt 1\/5, retrying \S+ \(emailLogId=log-1, template=hr\.candidate_message\): EENVELOPE 451$/);
  });
});
