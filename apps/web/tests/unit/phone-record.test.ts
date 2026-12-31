import { describe, expect, it } from "vitest";
import { placeOf } from "../../src/components/phone/RecordCard";

const cell = (id: string, head: string | null, meta = {}) => ({ id, head, meta });

describe("where a cell of a table goes on a phone's card", () => {
  it("makes the first named column the title and the next ones pairs", () => {
    expect(placeOf(cell("name", "Name"), false)).toBe("title");
    expect(placeOf(cell("email", "Email"), true)).toBe("pair");
  });
  it("puts a box to tick before the title and buttons last", () => {
    expect(placeOf(cell("select", null, { cardLabel: false }), false)).toBe("mark");
    expect(placeOf(cell("actions", null), false)).toBe("acts");
    expect(placeOf(cell("open", ""), false)).toBe("acts");
  });
  it("leaves out the number of a row and knows a column of boxes by its id", () => {
    expect(placeOf(cell("sno", "S.No"), false)).toBe("hide");
    expect(placeOf(cell("select", null), false)).toBe("mark");
  });
  it("does what the column asks for", () => {
    expect(placeOf(cell("id", "ID", { phone: "hide" }), false)).toBe("hide");
    expect(placeOf(cell("title", "Title", { phone: "title" }), true)).toBe("title");
  });
});
