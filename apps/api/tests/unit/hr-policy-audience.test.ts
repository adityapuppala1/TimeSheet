/**
 * HRMS phase 3b (plan 3b Task 4; D6, D7): services/hr-policy-library/policy-audience.ts, the pure rules of
 * who a policy applies to and where one person stands against its current version, plus the one loader
 * (active humans only) against the in-memory tenant of tests/helpers/hr-change-world.ts.
 */
import { describe, expect, it } from "vitest";
import { ackStatusFor, loadAudience, policyAppliesTo, type AudiencePerson } from "../../src/services/hr-policy-library/policy-audience.js";
import { addHrUser, emptyHrWorld, hrWorldClient, seedHrRoles } from "../helpers/hr-change-world.js";

const SITE_A = "5a000000-0000-4000-8000-00000000000a";
const SITE_B = "5a000000-0000-4000-8000-00000000000b";
const person = (over: Partial<AudiencePerson> = {}): AudiencePerson => ({ id: "asha", employmentType: "FULL_TIME", siteId: SITE_A, ...over });
const policy = (scopeEmploymentTypes: unknown = null, scopeSiteIds: unknown = null) => ({ kind: "POLICY" as const, scopeEmploymentTypes, scopeSiteIds });

describe("policyAppliesTo", () => {
  it("an unscoped policy applies to everyone; a site-scoped one only to that site; a person with no site is out of a site-scoped policy", () => {
    expect(policyAppliesTo(policy(), person())).toBe(true);
    expect(policyAppliesTo(policy([], []), person({ siteId: null, employmentType: null }))).toBe(true);
    expect(policyAppliesTo(policy(null, [SITE_A]), person())).toBe(true);
    expect(policyAppliesTo(policy(null, [SITE_A]), person({ siteId: SITE_B }))).toBe(false);
    expect(policyAppliesTo(policy(null, [SITE_A]), person({ siteId: null }))).toBe(false);
    // Site ids compare case-insensitively, as the collation does.
    expect(policyAppliesTo(policy(null, [SITE_A]), person({ siteId: SITE_A.toUpperCase() }))).toBe(true);
    // Both axes must hold; an employment-type scope leaves out a person whose type was never set.
    expect(policyAppliesTo(policy(["CONTRACT"], [SITE_A]), person())).toBe(false);
    expect(policyAppliesTo(policy(["CONTRACT", "FULL_TIME"], [SITE_A]), person())).toBe(true);
    expect(policyAppliesTo(policy(["FULL_TIME"]), person({ employmentType: null }))).toBe(false);
  });

  it("the privacy notice applies to everyone regardless of scope columns", () => {
    const notice = { kind: "PRIVACY_NOTICE" as const, scopeEmploymentTypes: ["CONTRACT"], scopeSiteIds: [SITE_B] };
    expect(policyAppliesTo(notice, person())).toBe(true);
    expect(policyAppliesTo(notice, person({ siteId: null, employmentType: null }))).toBe(true);
  });
});

describe("ackStatusFor", () => {
  const at1 = new Date("2026-12-01T10:00:00Z");
  const at2 = new Date("2026-12-10T10:00:00Z");

  it("ackStatusFor: an ack of v1 with current v2 is PENDING with acknowledgedVersion 1; an ack of v2 is ACKNOWLEDGED", () => {
    expect(ackStatusFor("v2", [{ versionId: "v1", number: 1, acknowledgedAt: at1 }])).toEqual({ status: "PENDING", acknowledgedAt: null, acknowledgedVersion: 1 });
    expect(
      ackStatusFor("v2", [
        { versionId: "v1", number: 1, acknowledgedAt: at1 },
        { versionId: "V2", number: 2, acknowledgedAt: at2 }
      ])
    ).toEqual({ status: "ACKNOWLEDGED", acknowledgedAt: at2.toISOString(), acknowledgedVersion: 2 });
    expect(ackStatusFor("v1", [])).toEqual({ status: "PENDING", acknowledgedAt: null, acknowledgedVersion: null });
    // No version yet: nobody has accepted anything current.
    expect(ackStatusFor(null, [{ versionId: "v1", number: 1, acknowledgedAt: at1 }])).toEqual({ status: "PENDING", acknowledgedAt: null, acknowledgedVersion: 1 });
  });
});

describe("loadAudience", () => {
  it("returns active employees only: never a deactivated, deleted, AI agent, external or system account", async () => {
    const world = emptyHrWorld();
    seedHrRoles(world);
    addHrUser(world, { id: "asha", role: "EMPLOYEE", employmentType: "FULL_TIME", siteId: SITE_A });
    addHrUser(world, { id: "gone", role: "EMPLOYEE", status: "INACTIVE" });
    addHrUser(world, { id: "deleted", role: "EMPLOYEE", deletedAt: new Date() });
    addHrUser(world, { id: "agent", role: "EMPLOYEE", isAgent: true });
    addHrUser(world, { id: "hal", role: "HR" });
    // Intake and integration identities: ACTIVE and not flagged isAgent, but tagged SYSTEM (the "0 of 7" bug).
    addHrUser(world, { id: "chat", role: "EMPLOYEE", accountType: "SYSTEM", email: "chat-intake@system.local" });
    addHrUser(world, { id: "git", role: "EMPLOYEE", accountType: "SYSTEM", email: "git-integration@system.local" });
    addHrUser(world, { id: "auditor", role: "EMPLOYEE", accountType: "EXTERNAL" });
    const { client } = hrWorldClient(world);
    const audience = await loadAudience(client as never);
    expect(audience).toEqual([
      { id: "asha", employmentType: "FULL_TIME", siteId: SITE_A },
      { id: "hal", employmentType: null, siteId: null }
    ]);
  });
});
