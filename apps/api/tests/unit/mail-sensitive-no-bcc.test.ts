/**
 * A credential-bearing message (`SendArgs.sensitive`, or a body `looksSensitive` catches) never goes
 * to the super-admin audit BCC.
 *
 * The audit BCC (`bccSuperAdminOnAllEmails`) copies every outbound message to every super admin. For a
 * password-reset link, a join-approval or HR-grant set-password link, or a workspace-finder code, that
 * copy IS the credential: whoever receives it can use the link before its owner does. The HR re-key
 * (user.controller.ts#rekeyNewHrHolder) exists so nobody in the granting chain knows the new HR
 * holder's password; BCCing its link to the super admins would undo exactly that. Ordinary mail keeps
 * the BCC the workspace configured.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { runInTenant } from "../helpers/tenant-context.js";

const hoisted = vi.hoisted(() => ({ sent: [] as Array<Record<string, unknown>> }));

vi.mock("nodemailer", () => ({
  default: {
    createTransport: () => ({
      verify: () => Promise.resolve(true),
      sendMail: (msg: Record<string, unknown>) => {
        hoisted.sent.push(msg);
        return Promise.resolve({ messageId: "<generated@x>", response: "250 OK" });
      },
      close: () => undefined
    })
  }
}));

const { sendMail } = await import("../../src/services/mail.service.js");

let client: PrismaClient;

beforeEach(() => {
  hoisted.sent.length = 0;
  client = {
    globalMailSettings: {
      findUnique: vi.fn().mockResolvedValue({ id: "global", host: "smtp.acme.test", port: 587, secure: false, user: "u", password: null, fromAddress: "support@acme.test" })
    },
    globalNotificationSettings: { findUnique: vi.fn().mockResolvedValue({ id: "global", bccSuperAdminOnAllEmails: true, emailRoleMutes: null }) },
    emailLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "log-1", ...data })),
      update: vi.fn().mockResolvedValue({}),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 })
    },
    user: { findMany: vi.fn().mockResolvedValue([{ email: "founder@acme.test" }, { email: "sa2@acme.test" }]) }
  } as unknown as PrismaClient;
});

const send = (args: { html: string; sensitive?: boolean; template?: string }, org: string) =>
  runInTenant(client, () => sendMail({ to: "new.hr@acme.test", subject: "s", template: "reset", ...args }), `${org}-${Date.now()}`);

const bccOf = (msg: Record<string, unknown> | undefined) => {
  const bcc = msg?.bcc;
  return Array.isArray(bcc) ? bcc : bcc ? [bcc] : [];
};

describe("the super-admin audit BCC", () => {
  it("copies ordinary mail to the super admins when the workspace turned it on", async () => {
    await send({ html: "<p>Your timesheet was approved.</p>" }, "org-plain");
    expect(bccOf(hoisted.sent[0])).toEqual(["founder@acme.test", "sa2@acme.test"]);
  });

  it("never copies the notice that private reports share with ordinary cases, whoever sends it", async () => {
    await send({ html: "<p>You have an update.</p>", template: "hr.help_update" }, "org-private");
    expect(bccOf(hoisted.sent[0])).toEqual([]);
  });

  it("never copies a message marked sensitive", async () => {
    await send({ html: "<p>Choose a password: <a href='https://acme.test/set'>link</a></p>", sensitive: true }, "org-sensitive");
    expect(hoisted.sent).toHaveLength(1);
    expect(bccOf(hoisted.sent[0])).toEqual([]);
    const row = vi.mocked(client.emailLog.create).mock.calls[0][0] as { data: { metadata: { bcc: string[] } } };
    expect(row.data.metadata.bcc).toEqual([]);
  });

  it("never copies a body that carries a reset token, even when the caller forgot the flag", async () => {
    await send({ html: "<a href='https://acme.test/reset-password?token=abcdefghijklmnopqrstu'>Reset</a>" }, "org-sniffed");
    expect(bccOf(hoisted.sent[0])).toEqual([]);
  });
});
