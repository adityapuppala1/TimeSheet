/** Investigations: who in the code may touch them, what the seals hold, and that nothing is open yet. */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUDDY_DEFAULT_SETTINGS, BUDDY_NOT_READY, BUDDY_PLAN_LATER, buddyInvestigationSchema, buddyInvestigationDecisionSchema, PLAN_TIER_LIMITS, tierLockReason } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { templates } from "../../src/services/mail-templates.js";
import { skipsAuditBcc } from "../../src/services/notify.service.js";
import { BuddyKey, openInvestigationKey, openInvestigationText, openReportKey, sealInvestigationKey, sealInvestigationText, sealReportKey } from "../../src/utils/buddy-crypto.js";

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).map((f) => f.split(path.sep).join("/"));
const read = (file: string) => readFileSync(path.join(SRC, file), "utf8");
const FOLDER = "services/buddy/investigations/";
const inFolder = (file: string) => file.startsWith(FOLDER);

describe("the folder", () => {
  /** Reading somebody else's chats has one door. A file that needs something of this folder is added here on purpose, with the reason. */
  const MAY = {
    "controllers/buddy-investigations.controller.ts": ["ask", "decide", "read", "view"],
    // Records only: lapsing, notices, the audit log, retention, export and erase. Never read.ts.
    "services/buddy/dashboard/watch.ts": ["upkeep"],
    "services/buddy/reports/open-in.ts": ["upkeep"],
    "services/buddy/retention.ts": ["upkeep"],
    "services/buddy/subject-record.ts": ["upkeep"],
    "services/buddy/settings.ts": ["approvers", "proposals"],
    // Another super admin confirms who was proposed as an approver.
    "controllers/buddy.controller.ts": ["proposals"],
    // Tells the approvers when somebody changes how others sign in.
    "services/sign-in-changes.ts": ["approvers"]
  };
  it("is used by nobody else, whether by a plain or a dynamic import", () => {
    const users = files
      .filter((f) => !inFolder(f))
      .flatMap((f) => {
        const parts = [...read(f).matchAll(/["'`][^"'`\n]*investigations\/(\w+)\.js["'`]/g)].map((m) => m[1]);
        return parts.length > 0 ? [[f, parts.sort()]] : [];
      });
    expect(Object.fromEntries(users)).toEqual(MAY);
  });
  it("only the reading part opens a message, nothing makes an access to a chat, and nothing is written in one", () => {
    for (const file of files.filter(inFolder)) {
      const text = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
      if (!file.endsWith("/read.ts")) expect(text, file).not.toMatch(/openMessage|buddyMessage\b|filesOf|openPiece/);
      expect(text, file).not.toMatch(/openChat\b|lockChat|BuddyAccess\b|accessOf/);
      expect(text, file).not.toMatch(/events\.js|buddy(?:Message|Chat|ChatMember|Reaction|File|Draft|Event)\.(?:create|update|delete|upsert)/);
    }
  });
  it("only log.ts writes to the log, and nobody changes or removes an entry", () => {
    const writes = /buddyInvestigationEvent\.(?:create|update|upsert|delete)|(?:INTO|UPDATE|FROM)\s+\\?`BuddyInvestigationEvent/gi;
    expect(files.filter((f) => read(f).match(writes))).toEqual([`${FOLDER}log.ts`]);
    expect(read(`${FOLDER}log.ts`).match(writes)).toHaveLength(1);
    // An entry goes only with the whole request, when its time is over.
    expect(files.filter((f) => /buddyInvestigation\.delete/.test(read(f)))).toEqual([`${FOLDER}upkeep.ts`]);
  }, 60_000);
  it("every chat it opens is asked for whether the server may read it", () => {
    for (const name of ["ask", "read"]) expect(read(`${FOLDER}${name}.ts`)).toContain("serverMayRead(chat)");
  });
  it("no line in the server's log can hold a text, a name or a word that was sent", () => {
    const lines = files.filter(inFolder).flatMap((file) => [...read(file).matchAll(/console\.\w+\(.*/g)].map(([line]) => line.trim()));
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) expect(line).toMatch(/errorCodeOf\(error\)\}`\);$/);
  });
});

describe("its key and seals", () => {
  const ref = { orgId: "org-1", investigationId: randomUUID() };
  const key = BuddyKey.random();
  const workspace = { version: 1, key: BuddyKey.random() } as unknown as Parameters<typeof sealInvestigationKey>[2];
  it("a text opens only in its own request and place", () => {
    const sealed = sealInvestigationText("The reason", ref, "details", key);
    expect(openInvestigationText(sealed, ref, "details", key)).toBe("The reason");
    for (const [other, item] of [[{ ...ref, investigationId: randomUUID() }, "details"], [{ ...ref, orgId: "org-2" }, "details"], [ref, "closing"]] as const) expect(() => openInvestigationText(sealed, other, item, key)).toThrow();
  });
  it("a report's key never opens an investigation, nor the other way round", () => {
    const report = { orgId: ref.orgId, reportId: ref.investigationId };
    const [mine, reports] = [sealInvestigationKey(key, ref, workspace), sealReportKey(key, report, workspace)];
    expect(openInvestigationText(sealInvestigationText("x", ref, "a", key), ref, "a", openInvestigationKey(mine, ref, workspace))).toBe("x");
    expect(() => openInvestigationKey(reports, ref, workspace)).toThrow();
    expect(() => openReportKey(mine, report, workspace)).toThrow();
  });
});

it("is released, off until a workspace switches it on, and in the Enterprise plan only", () => {
  expect(BUDDY_DEFAULT_SETTINGS).toMatchObject({ investigationsEnabled: false, investigationApproverIds: [] });
  expect(BUDDY_NOT_READY.investigationsEnabled).toBeUndefined();
  expect(BUDDY_PLAN_LATER.map((p) => p.key)).not.toContain("investigations");
  const tiers = ["STARTER", "TEAM", "ENTERPRISE"] as const;
  expect(tiers.map((tier) => PLAN_TIER_LIMITS[tier].buddyInvestigationsEnabled)).toEqual([false, false, true]);
  // Starter can never have Buddy Chat. The others may have it by an exception.
  expect(tiers.map((tier) => tierLockReason(tier, "buddy.investigations") !== null)).toEqual([true, false, false]);
});

describe("what is sent", () => {
  const base = { title: "Case", reason: "A complaint came in today.", chats: [{ kind: "DIRECT", personIds: ["a", "b"] }], from: "2027-01-01", to: "2027-01-31" };
  const ok = (over: object) => buddyInvestigationSchema.safeParse({ ...base, ...over }).success;
  it("has one to five different chats, at most 92 days and at most 14 days of access", () => {
    expect(buddyInvestigationSchema.parse(base).days).toBe(14);
    expect([ok({ to: "2027-04-02" }), ok({ to: "2027-04-03" })]).toEqual([true, false]);
    const groups = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "GROUP", name: `G${i}`, personId: "a" }));
    expect([ok({ chats: groups(5) }), ok({ chats: groups(6) }), ok({ chats: [] })]).toEqual([true, false, false]);
    for (const over of [{ chats: [base.chats[0], { kind: "DIRECT", personIds: ["b", "a"] }] }, { chats: [{ kind: "DIRECT", personIds: ["a", "a"] }] }, { from: "2027-02-30" }, { days: 0 }, { days: 1.5 }, { days: 15 }, { reason: " ".repeat(30) }, { allChatsOf: "a" }]) expect(ok(over), JSON.stringify(over)).toBe(false);
  });
  it("needs a reason for a refusal", () => {
    const scopeHash = "a".repeat(64);
    expect(["REFUSED", "APPROVED"].map((decision) => buddyInvestigationDecisionSchema.safeParse({ decision, scopeHash }).success)).toEqual([false, true]);
  });
});

it("the mail goes to nobody else, leads to the page, and is escaped", () => {
  expect(skipsAuditBcc("buddy.investigation")).toBe(true);
  const mail = templates.buddyInvestigation({ title: "T", text: "<b>x</b>" });
  expect(mail).toMatch(/tab=investigations/);
  expect(mail).not.toContain("<b>x</b>");
});
