/**
 * HRMS phase 3b, Task 1: the pure expiry, superseded and retention rules in `@timesheet/shared`
 * hrms-documents.ts (spec 3.5, 7; plan 3b D9, D11, D14).
 *
 * The web (expiry badges), the Expiring view and the daily reminder sweep all read these same rules,
 * so a document is "expiring soon" in exactly one sense everywhere. Pure functions over YYYY-MM-DD
 * strings with UTC arithmetic: no clock, no time zone.
 */
import { describe, expect, it } from "vitest";
import {
  HR_DOCUMENT_EXPIRY_SOON_DAYS,
  HR_DOCUMENT_EXPIRY_STAGES,
  HR_DOCUMENT_SELF_UPLOAD_CAP_MB,
  expiryReminderDue,
  hrDaysUntil,
  hrDocumentExpiryState,
  hrRetentionUntil,
  supersededHrDocumentIds
} from "@timesheet/shared";

const TODAY = "2026-12-14";

describe("HR document expiry rules", () => {
  it("hrDocumentExpiryState: yesterday expired, today soon, today+30 soon, today+31 ok, null none", () => {
    expect(HR_DOCUMENT_EXPIRY_SOON_DAYS).toBe(30);
    expect([...HR_DOCUMENT_EXPIRY_STAGES]).toEqual([30, 7]);
    expect(HR_DOCUMENT_SELF_UPLOAD_CAP_MB).toBe(200);

    expect(hrDaysUntil("2026-12-13", TODAY)).toBe(-1);
    expect(hrDaysUntil(TODAY, TODAY)).toBe(0);
    expect(hrDaysUntil("2027-01-13", TODAY)).toBe(30);
    expect(hrDaysUntil("2027-01-14", TODAY)).toBe(31);
    // Whole calendar days across a leap day and a year end.
    expect(hrDaysUntil("2028-03-01", "2028-02-28")).toBe(2);
    expect(hrDaysUntil("2027-01-01", "2026-12-31")).toBe(1);
    // An impossible or malformed day throws a fixed message that never quotes the input (Date.UTC
    // alone would roll 2026-02-30 over to 2 March).
    for (const bad of ["2026-02-30", "2027-02-29", "2026-13-01", "2026-04-31", "2026-00-10", "0050-01-01", "2026-1-01", "14/12/2026", ""]) {
      expect(() => hrDaysUntil(bad, TODAY), bad).toThrow(new RangeError("Not a calendar day."));
      expect(() => hrDaysUntil(TODAY, bad), bad).toThrow(new RangeError("Not a calendar day."));
      expect(() => hrDocumentExpiryState(bad, TODAY), bad).toThrow(new RangeError("Not a calendar day."));
    }
    expect(hrDaysUntil("2028-02-29", "2028-02-28")).toBe(1);

    expect(hrDocumentExpiryState("2026-12-13", TODAY)).toBe("expired");
    expect(hrDocumentExpiryState(TODAY, TODAY)).toBe("soon");
    expect(hrDocumentExpiryState("2027-01-13", TODAY)).toBe("soon");
    expect(hrDocumentExpiryState("2027-01-14", TODAY)).toBe("ok");
    expect(hrDocumentExpiryState("2036-12-14", TODAY)).toBe("ok");
    expect(hrDocumentExpiryState(null, TODAY)).toBe("none");
  });

  it("expiryReminderDue table: 31->null, 30->30, 12->30, 12 after 30->null, 7->7, 3 after 30->7, 3 after 7->null, -1->null", () => {
    const table: Array<[number, number | null, 30 | 7 | null]> = [
      [31, null, null],
      [30, null, 30],
      [12, null, 30],
      [12, 30, null],
      [8, 30, null],
      [7, null, 7],
      [7, 30, 7],
      [3, 30, 7],
      [3, 7, null],
      [0, null, 7],
      [0, 7, null],
      [-1, null, null],
      [-1, 30, null]
    ];
    for (const [daysLeft, reminded, due] of table) expect(expiryReminderDue(daysLeft, reminded), `${daysLeft} after ${reminded}`).toBe(due);
  });

  it("supersededHrDocumentIds: the older passport is superseded by a later expiry for the same person and type; other people and types and equal dates are untouched (Review Focus 1)", () => {
    const docs = [
      // Asha's passport expires in 20 days; she uploads the renewed one (10 years).
      { id: "old-passport", userId: "asha", typeId: "passport", expiresOn: "2027-01-03" },
      { id: "new-passport", userId: "asha", typeId: "passport", expiresOn: "2036-12-01" },
      // Another person's passport with the same old date: not hers to supersede.
      { id: "ravi-passport", userId: "ravi", typeId: "passport", expiresOn: "2027-01-03" },
      // Another type of Asha's with an earlier date: a different type is never compared.
      { id: "asha-visa", userId: "asha", typeId: "visa", expiresOn: "2026-12-20" },
      // Two copies with the SAME date: neither outdates the other.
      { id: "dup-a", userId: "meera", typeId: "visa", expiresOn: "2027-06-30" },
      { id: "dup-b", userId: "meera", typeId: "visa", expiresOn: "2027-06-30" },
      // A copy with no date neither outdates nor is outdated.
      { id: "undated", userId: "meera", typeId: "permit", expiresOn: null },
      { id: "dated", userId: "meera", typeId: "permit", expiresOn: "2027-03-01" }
    ];
    expect([...supersededHrDocumentIds(docs)].sort()).toEqual(["old-passport"]);
    // Three generations: every one but the latest is superseded.
    const chain = [
      { id: "g1", userId: "asha", typeId: "passport", expiresOn: "2016-01-01" },
      { id: "g3", userId: "asha", typeId: "passport", expiresOn: "2036-01-01" },
      { id: "g2", userId: "asha", typeId: "passport", expiresOn: "2026-01-01" }
    ];
    expect([...supersededHrDocumentIds(chain)].sort()).toEqual(["g1", "g2"]);
    expect(supersededHrDocumentIds([]).size).toBe(0);
    // Several of one type: each label is a document of its own, whatever its letter case.
    const licence = { userId: "u", typeId: "licence" };
    const several = [
      { ...licence, id: "first-aid", label: "First aid", expiresOn: "2027-01-10" },
      { ...licence, id: "forklift", label: "Forklift", expiresOn: "2030-01-10" },
      { ...licence, id: "forklift-old", label: "FORKLIFT", expiresOn: "2027-01-05" },
      { ...licence, id: "unnamed", label: null, expiresOn: "2027-01-02" }
    ];
    expect([...supersededHrDocumentIds(several)]).toEqual(["forklift-old"]);
  });

  it("hrRetentionUntil: 2026-12-14 + 8 = 2034-12-14; 2028-02-29 + 1 = 2029-03-01; 2028-02-29 + 4 = 2032-02-29", () => {
    expect(hrRetentionUntil("2026-12-14", 8)).toBe("2034-12-14");
    // Never short: a 29 February that does not exist in the target year rounds UP to 1 March.
    expect(hrRetentionUntil("2028-02-29", 1)).toBe("2029-03-01");
    expect(hrRetentionUntil("2028-02-29", 4)).toBe("2032-02-29");
    expect(hrRetentionUntil("2026-12-31", 1)).toBe("2027-12-31");
    expect(hrRetentionUntil("2026-01-05", 50)).toBe("2076-01-05");
    expect(hrRetentionUntil("2026-01-05", 0)).toBe("2026-01-05");
    // Years outside 0..50 (the document types' retention maximum), or not whole, throw a fixed message.
    for (const years of [-1, 51, 1000, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => hrRetentionUntil("2026-01-05", years), String(years)).toThrow(new RangeError("Not a whole number of years from 0 to 50."));
    }
    expect(() => hrRetentionUntil("2026-02-30", 8)).toThrow(new RangeError("Not a calendar day."));
  });
});
