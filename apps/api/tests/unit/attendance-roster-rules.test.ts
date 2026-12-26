/** The roster's pure rules (programme phase 9 D29) and the shape of its inputs. */
import { describe, expect, it } from "vitest";
import {
  rosterBoardQuerySchema,
  rosterDraftInputSchema,
  rosterSwapDecisionSchema,
  rosterWarnings,
  rosterWeekDays,
  rosterWeekStart,
  type RosterBoardDay,
  type RosterBoardPerson,
  type RosterNeed,
  type RosterShift
} from "@timesheet/shared";

const WEEK = "2026-12-28";
const DAYS = rosterWeekDays(WEEK);
const early: RosterShift = { id: "early", name: "Early", startMinute: 360, endMinute: 900, breakMinutes: 60 };
const late: RosterShift = { id: "late", name: "Late", startMinute: 840, endMinute: 1380, breakMinutes: 60 };
const night: RosterShift = { id: "night", name: "Night", startMinute: 1320, endMinute: 420, breakMinutes: 60 };
const SHIFTS = [early, late, night];

const day = (date: string, over: Partial<RosterBoardDay> = {}): RosterBoardDay => ({ date, published: null, draft: null, usual: { working: false, shift: null }, away: null, holiday: false, locked: false, ...over });
const on = (shift: RosterShift): Partial<RosterBoardDay> => ({ published: { kind: "SHIFT", shift } });
const person = (id: string, days: Record<number, Partial<RosterBoardDay>>, before: RosterShift | null = null): RosterBoardPerson => ({
  id,
  name: `Invented ${id}`,
  avatarUrl: null,
  days: DAYS.map((d, n) => day(d, days[n])),
  before
});
const codes = (people: RosterBoardPerson[], needs: RosterNeed[] = [], shifts = SHIFTS) => rosterWarnings({ people, needs, shifts, weekStart: WEEK }).map((w) => `${w.date.slice(8)} ${w.code}`);

describe("warnings", () => {
  it("says too few only for the weekday it is needed on, and does not count who is away or on a holiday", () => {
    const needs = [{ shiftId: "early", weekday: 1, people: 2 }];
    const at = (over: Partial<RosterBoardDay>) => person("b", { 0: { ...on(early), ...over } });
    const a = person("a", { 0: on(early) });
    expect(codes([a, at({})], needs)).toEqual([]);
    expect(codes([a, at({ away: "HALF" })], needs)).toEqual(["28 ON_LEAVE"]);
    expect(codes([a, at({ away: "FULL" })], needs)).toEqual(["28 TOO_FEW", "28 ON_LEAVE"]);
    expect(codes([a, at({ holiday: true })], needs)).toEqual(["28 TOO_FEW", "28 HOLIDAY"]);
    // Asked for but not approved: still counted, and no leave warning.
    expect(codes([a, at({ away: "PENDING" })], needs)).toEqual([]);
  });

  it("measures the rest over midnight and at both ends of the week", () => {
    expect(codes([person("a", { 0: on(late), 1: on(early) })])).toEqual(["29 SHORT_REST"]);
    expect(codes([person("a", { 0: on(night), 1: on(early) })])).toEqual(["29 SHORT_REST"]);
    expect(codes([person("a", { 0: on(night), 1: on(night) })])).toEqual([]);
    expect(codes([person("a", { 0: on(early) }, night)])).toEqual(["28 SHORT_REST"]);
    expect(codes([person("a", { 0: on(early) }, null)])).toEqual([]);
    // A day off between them.
    expect(codes([person("a", { 0: on(night), 2: on(early) })])).toEqual([]);
  });

  it("asks for a day off in seven, usual days included", () => {
    const all = Object.fromEntries(DAYS.map((_, n) => [n, { usual: { working: true, shift: null } }]));
    expect(codes([person("a", all)])).toEqual(["03 NO_DAY_OFF"]);
    expect(codes([person("a", { ...all, 3: { usual: { working: true, shift: null }, published: { kind: "OFF" } } })])).toEqual([]);
  });

  it("notices new shift times on days that can still change, until a draft replaces them", () => {
    const moved = SHIFTS.map((s) => (s.id === "early" ? { ...s, startMinute: 420 } : s));
    expect(codes([person("a", { 0: on(early) })], [], moved)).toEqual(["28 SHIFT_CHANGED"]);
    expect(codes([person("a", { 0: { ...on(early), locked: true } })], [], moved)).toEqual([]);
    expect(codes([person("a", { 0: { ...on(early), draft: { kind: "SHIFT", shiftId: "early" } } })], [], moved)).toEqual([]);
  });
});

describe("inputs", () => {
  it("takes Mondays and real days only", () => {
    expect(rosterWeekStart("2027-01-03")).toBe(WEEK);
    expect(rosterBoardQuerySchema.safeParse({ managerId: "m", week: WEEK }).success).toBe(true);
    for (const week of ["2026-12-29", "2026-02-30", "28-12-2026", ""]) expect(rosterBoardQuerySchema.safeParse({ managerId: "m", week }).success).toBe(false);
  });

  it("refuses a shift cell without a shift, the same cell twice, and a refusal without a reason", () => {
    const body = (cells: unknown[]) => rosterDraftInputSchema.safeParse({ managerId: "m", weekStart: WEEK, version: 0, cells }).success;
    const cell = { personId: "a", date: WEEK, kind: "SHIFT", shiftId: "early" };
    expect(body([cell])).toBe(true);
    expect(body([{ ...cell, shiftId: null }])).toBe(false);
    expect(body([cell, { ...cell, shiftId: "late" }])).toBe(false);
    expect(rosterSwapDecisionSchema.safeParse({ version: 0, approve: false, note: "" }).success).toBe(false);
  });
});
