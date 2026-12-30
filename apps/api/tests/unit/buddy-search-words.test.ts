/** Words of a search in a text (services/buddy/search/words.ts): which are found, what is looked up, and the pieces that are shown. */
import { BUDDY_SEARCH_LIMITS } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { excerpt, formsToLookUp, holdsAll, searchedText, searchWords } from "../../src/services/buddy/search/words.js";
import { buddyWordForms } from "../../src/utils/buddy-crypto.js";

const holds = (text: string, words: string) => holdsAll(text, searchWords(words));

describe("a word in a text", () => {
  it.each([
    ["Project plan", "proj", true],
    ["Project plan", "ject", false],
    ["Project plan", "p", false],
    ["Plan P", "p", true],
    ["STRASSE", "strasse", true],
    ["नमस्ते दुनिया", "नमस्ते", true],
    // Two written letters, and half of one: न + म + स्ते.
    ["नमस्ते दुनिया", "नम", true],
    ["नमस्ते दुनिया", "नमस", false],
    ["கூட்டம்", "கூட்", true],
    ["കമ്പനി", "കമ്പനി", true]
  ])("%s / %s: %s", (text, words, expected) => expect(holds(text, words)).toBe(expected));
  it("whatever is found by its text is also found in the table: every form that is looked up was stored", () => {
    for (const [text, words] of [["Internationalisation", "international"], ["Internationalisation", "in"], ["परियोजना", "परि"], ["மணிக்கு", "மணி"], ["രാവിലെ", "രാവി"], ["x", "x"], ["Größe", "größe"]] as const) {
      expect(holds(text, words), words).toBe(true);
      const stored = new Set(buddyWordForms(searchWords(text)[0].word));
      for (const form of formsToLookUp(searchWords(words))) expect(stored.has(form), `${words}: ${form}`).toBe(true);
    }
  });
  it("looks up the longest eight of many words", () => {
    const forms = formsToLookUp(searchWords("a bb ccc dddd eeeee ffffff ggggggg hhhhhhhh iii jj"));
    expect(forms).toHaveLength(8);
    expect(forms).not.toContain("a");
  });
});

describe("the piece that is shown", () => {
  const text = (html: string) => searchedText(html, []);
  it("begins a little before the first place, ends at a word, and marks every place in it", () => {
    const long = `${"before ".repeat(40)}the lamp and the Lamps ${"after ".repeat(60)}`.trim();
    const parts = excerpt(long, searchWords("lamp"));
    expect(parts.filter((p) => p.found).map((p) => p.text)).toEqual(["lamp", "Lamps"]);
    const whole = parts.map((p) => p.text).join("");
    expect(whole.length).toBeLessThanOrEqual(BUDDY_SEARCH_LIMITS.excerptLetters + 3);
    expect(whole).toMatch(/^…before .* after…$|^…before .* after …$/);
  });
  it("never cuts a letter in two, in a text without spaces", () => {
    const parts = excerpt(`lamp ${"😀".repeat(400)}`, searchWords("lamp"));
    expect(parts.map((p) => p.text).join("").isWellFormed()).toBe(true);
  });
  it("is the text as it was typed, whatever the search ignores", () => {
    expect(excerpt("CAFE\u0301 today", searchWords("café"))).toEqual([{ text: "CAFE\u0301", found: true }, { text: " today", found: false }]);
    expect(text("<p>One</p><p>two &amp; <strong>three</strong></p>")).toBe("One two & three");
    expect(searchedText("<p>Look</p>", [{ kind: "DOCUMENT", name: "Budget 2027.xlsx" }])).toBe("Look Budget 2027.xlsx");
  });
});
