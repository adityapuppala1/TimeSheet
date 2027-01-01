/** The pure part of mentions, hashtags and media files. Invented people only. */
import { describe, expect, it } from "vitest";
import { addLabel, checkMediaFile, labelsOf, moved, putSign, putWord, tagSuggestions, thumbOf, toField, toStored, typingAt } from "../../src/lib/rich-text";

const people = [{ id: "u1", name: "Asha Test" }, { id: "u2", name: "Asha Test" }];

describe("mentions in the field", () => {
  it("shows names, never ids, and gives the ids back", () => {
    const stored = "Well done @[u1] and @[u2], and @[former].";
    const labels = labelsOf(stored, people);
    const field = toField(stored, labels);
    expect(field).toBe("Well done @Asha Test and @Asha Test (2), and @Former user.");
    expect(toStored(field, labels)).toBe(stored);
  });
  it("keeps a name that was changed by hand as words", () => {
    const labels = addLabel(new Map(), "u1", "Asha Test");
    expect(toStored("Hello @Asha Tes and @Asha Testing", labels)).toBe("Hello @Asha Tes and @Asha Testing");
    expect(toStored("@Asha Test's day", labels)).toBe("@[u1]'s day");
  });
  it("knows what is being typed", () => {
    expect(typingAt("Hi @As", 6, new Map())).toEqual({ kind: "PERSON", query: "As", from: 3 });
    expect(typingAt("a #new", 6, new Map())).toEqual({ kind: "TAG", query: "new", from: 2 });
    expect(typingAt("mail a@b", 8, new Map())).toBeNull();
    expect(typingAt("@Asha Test said", 15, new Map([["u1", "Asha"]]))).toBeNull();
  });
  it("writes the choice in the place of what was typed", () => {
    expect(putWord("Hi @As now", 3, 6, "@Asha Test")).toEqual({ value: "Hi @Asha Test now", caret: 14 });
    expect(putSign("Hi", 2, 2, "#")).toEqual({ value: "Hi #", caret: 4 });
  });
  it("suggests the tags used most", () => {
    expect(tagSuggestions(["team", "town", "town", "other"], "T")).toEqual(["town", "team"]);
  });
});

describe("files", () => {
  const MB = 1024 * 1024;
  const file = (type: string, size: number) => ({ name: "made-up", type, size });
  it("checks kind and size before anything is sent", () => {
    expect(checkMediaFile(file("image/gif", MB))).toEqual({ kind: "IMAGE" });
    expect(checkMediaFile(file("video/mp4", 100 * MB))).toEqual({ kind: "VIDEO" });
    expect(checkMediaFile(file("image/svg+xml", 10))).toHaveProperty("problem");
    expect(checkMediaFile(file("image/png", 11 * MB))).toHaveProperty("problem", "made-up is too large: a picture can have 10 MB at most.");
    expect(checkMediaFile(file("video/webm", 101 * MB))).toHaveProperty("problem");
  });
  it("reorders and finds the picture for a list", () => {
    expect(moved([1, 2, 3], 2, 0)).toEqual([3, 1, 2]);
    expect(moved([1, 2], 0, 5)).toEqual([1, 2]);
    expect(thumbOf([{ kind: "IMAGE", url: "/x", alt: "a" }] as never)).toEqual({ url: "/x", alt: "a" });
    expect(thumbOf([])).toBeNull();
  });
});
