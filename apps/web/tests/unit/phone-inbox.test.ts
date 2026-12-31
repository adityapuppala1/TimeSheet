import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { byDay, markOf } from "../../src/components/phone/inbox/group";
import { categoryLabel } from "../../src/components/phone/inbox/words";

describe("the phone inbox", () => {
  it("groups by today, yesterday and earlier, keeping the order", () => {
    const now = new Date(2026, 11, 31, 9, 0);
    const at = (day: number, hour = 8) => ({ createdAt: new Date(2026, 11, day, hour).toISOString(), day });
    const groups = byDay([at(31, 8), at(31, 0), at(30, 23), at(29), at(1)], now);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.day)])).toEqual([["Today", [31, 31]], ["Yesterday", [30]], ["Earlier", [29, 1]]]);
  });
  it("leaves out an empty group", () => {
    expect(byDay([], new Date())).toEqual([]);
  });
  it("has a mark for every kind, known or not", () => {
    expect(markOf("timesheet.rejected").tone).toBe("warn");
    expect(markOf("something.new").tone).toBe("info");
    expect(markOf(null).tone).toBe("info");
  });
});

describe("the kind of a notification, in words", () => {
  /** Every "family.kind" the server writes down, read from its source so that a new family cannot be forgotten here. */
  const written = () => {
    const root = join(__dirname, "../../../api/src");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && !f.includes("generated"));
    const found = files.flatMap((f) => [...readFileSync(join(root, f), "utf8").matchAll(/(?:category: |CATEGORY = )"([a-z_]+\.[a-z_]+)"/g)].map((m) => m[1]!));
    return [...new Set(found)];
  };
  it("never shows the raw key", () => {
    const keys = [...written(), "change.approved", "change.rejected", "hr.performance"];
    expect(keys.length).toBeGreaterThan(60);
    expect(keys.filter((k) => categoryLabel(k) === k)).toEqual([]);
  });
  it("still shows a family nobody named", () => {
    expect(categoryLabel("something.new")).toBe("something.new");
  });
});
