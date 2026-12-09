/**
 * Super-admin "Approved corrections" card: the times line each row and the revoke dialog show.
 * The permission (SUPER_ADMIN only) and the revoke itself are pinned server-side in
 * apps/api/tests/unit/admin-revoke.test.ts.
 */
import { describe, expect, it } from "vitest";
import { correctionTimes } from "../../src/components/attendance/ApprovedCorrections";
import { timeOf } from "../../src/components/attendance/Regularization";

describe("correctionTimes", () => {
  it("shows in–out, or says there was no punch-out", () => {
    const inAt = "2026-11-20T09:00:00Z";
    const outAt = "2026-11-20T17:30:00Z";
    expect(correctionTimes({ punchInAt: inAt, punchOutAt: outAt })).toBe(`${timeOf(inAt)}–${timeOf(outAt)}`);
    expect(correctionTimes({ punchInAt: inAt, punchOutAt: null })).toBe(`${timeOf(inAt)} (no punch-out)`);
  });
});
