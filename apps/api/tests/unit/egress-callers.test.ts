/** The features that only send something and don't read the answer: they let go of it, and none waits for ever. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const alertRow = { id: "global", webhookUrl: "http://localhost/alert", encryptedWebhookSecret: null };
const backupOrg = { id: "o", slug: "acme", name: "Acme", planTier: "ENTERPRISE", database: { databaseName: "not a name" }, backupPolicy: { alertOnFailure: true, encryptedAlertWebhook: "http://localhost/backup", destination: { id: "d", name: "S3" } } };
vi.mock("../../src/utils/encryption.js", () => ({ decryptSecret: (value: string) => value, encryptSecret: (value: string) => value }));
vi.mock("../../src/config/control-prisma.js", () => ({
  controlPrisma: {
    platformAlertSettings: { findUnique: async () => alertRow, update: async () => alertRow },
    organization: { findUnique: async () => backupOrg },
    planTierLimit: { findUnique: async () => null },
    backupRun: { create: async () => ({ id: "r" }), update: async () => ({ id: "r" }) },
    orgBackupPolicy: { update: async () => ({}) }
  }
}));

const { attemptWebhookDelivery } = await import("../../src/services/webhook-dispatch.service.js");
const { sendChatReply } = await import("../../src/services/chat-outbound.service.js");
const { deliverAlertWebhook } = await import("../../src/services/platform-alerts.service.js");
const { runBackup } = await import("../../src/services/backup.service.js");

const cancelled = vi.fn();
const signals: unknown[] = [];
let status = 200;
beforeEach(() => {
  cancelled.mockClear();
  signals.length = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (String(url).includes("login.microsoftonline.com")) return Response.json({ access_token: "t" });
    signals.push(init.signal);
    return new Response(new ReadableStream({ cancel: cancelled }), { status });
  });
});

const teams = { platform: "MICROSOFT_TEAMS", channelId: "c", replyContext: { serviceUrl: "https://smba.trafficmanager.net/teams" } };
const senders: Array<[string, () => Promise<unknown>]> = [
  ["a webhook", () => attemptWebhookDelivery("http://localhost/hook", "s", "ticket.created", "{}")],
  ["a platform alert", () => deliverAlertWebhook({ a: 1 })],
  ["a Google Chat message", () => sendChatReply({ googleChatWebhookUrl: "http://localhost/chat" } as never, { platform: "GOOGLE_CHAT" } as never, "hello")],
  ["a Teams message", () => sendChatReply({ teamsAppId: "a", encryptedTeamsAppPassword: "p" } as never, teams as never, "hello")],
  ["the alert of a failed backup", () => runBackup("o", { kind: "MANUAL", actorLabel: "x" })]
];

describe.each([200, 500])("with status %i", (answered) => {
  it.each(senders)("%s lets go of the answer and has a time limit", async (_name, sendIt) => {
    status = answered;
    await sendIt().catch(() => undefined);
    expect(signals).toEqual([expect.any(AbortSignal)]);
    expect(cancelled).toHaveBeenCalledTimes(1);
  });
});
