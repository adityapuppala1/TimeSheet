/** Which design a person's Home wears on their own day (services/my-day-design.ts). */
import { MY_DAY_DESIGNS, MY_DAY_VARIATIONS } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { assignLooks, greetingLine, PLAIN_LINE, type Celebrant } from "../../src/services/my-day-design.js";

const people = (n: number): Celebrant[] => Array.from({ length: n }, (_, i) => ({ userId: `u${i}`, kind: i % 3 === 0 ? "ANNIVERSARY" : "BIRTHDAY" }));
const key = (l: { design: string; variation: number }) => `${l.design}/${l.variation}`;
const days = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10));

describe("the looks of one day", () => {
  it("are the same however often they are worked out", () => {
    expect(assignLooks(people(9), "org", "2027-03-04")).toEqual(assignLooks(people(9), "org", "2027-03-04"));
  });
  it("differ between people while combinations last, and neighbours never share a design", () => {
    for (const date of days) {
      const looks = assignLooks(people(24), "org", date);
      expect(new Set(looks.map(key)).size).toBe(24);
      looks.slice(1).forEach((l, i) => expect(l.design).not.toBe(looks[i].design));
    }
  });
  it("go on past every combination without neighbours sharing one", () => {
    const looks = assignLooks(people(200), "org", "2027-03-04");
    looks.slice(1).forEach((l, i) => expect(l.design).not.toBe(looks[i].design));
    looks.forEach((l) => expect(l.variation).toBeLessThan(MY_DAY_VARIATIONS));
  });
  it("keep what those before have when somebody is added at the end", () => {
    expect(assignLooks(people(6), "org", "2027-03-04")).toEqual(assignLooks(people(7), "org", "2027-03-04").slice(0, 6));
  });
  it("are never last year's for the same occasion, whoever else joined or left", () => {
    const me: Celebrant = { userId: "me", kind: "BIRTHDAY" };
    for (let year = 2027; year < 2047; year++) {
      const now = assignLooks([...people(year % 7), me], "org", `${year}-05-09`).at(-1)!;
      const next = assignLooks([...people((year * 5) % 11), me], "org", `${year + 1}-05-09`).at(-1)!;
      expect(next.design).not.toBe(now.design);
    }
  });
  it("give both occasions of one person two designs, and use all four over time", () => {
    const both: Celebrant[] = [{ userId: "a", kind: "BIRTHDAY" }, { userId: "a", kind: "ANNIVERSARY" }];
    const seen = new Set<string>();
    for (const date of days) {
      const [x, y] = assignLooks(both, "org", date);
      expect(x.design).not.toBe(y.design);
      seen.add(x.design).add(y.design);
    }
    expect(seen.size).toBe(MY_DAY_DESIGNS.length);
  });
});

describe("the line of the greeting", () => {
  it("drops the opening the heading already says", () => {
    expect(greetingLine("Happy birthday, Maya! Take a moment today.", "Maya")).toBe("Take a moment today.");
    expect(greetingLine("Five years, Maya! Thank you.", "Maya")).toBe("Thank you.");
  });
  it("keeps a single sentence, and replaces one that is too long", () => {
    expect(greetingLine("Have a lovely one.", "Maya")).toBe("Have a lovely one.");
    expect(greetingLine(`Happy birthday, Maya! ${"very ".repeat(40)}long.`, "Maya")).toBe(PLAIN_LINE);
  });
});
