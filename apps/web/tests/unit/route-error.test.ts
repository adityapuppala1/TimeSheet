import { describe, expect, it } from "vitest";
import { chunkStep, claimChunkReload, isChunkLoadError, leavingFor, routeErrorWords } from "../../src/components/RouteError";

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

describe("routeErrorWords", () => {
  it("does not call an address that does not exist a bug", () => {
    expect(routeErrorWords({ status: 404, statusText: "Not Found", internal: true, data: "" }).title).toBe("This page doesn't exist");
    expect(routeErrorWords(new Error("Cannot read properties of undefined")).title).toBe("Something broke on this screen");
  });
});

describe("chunkStep", () => {
  const yes = () => true;
  const no = () => false;
  it("never reloads without a connection, and does not use up the one reload", () => {
    let claims = 0;
    const claim = () => { claims += 1; return true; };
    expect(chunkStep(false, false, claim)).toBe("wait");
    expect(chunkStep(false, true, claim)).toBe("wait");
    expect(claims).toBe(0);
  });
  it("reloads once when the server answers, then stops", () => {
    expect(chunkStep(true, false, yes)).toBe("reload");
    expect(chunkStep(true, false, no)).toBe("stop");
  });
  it("after a lost connection waits out a refusal instead of giving up", () => {
    expect(chunkStep(true, true, no)).toBe("wait");
    expect(chunkStep(true, true, yes)).toBe("reload");
  });
  it("says that the page comes back by itself while waiting", () => {
    const error = new TypeError("Failed to fetch dynamically imported module: https://x/a.js");
    expect(routeErrorWords(error, true).text).toContain("opens by itself");
    expect(routeErrorWords(error).title).toBe("This page couldn't load");
  });
});

describe("leavingFor", () => {
  it("holds a reload back while somebody leaves the page, and not for ever", () => {
    expect(leavingFor()).toBe(0);
    expect(leavingFor(1_000, 1_000)).toBe(15_000);
    expect(leavingFor(15_999, 1_000)).toBe(1);
    expect(leavingFor(16_000, 1_000)).toBe(0);
  });
  it("starts when the browser says the page is being left", () => {
    globalThis.dispatchEvent(new Event("beforeunload"));
    expect(leavingFor()).toBeGreaterThan(14_000);
  });
});

describe("claimChunkReload", () => {
  it("allows one reload, then refuses inside the window, then allows again", () => {
    const s = memStorage();
    expect(claimChunkReload(1_000_000, s)).toBe(true);
    expect(claimChunkReload(1_025_000, s)).toBe(false);
    expect(claimChunkReload(1_031_000, s)).toBe(true);
  });
  it("never reloads when storage throws", () => {
    const s = { getItem: () => { throw new Error("blocked"); }, setItem: () => {} };
    expect(claimChunkReload(1, s)).toBe(false);
  });
});
