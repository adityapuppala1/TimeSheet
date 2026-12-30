import { describe, expect, it } from "vitest";
import {
  ACCESS_CATALOGUE,
  accessChildren,
  applyExceptionChange,
  applyPlanChange,
  exceptionOf,
  exceptionNeededBy,
  NO_EXCEPTIONS,
  normalisePlanColumns,
  normalisePlanParts,
  normaliseTierDenies,
  PLAN_ACCESS_COLUMNS,
  PLAN_COLUMN_OWNER,
  PLAN_SHARED_COLUMNS,
  PLAN_TIER_LIMITS,
  PLAN_TIER_SUB_MODULE_DENIES,
  PLAN_WIDER_COLUMNS,
  planCells,
  planChangeBrings,
  planColumnsOf,
  planDifference,
  planIncludes,
  planLockReason,
  storedExceptions,
  withExceptions,
  type PlanChoice,
  type PlanExceptions,
  type PlanExceptionValue,
  type PlanTier
} from "@timesheet/shared";

const TIERS: PlanTier[] = ["STARTER", "TEAM", "ENTERPRISE"];
const tierChoice = (tier: PlanTier): PlanChoice => ({ capabilities: planColumnsOf(PLAN_TIER_LIMITS[tier] as unknown as Record<string, unknown>), denies: PLAN_TIER_SUB_MODULE_DENIES[tier] });
const everything: PlanChoice = { capabilities: Object.fromEntries(PLAN_ACCESS_COLUMNS.map((c) => [c, true])), denies: [] };
const nothing: PlanChoice = { capabilities: Object.fromEntries(PLAN_ACCESS_COLUMNS.map((c) => [c, false])), denies: [] };
const switchable = ACCESS_CATALOGUE.filter((e) => planLockReason(e.key) === null && (accessChildren(e.key).length === 0 || accessChildren(e.key).some((c) => planLockReason(c.key) === null)));
/** Everything a row needs or is needed for, the module of it included. */
const needsOf = (key: string): Set<string> => {
  const out = new Set(familyOf(key));
  for (const k of out) {
    const entry = ACCESS_CATALOGUE.find((e) => e.key === k)!;
    const owners = entry.plan.map((c) => PLAN_COLUMN_OWNER[c]).filter((o) => o && !k.startsWith(o));
    for (const need of [...entry.needs, ...owners]) for (const member of familyOf(need)) out.add(member);
  }
  return out;
};
const familyOf = (key: string) => new Set([key, ...accessChildren(key).map((c) => c.key)]);
const starts: [string, PlanChoice][] = [["all", everything], ["none", nothing], ...TIERS.map((t): [string, PlanChoice] => [t, tierChoice(t)])];

describe("the columns of the plan table", () => {
  it("covers every column the catalogue speaks of outside Administration", () => {
    const used = new Set(ACCESS_CATALOGUE.filter((e) => e.area !== "admin").flatMap((e) => e.plan));
    expect([...used].sort()).toEqual([...PLAN_ACCESS_COLUMNS].sort());
  });

  it.each(Object.entries(PLAN_COLUMN_OWNER))("%s switches exactly %s", (column, key) => {
    const users = ACCESS_CATALOGUE.filter((e) => e.plan.includes(column)).map((e) => e.key);
    const foreign = users.filter((k) => k !== key && !accessChildren(key).some((c) => c.key === k));
    // Payroll's attendance register works on Leave, Connectors as a whole on Hiring, Learning on Training, and Salary on Pay and the payroll months.
    const salary = (k: string) => k.split(".")[0] === "salary";
    const borrowers: Record<string, (k: string) => boolean> = { hrmsPayEnabled: salary, hrmsPayrollEnabled: salary, leaveManagementEnabled: (k) => k === "payroll.attendance", hrmsHiringEnabled: (k) => k.split(".")[0] === "connectors", hrmsTrainingEnabled: (k) => k.split(".")[0] === "learning" };
    expect(foreign.filter((k) => !borrowers[column]?.(k))).toEqual([]);
    if (accessChildren(key).length > 0) expect(accessChildren(key).every((c) => c.plan.includes(column))).toBe(true);
  });

  it("only shares the columns it says it shares", () => {
    for (const column of [...PLAN_SHARED_COLUMNS, ...PLAN_WIDER_COLUMNS]) expect(PLAN_COLUMN_OWNER[column]).toBeUndefined();
  });
});

describe("defaults", () => {
  it("leaves nothing out by name on a fresh install", () => {
    expect(PLAN_TIER_SUB_MODULE_DENIES).toEqual({ STARTER: [], TEAM: [], ENTERPRISE: [] });
  });
  it("Enterprise has every part, Starter keeps timesheets and tickets", () => {
    const cells = planCells(tierChoice("ENTERPRISE"));
    // Salary is off in every plan until somebody switches it on.
    expect(Object.entries(cells).filter(([k, c]) => k.split(".")[0] !== "salary" && (c.state === "off" || c.state === "partly")).map(([k]) => k)).toEqual([]);
    for (const tier of TIERS) expect(planIncludes(tierChoice(tier)).has("salary.runs"), tier).toBe(false);
    const starter = planIncludes(tierChoice("STARTER"));
    expect(starter.has("timesheets.log") && starter.has("tickets.items")).toBe(true);
    expect(starter.has("planning.timeline") || starter.has("ai.workflows")).toBe(false);
  });
});

describe("one switch", () => {
  it.each(starts)("from %s: on does what it says and brings only what it needs", (_name, start) => {
    for (const entry of switchable) {
      const before = planIncludes(start);
      const next = applyPlanChange(start, { key: entry.key, on: true });
      const now = planIncludes(next);
      const parts = accessChildren(entry.key).length > 0 ? accessChildren(entry.key).map((c) => c.key) : [entry.key];
      for (const key of parts) if (planLockReason(key) === null && key !== "payroll.attendance") expect(now.has(key), `${entry.key} -> ${key}`).toBe(true);
      if (entry.key === "payroll.attendance") expect(now.has(entry.key) && now.has("leave.requests")).toBe(true);
      const allowed = familyOf(entry.key);
      for (const key of allowed) for (const need of ACCESS_CATALOGUE.find((e) => e.key === key)!.needs) allowed.add(need);
      if (entry.key.startsWith("connectors")) accessChildren("hiring").forEach((c) => allowed.add(c.key));
      if (entry.key.startsWith("learning")) accessChildren("training").forEach((c) => allowed.add(c.key));
      if (entry.key.startsWith("salary")) accessChildren("pay").forEach((c) => allowed.add(c.key));
      if (entry.key === "payroll.attendance") accessChildren("leave").forEach((c) => allowed.add(c.key));
      // The attendance register works on Leave, so it is back when Leave is.
      if (entry.key.startsWith("leave")) allowed.add("payroll.attendance");
      const extra = [...now].filter((k) => !before.has(k) && !allowed.has(k) && planLockReason(k) === null);
      // tickets.items brings back what was only waiting for it.
      expect(extra.filter((k) => !ACCESS_CATALOGUE.find((e) => e.key === k)!.needs.some((n) => allowed.has(n))), entry.key).toEqual([]);
      expect([...before].filter((k) => !now.has(k)), entry.key).toEqual([]);
    }
  });

  it.each(starts)("from %s: off takes the row and what needs it, nothing else", (_name, start) => {
    for (const entry of switchable) {
      const before = planIncludes(start);
      const next = applyPlanChange(start, { key: entry.key, on: false });
      const now = planIncludes(next);
      for (const key of familyOf(entry.key)) expect(now.has(key), `${entry.key} -> ${key}`).toBe(false);
      const cells = planCells(next);
      const lost = [...before].filter((k) => !now.has(k) && !familyOf(entry.key).has(k));
      // A settings page goes with the last part of its module.
      expect(lost.filter((k) => cells[k].because === null && planLockReason(k) === null), entry.key).toEqual([]);
      expect([...now].filter((k) => !before.has(k))).toEqual([]);
    }
  });

  it("off and on again gives the same plan back", () => {
    for (const entry of switchable) {
      const back = applyPlanChange(applyPlanChange(everything, { key: entry.key, on: false }), { key: entry.key, on: true });
      const missing = [...planIncludes(everything)].filter((k) => !planIncludes(back).has(k));
      expect(missing, entry.key).toEqual([]);
    }
  });

  it("writes the column of a whole module, and the list for a part without one", () => {
    expect(applyPlanChange(everything, { key: "leave", on: false })).toMatchObject({ capabilities: { leaveManagementEnabled: false }, denies: [] });
    expect(applyPlanChange(everything, { key: "leave.calendar_feed", on: false })).toMatchObject({ capabilities: { leaveManagementEnabled: true }, denies: ["leave.calendar_feed"] });
  });

  it("switches a shared column off with its last user only", () => {
    const three = ["ai.agents", "ai.workflows", "planning.requirements"].reduce<PlanChoice>((c, key) => applyPlanChange(c, { key, on: false }), everything);
    expect(three.capabilities.aiPmCopilotEnabled).toBe(true);
    expect(applyPlanChange(three, { key: "planning.suggestions", on: false }).capabilities.aiPmCopilotEnabled).toBe(false);
  });

  it("never switches a wider column off, and never brings its neighbours along", () => {
    expect(applyPlanChange(everything, { key: "probation", on: false }).capabilities.hrPoliciesEnabled).toBe(true);
    const on = applyPlanChange(nothing, { key: "leave.wfh", on: true });
    expect(on.capabilities.hrPoliciesEnabled).toBe(true);
    expect(planIncludes(on).has("probation")).toBe(false);
  });

  it("leaves Administration, always-on parts and settings pages alone", () => {
    for (const key of ["users", "settings.workspace", "own.account", "leave.setup", "hr_settings", "nope"]) expect(applyPlanChange(everything, { key, on: false })).toBe(everything);
    const bare = planCells(nothing);
    expect(ACCESS_CATALOGUE.filter((e) => e.area === "always" || e.key === "users" || e.key.startsWith("settings.workspace")).every((e) => bare[e.key].state === "always_on")).toBe(true);
  });

  it("brings the settings page back with the first part of a module", () => {
    const closed = { ...everything, denies: ["helpdesk"] };
    expect(planCells(closed)["helpdesk.setup"].state).toBe("off");
    const on = applyPlanChange(closed, { key: "helpdesk.ask", on: true });
    expect(on.denies).toEqual(["helpdesk.desk"]);
    expect(planCells(on)["helpdesk.setup"].state).toBe("on");
    expect(normaliseTierDenies(["helpdesk.setup", "helpdesk.desk"])).toEqual({ denies: ["helpdesk.desk"], problems: [expect.stringContaining("settings")] });
  });

  it("names what comes along and what is only empty", () => {
    const noTickets = applyPlanChange(everything, { key: "tickets", on: false });
    expect(planChangeBrings(noTickets, { key: "planning.sprints", on: true })).toContain("tickets.items");
    expect(planCells(everything, { maxDashboards: 0 }).dashboards).toMatchObject({ state: "on", reason: expect.stringContaining("limit") });
  });

  it("says what stops, why, and what keeps working with less", () => {
    const d = planDifference(everything, applyPlanChange(everything, { key: "tickets.items", on: false }));
    expect(d.stops).toContainEqual({ key: "planning.sprints", because: "tickets.items" });
    expect(d.loses.map((l) => l.key)).toContain("changes.requests");
    expect(d.starts).toEqual([]);
  });
});

describe("one workspace's exceptions", () => {
  const set = (base: PlanChoice, made: PlanExceptions, ...answers: [string, PlanExceptionValue][]) => answers.reduce((all, [key, value]) => applyExceptionChange(base, all, key, value), made);
  const has = (base: PlanChoice, made: PlanExceptions) => planIncludes(withExceptions(base, made));
  /** Also a plan that leaves parts out by name, as an operator can make one. */
  const NAMED: PlanChoice = { ...everything, denies: ["reports", "leave.calendar_feed", "helpdesk.desk"] };
  const plans: [string, PlanChoice][] = [...starts, ["parts left out by name", NAMED]];
  const missing = (base: PlanChoice, made: PlanExceptions, wanted: Iterable<string> = planIncludes(base)) => {
    const now = has(base, made);
    return [...wanted].filter((k) => !now.has(k));
  };

  it.each(plans)("%s: on and off do what they say and bring nothing else", (_name, base) => {
    for (const entry of switchable) {
      for (const value of ["on", "off"] as const) {
        const made = set(base, NO_EXCEPTIONS, [entry.key, value]);
        const direct = applyPlanChange(base, { key: entry.key, on: value === "on" });
        expect([...has(base, made)].sort(), `${entry.key} ${value}`).toEqual([...planIncludes(direct)].sort());
        expect(exceptionOf(base, made, entry.key)).toBe(value);
        expect(made.parts).toEqual({ [entry.key]: value === "on" });
      }
    }
  });

  it.each(plans)("%s: back to the plan leaves no trace, for every row and value", (_name, base) => {
    for (const entry of switchable) {
      for (const value of ["on", "off", "tier"] as const) expect(set(base, NO_EXCEPTIONS, [entry.key, value], [entry.key, "tier"]), `${entry.key} ${value}`).toEqual(NO_EXCEPTIONS);
    }
  });

  it.each(plans)("made on %s: something given never leaves less than any other plan has alone, and it stays given", (_name, from) => {
    for (const entry of switchable) {
      const made = set(from, NO_EXCEPTIONS, [entry.key, "on"]);
      // A whole Payroll does not bring Leave, which its attendance register works on; asking for the register itself does.
      const given = [...has(from, made)].filter((k) => familyOf(entry.key).has(k) && (k !== "payroll.attendance" || entry.key === k));
      for (const [to, base] of plans) {
        expect(missing(base, made), `${entry.key} -> ${to}`).toEqual([]);
        expect(missing(base, made, given), `${entry.key} stays on ${to}`).toEqual([]);
      }
    }
  });

  it.each(plans)("made on %s: something taken away stays away on any other plan, and only that", (_name, from) => {
    for (const entry of switchable) {
      const made = set(from, NO_EXCEPTIONS, [entry.key, "off"]);
      for (const [to, base] of plans) {
        expect([...has(base, made)].sort(), `${entry.key} -> ${to}`).toEqual([...planIncludes(applyPlanChange(base, { key: entry.key, on: false }))].sort());
      }
    }
  });

  /** Rows on one column, which is where an answer could reach its neighbour, and a sample of all the others. */
  const pairs = switchable.flatMap((a, i) =>
    switchable.flatMap((b, j) => {
      const related = [...needsOf(a.key)].some((k) => familyOf(b.key).has(k)) || [...needsOf(b.key)].some((k) => familyOf(a.key).has(k));
      return !related && (a.plan.some((c) => b.plan.includes(c)) || (i * 7 + j) % 11 === 0) ? [[a.key, b.key] as const] : [];
    })
  );
  it.each(["STARTER", "ENTERPRISE"] as const)("%s: a row goes back alone, whatever another one says", (tier) => {
    const base = tierChoice(tier);
    const one = (key: string, value: PlanExceptionValue) => set(base, NO_EXCEPTIONS, [key, value]);
    const alone = new Map(switchable.flatMap((e) => (["on", "off"] as const).map((v) => [`${e.key} ${v}`, one(e.key, v)])));
    const wrong: string[] = [];
    for (const [a, b] of pairs) {
      for (const [va, vb] of [["on", "on"], ["on", "off"], ["off", "on"], ["off", "off"]] as const) {
        const both = applyExceptionChange(base, alone.get(`${a} ${va}`)!, b, vb);
        const onlyB = applyExceptionChange(base, both, a, "tier");
        if (JSON.stringify(onlyB) !== JSON.stringify(alone.get(`${b} ${vb}`))) wrong.push(`${a} ${va}, ${b} ${vb}: ${JSON.stringify(onlyB)}`);
      }
    }
    expect(pairs.length).toBeGreaterThan(300);
    expect(wrong).toEqual([]);
  }, 60_000);

  it.each(plans)("%s: many answers, taken back in any order, end without a trace", (_name, base) => {
    let seed = 7;
    const next = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    for (let round = 0; round < 40; round += 1) {
      const answers = Array.from({ length: 12 }, (): [string, PlanExceptionValue] => [switchable[next(switchable.length)].key, next(2) ? "on" : "off"]);
      const made = set(base, NO_EXCEPTIONS, ...answers);
      const back = [...answers].sort(() => next(3) - 1).map(([key]): [string, PlanExceptionValue] => [key, "tier"]);
      expect(set(base, made, ...back), JSON.stringify(answers)).toEqual(NO_EXCEPTIONS);
    }
  }, 60_000);

  it("splits the answer of a module when one of its parts goes back or differs", () => {
    const base = tierChoice("STARTER");
    const leave = set(base, NO_EXCEPTIONS, ["leave", "on"], ["leave.calendar_feed", "off"]);
    expect(leave.parts).toEqual({ leave: true, "leave.calendar_feed": false });
    expect(exceptionOf(base, leave, "leave")).toBe("mixed");
    const back = set(base, leave, ["leave.wfh", "tier"]);
    expect(back.parts.leave).toBeUndefined();
    expect(has(base, back).has("leave.wfh")).toBe(false);
    expect(has(base, back).has("leave.requests")).toBe(true);
    expect(set(base, back, ["leave", "tier"])).toEqual(NO_EXCEPTIONS);
  });

  it("the reviewer's cases: Starter with one part given, then moved up", () => {
    for (const [key, to] of [["planning.timeline", "TEAM"], ["tickets.requests", "TEAM"], ["hiring", "ENTERPRISE"], ["leave.wfh", "ENTERPRISE"], ["payroll.attendance", "ENTERPRISE"], ["pay", "ENTERPRISE"]] as const) {
      const made = set(tierChoice("STARTER"), NO_EXCEPTIONS, [key, "on"]);
      expect(missing(tierChoice(to), made), key).toEqual([]);
    }
    const wide = set(tierChoice("STARTER"), NO_EXCEPTIONS, ["planning.timeline", "on"]);
    expect(wide).toMatchObject({ capabilities: { ganttEnabled: true }, parts: { "planning.timeline": true } });
    expect(Object.keys(wide.parts)).toEqual(["planning.timeline"]);
    expect(has(tierChoice("STARTER"), wide).has("planning.sprints")).toBe(false);
  });

  it("says why a row is on without an answer of its own", () => {
    const base = tierChoice("STARTER");
    const made = set(base, NO_EXCEPTIONS, ["payroll.attendance", "on"]);
    expect(exceptionOf(base, made, "leave.requests")).toBe("tier");
    expect(exceptionNeededBy(base, made, "leave.requests")).toEqual(["payroll.attendance"]);
    expect(exceptionNeededBy(base, made, "helpdesk")).toEqual([]);
  });

  describe("columns that were set one by one before this table existed", () => {
    const older = (capabilities: Record<string, boolean>): PlanExceptions => ({ capabilities, parts: {} });

    it.each(plans)("%s: keep their exact meaning until a row of theirs changes", (_name, base) => {
      for (const column of PLAN_ACCESS_COLUMNS) {
        for (const on of [true, false]) {
          const stored = older({ [column]: on });
          expect(storedExceptions(stored)).toEqual(stored);
          expect([...has(base, stored)].sort()).toEqual([...planIncludes({ capabilities: { ...base.capabilities, [column]: on }, denies: base.denies })].sort());
        }
      }
    });

    it.each(plans)("%s: one row changed or taken back leaves the neighbours of the column as they were", (_name, base) => {
      for (const column of [...PLAN_SHARED_COLUMNS, ...PLAN_WIDER_COLUMNS]) {
        for (const on of [true, false]) {
          const stored = older({ [column]: on });
          const before = has(base, stored);
          const users = switchable.filter((e) => accessChildren(e.key).length === 0 && e.plan.includes(column));
          for (const user of users) {
            for (const value of ["on", "off", "tier"] as const) {
              const now = has(base, applyExceptionChange(base, stored, user.key, value));
              for (const other of users) {
                if (other.key === user.key || needsOf(user.key).has(other.key) || needsOf(other.key).has(user.key)) continue;
                expect(now.has(other.key), `${column}=${on}: ${user.key} ${value} -> ${other.key}`).toBe(before.has(other.key));
              }
            }
          }
        }
      }
    });

    /** What "on" for a row took from anybody, on the tier it was given on and after a move to another one. */
    const lostBy = (from: PlanTier, stored: PlanExceptions, keys: readonly string[], moves = TIERS): string[] => {
      const before = has(tierChoice(from), stored);
      const after = moves.map((to) => ({ to, had: [...has(tierChoice(to), stored)].filter((k) => before.has(k)) }));
      return keys.flatMap((key) => {
        const made = applyExceptionChange(tierChoice(from), stored, key, "on");
        return after.flatMap(({ to, had }) => missing(tierChoice(to), made, had).map((k) => `${from} -> ${to} ${JSON.stringify(stored)}: ${key} on stops ${k}`));
      });
    };
    const rows = switchable.map((e) => e.key);

    const unrelated = new Map(rows.map((key) => [key, rows.filter((k) => ![...familyOf(k)].some((f) => needsOf(key).has(f)))]));

    it.each(TIERS)("%s: any of them, and anything switched on: nothing in use stops, also after a move, and no other row changes", (tier) => {
      const answers = (made: PlanExceptions) => new Map(rows.map((k) => [k, exceptionOf(tierChoice(tier), made, k)]));
      const wrong: string[] = [];
      for (const [i, column] of PLAN_ACCESS_COLUMNS.entries()) {
        for (const on of [true, false]) {
          const stored = older({ [column]: on });
          wrong.push(...lostBy(tier, stored, rows));
          const was = answers(stored);
          // Reading every row again is slow: an eighth of the rows for each column, another eighth for the next one.
          for (const key of rows.filter((_row, r) => r % 8 === i % 8)) {
            const made = applyExceptionChange(tierChoice(tier), stored, key, "on");
            const now = answers(made);
            wrong.push(...unrelated.get(key)!.filter((k) => now.get(k) !== was.get(k)).map((k) => `${tier} ${column}=${on}: ${key} changes ${k}`));
          }
        }
      }
      expect(wrong).toEqual([]);
    }, 120_000);

    /** Every pair of columns with a ninth of the rows; the rows shift, so each row meets every column. All of it takes minutes. */
    it.each(TIERS)("%s: two of them, and anything switched on, stops nothing", (tier) => {
      const sample = (n: number) => rows.filter((_row, r) => r % 9 === n % 9);
      const wrong = PLAN_ACCESS_COLUMNS.flatMap((a, i) => PLAN_ACCESS_COLUMNS.slice(i + 1).flatMap((b, j) => lostBy(tier, older({ [a]: true, [b]: true }), sample(i + j), [tier])));
      expect(wrong).toEqual([]);
    }, 120_000);

    it.each([11, 13, 18])("several of them and several answers in a row stop nothing (start %i)", (start) => {
      let seed = start;
      const next = (n: number) => {
        seed = (seed * 48271) % 2147483647;
        return seed % n;
      };
      const wrong: string[] = [];
      for (let round = 0; round < 300; round += 1) {
        const tier = TIERS[next(3)];
        let stored = older(Object.fromEntries(Array.from({ length: 4 }, () => [PLAN_ACCESS_COLUMNS[next(PLAN_ACCESS_COLUMNS.length)], next(4) > 0])));
        for (let step = 0; step < 6; step += 1) {
          const key = rows[next(rows.length)];
          wrong.push(...lostBy(tier, stored, [key]));
          stored = applyExceptionChange(tierChoice(tier), stored, key, "on");
        }
      }
      expect(wrong).toEqual([]);
    }, 60_000);

    it("a part that works only with another module keeps it when its own module is switched on, in either order", () => {
      for (const answers of [["payroll.attendance", "payroll"], ["payroll", "payroll.attendance"]]) {
        const made = set(nothing, NO_EXCEPTIONS, ...answers.map((k): [string, PlanExceptionValue] => [k, "on"]));
        expect([...has(nothing, made)], answers.join(" then ")).toEqual(expect.arrayContaining(["payroll.attendance", "leave.requests"]));
      }
    });

    it("Team with Pay from before, then Expenses on: Pay stays", () => {
      const made = set(tierChoice("TEAM"), older({ hrmsPayEnabled: true }), ["expenses", "on"]);
      expect(has(tierChoice("TEAM"), made).has("pay.records")).toBe(true);
      expect(made.parts).toEqual({ expenses: true });
    });

    it("are gone once their rows follow the plan again", () => {
      const pinned = older({ goalsEnabled: true });
      expect(exceptionOf(everything, pinned, "planning.goals")).toBe("on");
      expect(set(everything, pinned, ["timesheets.log", "off"]).capabilities).toEqual({ goalsEnabled: true });
      expect(set(everything, pinned, ["planning.goals", "tier"])).toEqual(NO_EXCEPTIONS);
      const base = tierChoice("STARTER");
      const users = switchable.filter((e) => accessChildren(e.key).length === 0 && e.plan.includes("ganttEnabled"));
      expect(users.length).toBeGreaterThan(2);
      expect(set(base, older({ ganttEnabled: true }), ...users.map((e): [string, PlanExceptionValue] => [e.key, "tier"]))).toEqual(NO_EXCEPTIONS);
    });
  });
});

describe("reading what was sent", () => {
  it("names what can't be stored", () => {
    expect(normalisePlanParts({ leave: true, users: false, nope: true, ai: "x" })).toEqual({ parts: { leave: true }, problems: [expect.stringContaining("users"), expect.stringContaining("nope"), expect.stringContaining("AI")] });
    expect(normalisePlanColumns({ goalsEnabled: true, seatLimit: 4 })).toEqual({ capabilities: { goalsEnabled: true }, problems: [expect.stringContaining("seatLimit")] });
    expect(normalisePlanColumns([]).problems).toHaveLength(1);
  });
});
