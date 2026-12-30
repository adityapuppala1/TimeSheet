/** Who counts as separate (services/separate-people.ts), with a made-up record. The same over the real routes: buddy-investigation-walk.integration. */
import type { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { separatePeople, type Choice, type Together } from "../../src/services/separate-people.js";

const BEGUN = new Date("2027-01-01T00:00:00Z");
const LATER = new Date("2027-02-01T00:00:00Z");
type Line = [what: string, by: string | null, of: string, ...behind: string[]];
interface World {
  rows?: Line[];
  /** Accounts made since the record began. Everybody else is older. */
  young?: string[];
  gone?: string[];
  begunAt?: Date | null;
}
function database({ rows = [], young = [], gone = [], begunAt = BEGUN }: World) {
  const all = rows.map(([what, byId, ofId, ...behind], n) => ({ id: BigInt(n + 1), what, byId, ofId, behind: JSON.stringify(behind) }));
  return {
    signInRecord: { findUnique: async () => begunAt && { begunAt } },
    signInChange: { findMany: async ({ where }: { where: { ofId: { in: string[] }; what: { in: string[] } } }) => all.filter((r) => where.ofId.in.includes(r.ofId) && where.what.in.includes(r.what)) },
    user: { findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.filter((id) => !gone.includes(id)).map((id) => ({ id, createdAt: young.includes(id) ? LATER : new Date(0) })) }
  } as unknown as Prisma.TransactionClient;
}
const PEOPLE = ["A", "B", "D", "E", "P", "Q"];
/** B is an honest super admin: they proposed and somebody long gone confirmed. */
const by = (approver: string, proposer = "B", confirmer = "Z"): Choice => ({ approver: { id: approver }, proposer: { id: proposer, behind: "[]", then: true }, confirmer: { id: confirmer, behind: "[]", then: true } });
const REQUEST: Together = { asker: { id: "A" }, choices: [by("P"), by("Q")] };
const tie = async (world: World, request: Together = REQUEST) => (await separatePeople(database(world), PEOPLE)).tie(request);

describe("the approvers and whoever asks", () => {
  it("are separate where nothing was written down, or only honest things", async () => {
    expect(await tie({})).toBeNull();
    expect(await tie({ rows: [["PASSWORD", "E", "P"], ["PASSWORD", "D", "Q"], ["RESET_LINK", "A", "A"]] })).toBeNull();
  });
  it("two made up super admins between the asker and the approvers' passwords (third review)", async () => {
    const rows: Line[] = [["CREATED", "A", "D"], ["CREATED", "A", "E"], ["PASSWORD", "D", "P"], ["PASSWORD", "E", "Q"]];
    const people = await separatePeople(database({ rows, young: ["D", "E"] }), PEOPLE);
    for (const who of ["P", "Q"]) expect(people.tie({ asker: { id: "A" }, choices: [by(who)] })).toBe("PASSWORD");
    expect(people.enough({ id: "A" }, [by("P"), by("Q")], 2)).toBe(false);
    // Nor for somebody honest who asks: both approvals could come from A.
    expect(people.tie({ asker: { id: "B" }, choices: [by("P", "Z", "Y"), by("Q", "Z", "Y")] })).toBe("OTHERS");
  });
  it.each<[string, Line[], string]>([
    ["made the account", [["CREATED", "A", "P"]], "MADE"],
    ["made it active again", [["ACTIVE", "A", "P"]], "AGAIN"],
    ["gave them a role with power", [["ROLE", "A", "P"]], "AGAIN"],
    ["changed the account type", [["TYPE", "A", "P"]], "AGAIN"],
    ["changed the address", [["EMAIL", "A", "P"]], "ADDRESS"],
    ["set the password", [["PASSWORD", "A", "P"]], "PASSWORD"],
    ["could have read the link", [["RESET_LINK", "P", "P", "A"]], "PASSWORD"],
    ["could have been the one who set it", [["PASSWORD", "D", "P", "A"]], "PASSWORD"],
    ["has a password the approver set", [["PASSWORD", "P", "A"]], "ONESELF"],
    ["is tied in two ways: the one that can't be put right is named", [["PASSWORD", "A", "P"], ["CREATED", "A", "P"]], "MADE"]
  ])("whoever asks %s", async (_what, rows, kind) => {
    expect(await tie({ rows })).toBe(kind);
  });
  it.each<[string, Line]>([["PASSWORD", ["PASSWORD", "D", "P"]], ["RESET_LINK", ["RESET_LINK", "P", "P"]], ["ACTIVE", ["ACTIVE", "D", "P"]], ["ROLE", ["ROLE", "D", "P"]], ["TYPE", ["TYPE", "D", "P"]], ["EMAIL", ["EMAIL", "D", "P"]]])("a later %s by somebody else puts it right", async (what, again) => {
    expect(await tie({ rows: [[what === "RESET_LINK" ? "PASSWORD" : what, "A", "P"], again] })).toBeNull();
  });
  it("a later change of whoever did it hides nothing: what they were then counts, and what they are now", async () => {
    // E has no other part in it, or this would be refused because of them.
    const then: Line[] = [["PASSWORD", "A", "D"], ["PASSWORD", "D", "P"], ["PASSWORD", "E", "D"]];
    expect(await tie({ rows: then })).toBe("PASSWORD");
    expect(await tie({ rows: [["ACTIVE", "A", "D"], ["PASSWORD", "D", "P"], ["ACTIVE", "E", "D"]] })).toBe("PASSWORD");
    expect(await tie({ rows: [["PASSWORD", "D", "P"], ["PASSWORD", "A", "D"]] })).toBe("PASSWORD");
    // Before A had any hold on them, and it is over by now.
    expect(await tie({ rows: [["PASSWORD", "D", "P"], ["PASSWORD", "A", "D"], ["PASSWORD", "E", "D"]] })).toBeNull();
  });
  it("an approver who could have been the asker or whoever proposed them, and not whoever only confirmed", async () => {
    expect(await tie({}, { asker: { id: "A" }, choices: [by("P", "P")] })).toBe("ONESELF");
    expect(await tie({ rows: [["PASSWORD", "B", "P"]] })).toBe("PASSWORD");
    expect(await tie({ rows: [["PASSWORD", "D", "P"]] }, { asker: { id: "A" }, choices: [by("P", "B", "D")] })).toBeNull();
    // Both of them from the one who confirmed: two approvals of one person.
    expect(await tie({ rows: [["PASSWORD", "D", "P"], ["PASSWORD", "D", "Q"]] }, { asker: { id: "A" }, choices: [by("P", "B", "D"), by("Q", "B", "D")] })).toBe("OTHERS");
  });
  it("whoever proposed and whoever confirmed them, as they were stored", async () => {
    const chosen = (proposer: string[], confirmer: string[]): Together => ({ choices: [{ proposer: { id: "D", behind: JSON.stringify(proposer), then: true }, confirmer: { id: "E", behind: JSON.stringify(confirmer), then: true } }] });
    expect(await tie({}, chosen(["X"], ["Y"]))).toBeNull();
    for (const [one, other] of [[["X"], ["X"]], [["E"], []], [[], ["D"]], [["?"], []], [[], ["?"]]]) expect(await tie({}, chosen(one, other)), `${one} ${other}`).toBe("OTHERS");
    expect(await tie({}, { choices: [{ proposer: { id: null }, confirmer: { id: "E" } }] })).toBe("OTHERS");
  });
  it("what was stored with an approval counts besides what is so now, or alone", async () => {
    const people = await separatePeople(database({ rows: [["PASSWORD", "A", "Q"]] }), PEOPLE);
    const before = (then?: true): Choice => ({ approver: { id: "Q", behind: '["D"]', ...(then ? { then } : {}) } });
    expect(people.tie({ asker: { id: "D" }, choices: [before(true)] })).not.toBeNull();
    expect(people.tie({ asker: { id: "A" }, choices: [before()] })).toBe("PASSWORD");
    expect(people.tie({ asker: { id: "A" }, choices: [before(true)] })).toBeNull();
    // Whoever reads: as they were when they asked, and as they are.
    expect(people.tie({ asker: { id: "B", behind: '["P"]' }, choices: [by("P", "Z", "Y")] })).toBe("ONESELF");
  });
});

describe("not separate from anybody, when it can't be known", () => {
  const others: Together = { asker: { id: "E" }, choices: [by("P")] };
  it.each<[string, World]>([
    ["a row that names nobody", { rows: [["PASSWORD", null, "P"]] }],
    ["an account the directory made", { rows: [["CREATED", null, "P"]], young: ["P"] }],
    ["somebody unknown behind a row", { rows: [["PASSWORD", "D", "P", "?"]] }],
    ["one further away", { rows: [["CREATED", null, "D"], ["PASSWORD", "D", "P"]] }],
    ["an account made since, without a row", { young: ["P"] }],
    ["the same of whoever set the password", { rows: [["PASSWORD", "D", "P"]], young: ["D"] }],
    ["an account that is gone", { rows: [["PASSWORD", "D", "P"]], gone: ["D"] }],
    ["no record at all", { begunAt: null }],
    ["a circle of two", { rows: [["PASSWORD", "D", "P"], ["PASSWORD", "P", "D"]] }],
    ["a circle further away", { rows: [["PASSWORD", "D", "P"], ["PASSWORD", "Q", "D"], ["PASSWORD", "D", "Q"]] }],
    ["a password somebody had set before the record", { rows: [["PASSWORD_BEFORE", null, "P"]] }]
  ])("%s", async (_what, world) => {
    expect(await tie(world, others)).not.toBeNull();
    expect(await tie(world, { asker: { id: "P" }, choices: [] })).not.toBeNull();
  });
  it("too many steps", async () => {
    const chain = (length: number): Line[] => Array.from({ length }, (_, n): Line => ["PASSWORD", `x${n + 1}`, n === 0 ? "P" : `x${n}`]);
    expect(await tie({ rows: chain(20) }, others)).toBeNull();
    expect(await tie({ rows: chain(200) }, others)).not.toBeNull();
  });
  it("a password from before the record says nothing about whoever proposes or confirms, nor further away", async () => {
    const rows: Line[] = [["PASSWORD_BEFORE", null, "D"], ["PASSWORD_BEFORE", null, "E"]];
    expect(await tie({ rows }, { choices: [{ proposer: { id: "D" }, confirmer: { id: "E" } }] })).toBeNull();
    expect(await tie({ rows: [...rows, ["PASSWORD", "D", "P"]] }, { asker: { id: "A" }, choices: [by("P")] })).toBeNull();
    expect((await separatePeople(database({ rows }), PEOPLE)).behind("D")).toBe("[]");
  });
  it("nobody is asked about who was not looked up", async () => {
    const people = await separatePeople(database({}), ["A"]);
    expect(() => people.tie({ asker: { id: "B" }, choices: [] })).toThrow();
  });
});

it("enough: any two of several, always with the one who decides now", async () => {
  const people = await separatePeople(database({ rows: [["PASSWORD", "D", "P"], ["PASSWORD", "D", "Q"]] }), PEOPLE);
  const [p, q, e] = [by("P"), by("Q"), by("E")];
  expect([people.enough({ id: "A" }, [p, q], 2), people.enough({ id: "A" }, [p, q, e], 2), people.enough({ id: "A" }, [p], 1, [q]), people.enough({ id: "A" }, [p, e], 1, [q]), people.enough({ id: "A" }, [], 1, [q])]).toEqual([false, true, false, true, false]);
});
