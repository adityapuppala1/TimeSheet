/** The phone celebration cards: plain occasion words, a person's colour, the swipe row, and confetti that ends. */
import { describe, expect, it } from "vitest";
import { BURST_MS, burstFrame, makeBurst, PERSON_HUES, personHue, plainOccasion, slideAt } from "../../src/lib/celebration-phone";

const today = "2027-01-01";

describe("phone celebration cards", () => {
  it("says the occasion plainly", () => {
    expect(plainOccasion({ kind: "BIRTHDAY", date: today }, today)).toBe("Birthday today");
    expect(plainOccasion({ kind: "ANNIVERSARY", years: 5, date: "2027-01-04" }, today)).toBe("5 years on 4 January");
    expect(plainOccasion({ kind: "ANNIVERSARY", years: 1, date: today }, today)).toBe("1 year today");
    expect(plainOccasion({ kind: "ANNIVERSARY", date: "2026-12-29" }, today)).toBe("Work anniversary was on 29 December");
  });

  it("gives a person one colour", () => {
    expect(personHue("abc")).toBe(personHue("abc"));
    expect(PERSON_HUES).toContain(personHue(""));
  });

  it("knows which card shows", () => {
    expect(slideAt(0, 300, 600, 3)).toBe(0);
    expect(slideAt(310, 300, 600, 3)).toBe(1);
    expect(slideAt(264, 300, 264, 2)).toBe(1);
    expect(slideAt(0, 0, 0, 1)).toBe(0);
  });

  it.each(["BIRTHDAY", "ANNIVERSARY"] as const)("%s confetti ends", (kind) => {
    const pieces = makeBurst(kind, 360, 130, () => 0.5, 12);
    expect(burstFrame(kind, pieces, 100, 600).done).toBe(false);
    expect(burstFrame(kind, pieces, BURST_MS, 600)).toMatchObject({ done: true, alpha: 0 });
  });
});
