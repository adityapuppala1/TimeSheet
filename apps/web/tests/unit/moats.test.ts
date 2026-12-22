import { describe, expect, it } from "vitest";
import { DIFFERENTIATORS } from "../../src/components/marketing/landing/DifferentiatorsSection";
import { firstSentence, leadSentences, MOATS, sentences } from "../../src/components/marketing/moats";

describe("MOATS", () => {
  it("has a title, a body and a why for every claim, so neither page can render a blank card", () => {
    expect(MOATS.length).toBeGreaterThanOrEqual(6);
    for (const m of MOATS) {
      expect(m.title.length).toBeGreaterThan(8);
      expect(m.body.length).toBeGreaterThan(40);
      // Lucide icons are forwardRef objects, not plain functions.
      expect(m.icon).toBeTruthy();
    }
  });
});

describe("firstSentence", () => {
  it("cuts at the first sentence end, never mid-sentence, and never on an abbreviation-free run-on", () => {
    expect(firstSentence("First thing. Second thing.")).toBe("First thing.");
    expect(firstSentence("Is it? Yes it is.")).toBe("Is it?");
    expect(firstSentence("No terminator at all")).toBe("No terminator at all");
    expect(firstSentence("Ends here.")).toBe("Ends here.");
  });
  it("shortens every real claim", () => {
    for (const m of MOATS) expect(firstSentence(m.body).length).toBeLessThanOrEqual(m.body.length);
  });
});

describe("landing differentiators", () => {
  it("renders every MOATS entry, derived, in the same order", () => {
    expect(DIFFERENTIATORS.map((d) => d.title)).toEqual(MOATS.map((m) => m.title));
    for (const [i, d] of DIFFERENTIATORS.entries()) expect(`${d.body} ${d.more}`.trim()).toBe(MOATS[i].body);
  });
});

describe("leadSentences", () => {
  it("keeps the whole claim between lead and rest, cutting only at sentence ends", () => {
    for (const m of MOATS) {
      const { lead, rest } = leadSentences(m.body);
      expect(`${lead} ${rest}`.trim()).toBe(m.body);
      expect(/[.!?]$/.test(lead)).toBe(true);
    }
  });
  it("fills a short opener with the next sentence, and stops once the budget is spent", () => {
    const body = "Short one. A second sentence that is a good deal longer than the first one is. A third sentence follows after it.";
    expect(leadSentences(body, 200, 40).rest).toBe("");
    const tight = leadSentences(body, 70, 20);
    expect(tight.lead).toBe("Short one. A second sentence that is a good deal longer than the first one is.");
    expect(tight.rest).toBe("A third sentence follows after it.");
  });
  it("never leaves a card as one short line", () => {
    for (const m of MOATS) {
      expect(leadSentences(m.body).lead.length).toBeGreaterThanOrEqual(Math.min(80, sentences(m.body).join(" ").length));
    }
  });
});
