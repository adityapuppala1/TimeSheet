/**
 * The S2 checker rule (services/hr-change/eligibility.ts), pure: who may decide an HR change
 * request. Held roles (UserRole), never the active role; the maker and the subject never; a super
 * admin only as the single-HR fallback, and only while the setting is on (plan 1b Review Focus 1, 3).
 */
import { describe, expect, it } from "vitest";
import { checkerVerdict, type CheckerFacts } from "../../src/services/hr-change/eligibility.js";

const APPROVE_ROLES = ["SUPER_ADMIN", "HR_ADMIN"] as const;

function facts(over: Partial<CheckerFacts> = {}): CheckerFacts {
  return {
    actorId: "checker",
    actorHeldRoles: ["HR_ADMIN"],
    makerId: "maker",
    subjectUserId: "subject",
    approveRoleNames: APPROVE_ROLES,
    otherCheckerCount: 0,
    fallbackOn: false,
    ...over
  };
}

function refusal(f: CheckerFacts): string {
  const verdict = checkerVerdict(f);
  if (verdict.ok) throw new Error("expected a refusal");
  return verdict.code;
}

describe("checkerVerdict (S2)", () => {
  it("refuses the maker, even one who also holds SUPER_ADMIN and HR_ADMIN (Review Focus 3)", () => {
    for (const fallbackOn of [true, false]) {
      const verdict = checkerVerdict(facts({ actorId: "maker", actorHeldRoles: ["SUPER_ADMIN", "HR_ADMIN"], fallbackOn }));
      expect(verdict).toEqual({ ok: false, code: "HR_SELF_MAKER", message: "You made this request, so someone else must decide it." });
    }
  });

  it("refuses the subject, whatever roles they hold", () => {
    for (const held of [["HR_ADMIN"], ["SUPER_ADMIN"], ["SUPER_ADMIN", "HR_ADMIN"], ["EMPLOYEE"]]) {
      const verdict = checkerVerdict(facts({ actorId: "subject", actorHeldRoles: held, fallbackOn: true }));
      expect(verdict).toEqual({ ok: false, code: "HR_SELF_SUBJECT", message: "This change is about you, so someone else must decide it." });
    }
  });

  it("accepts a holder of HR_ADMIN whose active role is something else (held roles, S2)", () => {
    // The facts carry HELD roles only: an EMPLOYEE-active account holding HR_ADMIN is a checker.
    expect(checkerVerdict(facts({ actorHeldRoles: ["EMPLOYEE", "HR_ADMIN"] }))).toEqual({ ok: true, viaFallback: false });
    // A regular checker is never "via fallback", even if they also hold SUPER_ADMIN and others exist.
    expect(checkerVerdict(facts({ actorHeldRoles: ["SUPER_ADMIN", "HR_ADMIN"], otherCheckerCount: 3 }))).toEqual({ ok: true, viaFallback: false });
  });

  it("refuses a super admin while fallback is off, naming the setting", () => {
    const verdict = checkerVerdict(facts({ actorHeldRoles: ["SUPER_ADMIN"], fallbackOn: false, otherCheckerCount: 0 }));
    expect(verdict).toEqual({
      ok: false,
      code: "HR_FALLBACK_OFF",
      message: 'A super admin can decide HR changes only when "Let a super admin approve" is on in HR settings.'
    });
  });

  it("refuses a super admin when another HR admin exists, and accepts with viaFallback once none does (Review Focus 1)", () => {
    const blocked = checkerVerdict(facts({ actorHeldRoles: ["SUPER_ADMIN"], fallbackOn: true, otherCheckerCount: 1 }));
    expect(blocked).toEqual({ ok: false, code: "HR_FALLBACK_NOT_NEEDED", message: "An HR admin can decide this, so a super admin can't." });
    expect(checkerVerdict(facts({ actorHeldRoles: ["SUPER_ADMIN"], fallbackOn: true, otherCheckerCount: 0 }))).toEqual({ ok: true, viaFallback: true });
  });

  it("refuses ADMIN, HR, MANAGER: HR_NOT_CHECKER", () => {
    for (const held of [["ADMIN"], ["HR"], ["MANAGER"], ["TEAM_LEAD", "EMPLOYEE"], []]) {
      expect(checkerVerdict(facts({ actorHeldRoles: held, fallbackOn: true }))).toEqual({ ok: false, code: "HR_NOT_CHECKER", message: "You can't decide HR changes." });
    }
  });

  it("checks maker before subject before role, so the first refusal is the most specific", () => {
    // Maker AND subject (an HR admin who asked to change their own record): maker wins.
    expect(refusal(facts({ actorId: "me", makerId: "me", subjectUserId: "me", actorHeldRoles: ["HR"] }))).toBe("HR_SELF_MAKER");
    // Subject without an approve role: subject wins over HR_NOT_CHECKER.
    expect(refusal(facts({ actorId: "subject", actorHeldRoles: ["EMPLOYEE"] }))).toBe("HR_SELF_SUBJECT");
    // Fallback off AND others exist: the setting is named first.
    expect(refusal(facts({ actorHeldRoles: ["SUPER_ADMIN"], fallbackOn: false, otherCheckerCount: 2 }))).toBe("HR_FALLBACK_OFF");
  });

  it("refuses a super admin through the fallback when SUPER_ADMIN is not granted hr:approve (N1)", () => {
    const f = facts({ actorHeldRoles: ["SUPER_ADMIN"], approveRoleNames: ["HR_ADMIN"], fallbackOn: true, otherCheckerCount: 0 });
    expect(checkerVerdict(f)).toEqual({ ok: false, code: "HR_NOT_CHECKER", message: "You can't decide HR changes." });
  });

  it("compares ids the way the database does (case-insensitively), so a re-cased id is still the maker or the subject (B1)", () => {
    expect(refusal(facts({ actorId: "MAKER", makerId: "maker" }))).toBe("HR_SELF_MAKER");
    expect(refusal(facts({ actorId: "Subject", subjectUserId: "subject", fallbackOn: true }))).toBe("HR_SELF_SUBJECT");
  });

  it("reads the approve roles from the facts, not from a fixed list", () => {
    // A role granted hr:approve later counts; HR_ADMIN without the grant does not.
    expect(checkerVerdict(facts({ actorHeldRoles: ["HR"], approveRoleNames: ["SUPER_ADMIN", "HR"] }))).toEqual({ ok: true, viaFallback: false });
    expect(refusal(facts({ actorHeldRoles: ["HR_ADMIN"], approveRoleNames: ["SUPER_ADMIN"] }))).toBe("HR_NOT_CHECKER");
  });
});
