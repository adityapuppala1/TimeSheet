import { describe, expect, it } from "vitest";
import { claimChunkReload, isChunkLoadError } from "../../src/components/RouteError";

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => {
      m.set(k, v);
    }
  };
}

describe("isChunkLoadError", () => {
  it("matches browser chunk-load messages", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/src/pages/Tickets.tsx"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("error loading dynamically imported module"))).toBe(true);
  });
  it("ignores ordinary errors", () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe("claimChunkReload", () => {
  it("allows one reload, then refuses inside the window, then allows again", () => {
    const s = memStorage();
    expect(claimChunkReload(1_000_000, s)).toBe(true);
    expect(claimChunkReload(1_005_000, s)).toBe(false);
    expect(claimChunkReload(1_020_000, s)).toBe(true);
  });
  it("never reloads when storage throws", () => {
    const s = { getItem: () => { throw new Error("blocked"); }, setItem: () => {} };
    expect(claimChunkReload(1, s)).toBe(false);
  });
});
