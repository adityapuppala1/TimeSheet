import { describe, expect, it } from "vitest";
import { bend, fanOf } from "../../src/components/phone/CreateMenu";

describe("where the create menu flies to", () => {
  it("goes up and to the left from the corner, and down from the top bar", () => {
    expect(fanOf({ left: 376, top: 760, width: 56, height: 56 }, 7, 448, 900)).toEqual({ x: 404, y: 788, up: true, left: true, step: 64 });
    expect(fanOf({ left: 390, top: 50, width: 40, height: 40 }, 7, 440, 900)).toMatchObject({ up: false, left: true });
    // The rail of a tablet stands on the left.
    expect(fanOf({ left: 20, top: 700, width: 44, height: 44 }, 7, 800, 760)).toMatchObject({ up: true, left: false });
  });
  it("moves closer together on a low screen, but never closer than a finger", () => {
    expect(fanOf({ left: 20, top: 400, width: 44, height: 44 }, 7, 900, 460).step).toBe(53);
    expect(fanOf({ left: 20, top: 300, width: 44, height: 44 }, 7, 800, 360).step).toBe(50);
  });
  it("lies on a curve", () => {
    expect([0, 1, 2, 3, 4].map((i) => bend(i, 5))).toEqual([0, 16, 22, 16, 0]);
    expect(bend(0, 1)).toBe(0);
  });
});
