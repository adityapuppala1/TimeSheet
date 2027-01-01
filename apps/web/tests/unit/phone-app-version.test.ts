import { describe, expect, it } from "vitest";
import { compareVersions, phoneAppVersion, versionVerdict } from "../../src/lib/phone-app-version";

const BROWSER = "Mozilla/5.0 (Linux; Android 15; Pixel 8 Pro) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36";

describe("the version of the phone app", () => {
  it("reads version, build and time from the browser's name", () => {
    expect(phoneAppVersion(`${BROWSER} TimeSphereApp/9.0.1 (9000101; 2027-01-01T03:06Z)`)).toEqual({ version: "9.0.1", build: "9000101", builtAt: "2027-01-01T03:06Z" });
    expect(phoneAppVersion(`${BROWSER} TimeSphereApp/9.0.1 (9000101)`)).toEqual({ version: "9.0.1", build: "9000101", builtAt: null });
  });
  it("reads an app from before the build was sent, and no app at all", () => {
    expect(phoneAppVersion(`${BROWSER} TimeSphereApp/9.0.1`)).toEqual({ version: "9.0.1", build: null, builtAt: null });
    expect(phoneAppVersion(BROWSER)).toBeNull();
  });
  it("compares numbers, not letters", () => {
    expect(compareVersions("9.0.10", "9.0.9")).toBeGreaterThan(0);
    expect(compareVersions("9.1", "9.1.0")).toBe(0);
  });
  it("says what to do about an old app", () => {
    expect(versionVerdict("9.0.1", "9.1.0")).toBe("Older than this workspace (9.1.0). Update the app.");
    expect(versionVerdict("9.0.1", "9.0.1")).toBe("Same version as this workspace.");
    expect(versionVerdict("9.1.0", "9.0.1")).toBe("Newer than this workspace (9.0.1).");
  });
});
