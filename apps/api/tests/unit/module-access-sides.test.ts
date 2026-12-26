/** One route, two sides: the services that tell them apart by the caller's switches ("Roles & access"). */
import { HR_DEFAULT_HELPDESK_SETTINGS } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { deskCasesWhere, worksOnCategory } from "../../src/services/hr-helpdesk/access.js";
import { helps, manages, reads } from "../../src/services/hr-exit-work/access.js";
import { hrManages, hrReads } from "../../src/services/hr-joining/shared.js";
import { seesRecords, seesRounds, seesTeamPay } from "../../src/services/hr-pay/access.js";
import { relationTo } from "../../src/services/hr-performance/records.js";

const actor = (permissions: string[], ...deniedModules: string[]) => ({ id: "me", name: "Ada", role: "HR_ADMIN", permissions, deniedModules }) as never;
const HR = ["hr:view", "hr:manage", "hr:config", "hr:pay"];
const off = expect.objectContaining({ code: "MODULE_OFF_FOR_ROLE" });

describe("a performance entry", () => {
  const mine = { userId: "me", reviewerId: "boss" };
  const team = { userId: "bo", reviewerId: "me" };
  it("is closed to the person without My goals and reviews, HR rights or not", () => {
    expect(relationTo(actor([]), mine)).toMatchObject({ self: true });
    for (const held of [[], HR]) expect(() => relationTo(actor(held, "performance.mine"), mine)).toThrow(off);
    expect(relationTo(actor([], "performance.mine"), team)).toMatchObject({ reviewer: true });
  });
  it("is closed to a reviewer without Team reviews, and leaves HR only HR's side", () => {
    expect(relationTo(actor([]), team)).toMatchObject({ reviewer: true });
    expect(() => relationTo(actor([], "performance.team"), team)).toThrow(off);
    expect(relationTo(actor(HR, "performance.team"), team)).toEqual({ self: false, reviewer: false, config: true, view: true });
  });
});

describe("HR's side of shared routes", () => {
  it("needs its own switch, whatever permission keys are held", () => {
    expect([reads(actor(HR)), manages(actor(HR)), helps(actor(HR))]).toEqual([true, true, true]);
    expect([reads(actor(HR, "exits.manage")), manages(actor(HR, "exits.manage")), helps(actor(HR, "exits.manage"))]).toEqual([false, false, true]);
    expect(helps(actor(HR, "exits.work"))).toBe(false);
    expect([hrReads(actor(HR)), hrManages(actor(HR))]).toEqual([true, true]);
    expect([hrReads(actor(HR, "onboarding.joiners")), hrManages(actor(HR, "onboarding.joiners"))]).toEqual([false, false]);
  });
  it("tells pay records, rounds and a manager's team apart", () => {
    const settings = { staffIds: ["me"], managersSeePay: true } as never;
    const sees = (...gone: string[]) => [seesRecords(actor(HR, ...gone), settings), seesRounds(actor(HR, ...gone), settings), seesTeamPay(actor(HR, ...gone), settings)];
    expect(sees()).toEqual([true, true, true]);
    expect(sees("pay.records")).toEqual([false, true, true]);
    expect(sees("pay.reviews")).toEqual([true, false, true]);
    expect(sees("pay.team")).toEqual([true, true, false]);
  });
  it("gives nobody a desk without HR cases, a named handler included", () => {
    const category = { ownerId: "me", handlerIds: ["me"] };
    expect(worksOnCategory(actor(HR), category)).toBe(true);
    expect(worksOnCategory(actor(HR, "helpdesk.desk"), category)).toBe(false);
    expect(deskCasesWhere(actor(HR, "helpdesk.desk"), HR_DEFAULT_HELPDESK_SETTINGS)).toEqual({ id: { in: [] } });
  });
});
