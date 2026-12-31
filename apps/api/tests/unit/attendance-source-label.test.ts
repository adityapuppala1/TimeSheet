import { describe, expect, it } from "vitest";
import { isPhoneApp, punchSourceLabel } from "../../src/services/attendance-source-label.js";

const APP = "Mozilla/5.0 (Linux; Android 16; wv) Chrome/140.0.0.0 Mobile Safari/537.36 TimeSphereApp/9.0.1";

describe("how a punch was made", () => {
  it("tells the phone app from a browser", () => {
    expect(punchSourceLabel({ source: "WEB", userAgent: APP })).toBe("Phone app");
    expect(punchSourceLabel({ source: "WEB", userAgent: "Mozilla/5.0 Chrome/140.0" })).toBe("Web");
    expect(punchSourceLabel({ source: "WEB", userAgent: null })).toBe("Web");
    expect(isPhoneApp("NotTimeSphereApp/1")).toBe(false);
  });

  it("keeps the kind of every other source, and the name of a named one", () => {
    expect(punchSourceLabel({ source: "KIOSK", userAgent: APP })).toBe("Kiosk");
    expect(punchSourceLabel({ source: "WEBHOOK", userAgent: null, sourceRef: { name: "Front door" } })).toBe("Front door");
  });
});
