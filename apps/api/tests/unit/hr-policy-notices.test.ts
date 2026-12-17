/**
 * HRMS phase 3b (plan 3b Task 5; D6, D16): services/hr-policy-library/policy-notices.ts, the in-app notice
 * sent after a policy version or a privacy notice version is published, against the in-memory tenant of
 * tests/helpers/hr-change-world.ts through the REAL tenant context and the REAL notify.service
 * (dispatchInAppToMany). The mailer is mocked: the dev box sends REAL email, and this category must never
 * reach it anyway (in-app only).
 *
 * Invented people and titles only.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addHrUser, emptyHrWorld, hrWorldClient, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const mail = vi.hoisted(() => ({ sent: 0 }));
vi.mock("../../src/services/mail.service.js", () => ({
  sendMail: vi.fn(async () => {
    mail.sent += 1;
    return { ok: true, status: "SENT" };
  })
}));

const { noticeHrPolicyPublished, HR_POLICY_NOTICE_BATCH, HR_POLICY_NOTICE_LINK } = await import("../../src/services/hr-policy-library/policy-notices.js");

const ORG = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b10";
const SITE_A = "5a000000-0000-4000-8000-00000000000a";
const SITE_B = "5a000000-0000-4000-8000-00000000000b";
const TITLE = "Test secret merger policy";

let world: HrChangeWorld;
let client: Record<string, any>;
let logged: string[];

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

/** A policy row with one published version, written straight into the world. */
function addPolicy(over: Record<string, unknown> = {}): string {
  const id = randomUUID();
  const versionId = randomUUID();
  world.hrCompanyPolicy.push({
    id,
    kind: "POLICY",
    singletonKey: null,
    title: TITLE,
    description: null,
    scopeEmploymentTypes: null,
    scopeSiteIds: null,
    currentVersionId: versionId,
    archivedAt: null,
    createdById: "hana",
    updatedById: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over
  });
  world.hrCompanyPolicyVersion.push({ id: versionId, policyId: id, number: 1, documentId: null, body: null, changeNote: null, publishedById: "hana", publishedAt: new Date() });
  return id;
}

const recipients = () => world.notification.map((n) => n.userId).sort();

beforeEach(() => {
  mail.sent = 0;
  world = emptyHrWorld();
  seedHrRoles(world);
  ({ client } = hrWorldClient(world));
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test", siteId: SITE_A });
  addHrUser(world, { id: "eve", role: "EMPLOYEE", name: "Eve Test", siteId: SITE_B });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "bot", role: "EMPLOYEE", name: "Agent Test", siteId: SITE_A, isAgent: true });
  addHrUser(world, { id: "left", role: "EMPLOYEE", name: "Left Test", siteId: SITE_A, status: "INACTIVE" });
  addHrUser(world, { id: "gone", role: "EMPLOYEE", name: "Gone Test", siteId: SITE_A, deletedAt: new Date() });
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("noticeHrPolicyPublished", () => {
  it("sends one in-app notice per active in-scope person, fixed copy, no policy title, category hr.policy_published, no email", async () => {
    const id = addPolicy({ scopeSiteIds: [SITE_A] });
    await run(() => noticeHrPolicyPublished(id));
    // Only asha is an active human at site A: not the agent, the leaver, the deleted user, eve (site B) or hana (no site).
    expect(recipients()).toEqual(["asha"]);
    expect(world.notification[0]).toMatchObject({
      category: "hr.policy_published",
      title: "A company policy needs your acceptance",
      body: "HR published a policy for you to read and accept. Open My HR profile > Policies.",
      link: "/app/profile/hr?tab=policies"
    });
    expect(HR_POLICY_NOTICE_LINK).toBe("/app/profile/hr?tab=policies");
    expect(logged).toContain(`[hr-policy-notice] ${id}: sent 1`);

    // The privacy notice: every active human, its own copy.
    world.notification.length = 0;
    const noticeId = addPolicy({ kind: "PRIVACY_NOTICE", singletonKey: "PRIVACY_NOTICE", title: "HR privacy notice", scopeSiteIds: [SITE_B] });
    await run(() => noticeHrPolicyPublished(noticeId));
    expect(recipients()).toEqual(["asha", "eve", "hana"]);
    for (const n of world.notification) {
      expect(n).toMatchObject({
        category: "hr.policy_published",
        title: "HR's privacy notice has changed",
        body: "Read how your HR data is used and confirm you've seen it. Open My HR profile > Policies.",
        link: "/app/profile/hr?tab=policies"
      });
    }

    // An archived policy, one with no version and an unknown id ask nobody: nothing is sent.
    world.notification.length = 0;
    await run(() => noticeHrPolicyPublished(addPolicy({ archivedAt: new Date() })));
    await run(() => noticeHrPolicyPublished(addPolicy({ currentVersionId: null })));
    await run(() => noticeHrPolicyPublished(randomUUID()));
    expect(world.notification).toEqual([]);

    // No email leg, and never the title anywhere.
    await new Promise((resolve) => setImmediate(resolve));
    expect(mail.sent).toBe(0);
    expect(JSON.stringify([world.notification, logged])).not.toContain("merger");
  });

  it("a dispatch failure for one person is logged by policy id and code and the rest still get theirs", async () => {
    // More people than one batch, so the failure of the first batch leaves the second to be sent.
    for (let i = 0; i < HR_POLICY_NOTICE_BATCH + 5; i += 1) addHrUser(world, { id: `p${String(i).padStart(4, "0")}`, role: "EMPLOYEE", name: `Person ${i} Test` });
    const audience = world.user.filter((u) => u.status === "ACTIVE" && !u.deletedAt && !u.isAgent).length;
    const id = addPolicy();
    const createMany = client.notification.createMany;
    let callsMade = 0;
    client.notification.createMany = async (args: unknown) => {
      callsMade += 1;
      if (callsMade === 1) throw Object.assign(new Error(`connection lost for ${TITLE}`), { code: "P1017" });
      return createMany(args);
    };
    await expect(run(() => noticeHrPolicyPublished(id))).resolves.toBeUndefined();
    expect(callsMade).toBe(2);
    expect(world.notification).toHaveLength(audience - HR_POLICY_NOTICE_BATCH);
    expect(logged).toContain(`[hr-policy-notice] ${id}: a batch failed: P1017`);
    expect(logged).toContain(`[hr-policy-notice] ${id}: sent ${audience - HR_POLICY_NOTICE_BATCH}`);
    expect(logged.join("\n")).not.toContain("merger");

    // A failure before any send (the policy read) is logged the same way and never thrown.
    client.hrCompanyPolicy.findUnique = async () => {
      throw Object.assign(new Error("read failed"), { code: "P2024" });
    };
    await expect(run(() => noticeHrPolicyPublished(id))).resolves.toBeUndefined();
    expect(logged).toContain(`[hr-policy-notice] ${id}: failed: P2024`);
  });
});
