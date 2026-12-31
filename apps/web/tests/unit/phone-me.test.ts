import { describe, expect, it } from "vitest";
import { sectionsOf } from "../../src/components/phone/me/MeParts";

describe("the sections of Me in the phone design", () => {
  const paths = ["/app/surveys", "/app/expenses", "/app/learning", "/app/my-pay", "/app/something-new"];

  it("shows every page of the person once, under its own section", () => {
    const sections = sectionsOf(paths.map((to) => ({ to })));
    expect(sections.map((s) => s.title)).toEqual(["Pay and benefits", "Growth", "Company", "More of mine"]);
    expect(sections.flatMap((s) => s.rows.map((r) => r.to)).sort()).toEqual([...paths].sort());
    expect(sections[0].rows.map((r) => r.to)).toEqual(["/app/my-pay", "/app/expenses"]);
  });

  it("leaves out a section with nothing in it", () => {
    expect(sectionsOf([{ to: "/app/surveys" }]).map((s) => s.title)).toEqual(["Company"]);
  });
});
