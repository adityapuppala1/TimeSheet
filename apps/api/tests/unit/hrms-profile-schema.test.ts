/**
 * HRMS phase 2, Task 1: the shared profile contract (`@timesheet/shared` hrms-profile.ts).
 *
 * The shared package has no test runner, so the API tier pins it: the web validates with these same
 * schemas before sending and the API parses with them again, so a rule that drifts here drifts in both.
 *
 * Review Focus 1: a full Aadhaar number pasted into the last-4 field is refused with the fixed message,
 * and no issue (message, path or anything else zod reports) carries the digits. Every refusal message
 * is fixed text that never quotes the input. All data here is invented.
 */
import { describe, expect, it } from "vitest";
import {
  HR_AADHAAR_FULL_MESSAGE,
  HR_EMERGENCY_CONTACTS_MAX,
  HR_PROFILE_FIELD_LABELS,
  hrProfileSensitiveFields,
  hrProfileUpdateSchema,
  hrSensitiveChangeSchema
} from "@timesheet/shared";

const BANK = { accountNumber: "0001 2345-6789", ifsc: " sbin0001234 ", bankName: "Test Bank", accountHolderName: "  Asha   Test " };

function issues(input: unknown) {
  const result = hrSensitiveChangeSchema.safeParse(input);
  expect(result.success, JSON.stringify(input)).toBe(false);
  return result.success ? [] : result.error.issues;
}

const parsed = (input: unknown) => hrSensitiveChangeSchema.parse(input);

describe("hrSensitiveChangeSchema", () => {
  it("labels every sensitive field", () => {
    expect(Object.keys(HR_PROFILE_FIELD_LABELS).sort()).toEqual([...hrProfileSensitiveFields].sort());
    expect([...hrProfileSensitiveFields]).toEqual(["legalName", "dateOfBirth", "pan", "aadhaarLast4", "uan", "esiNumber", "bank"]);
  });

  it("normalises PAN, IFSC, UAN and the account number, and refuses each malformed value", () => {
    expect(parsed({ field: "pan", value: " abcde1234f " })).toEqual({ field: "pan", value: "ABCDE1234F" });
    expect(parsed({ field: "uan", value: "1000 0000 0001" })).toEqual({ field: "uan", value: "100000000001" });
    expect(parsed({ field: "bank", value: BANK })).toEqual({
      field: "bank",
      value: { accountNumber: "000123456789", ifsc: "SBIN0001234", bankName: "Test Bank", accountHolderName: "Asha Test" }
    });

    for (const pan of ["ABCD1234F", "ABCDE12345", "12345ABCDE", "ABCDE1234FF", ""]) issues({ field: "pan", value: pan });
    for (const uan of ["12345678901", "1234567890123", "1234567890AB"]) issues({ field: "uan", value: uan });
    for (const accountNumber of ["12345678", "1234567890123456789", "00012345678X"]) issues({ field: "bank", value: { ...BANK, accountNumber } });
    for (const ifsc of ["SBIN1001234", "SBI00001234", "SBIN000123", "SBIN00012345"]) issues({ field: "bank", value: { ...BANK, ifsc } });
    // Bank details change together, all four or nothing; and the object is strict.
    issues({ field: "bank", value: { accountNumber: "000123456789" } });
    issues({ field: "bank", value: { ...BANK, branch: "Main" } });
    // The discriminated union is strict too: no unknown field and no extra key.
    issues({ field: "designation", value: "Engineer" });
    issues({ field: "pan", value: "ABCDE1234F", orgId: "org-evil" });
  });

  it("refuses a 12-digit Aadhaar, spaced or hyphenated, with HR_AADHAAR_FULL_MESSAGE, and no issue message contains a digit run", () => {
    for (const value of ["123456789012", "1234 5678 9012", "1234-5678-9012", " 1234 - 5678 - 9012 "]) {
      const found = issues({ field: "aadhaarLast4", value });
      expect(found.map((i) => i.message)).toEqual([HR_AADHAAR_FULL_MESSAGE]);
      const serialised = JSON.stringify(found);
      expect(serialised).not.toMatch(/\d{2,}/);
      for (const part of ["1234", "5678", "9012"]) expect(serialised).not.toContain(part);
    }
    expect(HR_AADHAAR_FULL_MESSAGE).not.toMatch(/\d{2,}/);
    for (const value of ["123", "12345", "12a4", "", "12345678901"]) {
      const found = issues({ field: "aadhaarLast4", value });
      expect(found.map((i) => i.message)).toEqual(["Enter the last 4 digits of your Aadhaar number."]);
      expect(JSON.stringify(found)).not.toMatch(/\d{2,}/);
    }
  });

  it("accepts exactly 4 Aadhaar digits", () => {
    expect(parsed({ field: "aadhaarLast4", value: "9012" })).toEqual({ field: "aadhaarLast4", value: "9012" });
    expect(parsed({ field: "aadhaarLast4", value: " 90-12 " })).toEqual({ field: "aadhaarLast4", value: "9012" });
  });

  it("refuses a bank name containing '·' and a legal name starting with a digit", () => {
    issues({ field: "bank", value: { ...BANK, bankName: "Test · Bank" } });
    issues({ field: "legalName", value: "1Asha Test" });
    issues({ field: "legalName", value: "A" });
    issues({ field: "legalName", value: "Asha_Test" });
    issues({ field: "legalName", value: "x".repeat(121) });
    issues({ field: "bank", value: { ...BANK, accountHolderName: "9 Test" } });
    expect(parsed({ field: "legalName", value: "  Asha   D'Souza-Test Jr. " })).toEqual({ field: "legalName", value: "Asha D'Souza-Test Jr." });
    expect(parsed({ field: "legalName", value: "Ásha Tëst" })).toEqual({ field: "legalName", value: "Ásha Tëst" });
    // No refusal quotes the input back.
    const found = issues({ field: "legalName", value: "1Secret Name" });
    expect(JSON.stringify(found)).not.toContain("Secret");
  });

  it("refuses a date of birth before 1900 or not a real day", () => {
    expect(parsed({ field: "dateOfBirth", value: "1990-02-28" })).toEqual({ field: "dateOfBirth", value: "1990-02-28" });
    expect(parsed({ field: "dateOfBirth", value: "2000-02-29" })).toEqual({ field: "dateOfBirth", value: "2000-02-29" });
    expect(parsed({ field: "dateOfBirth", value: "1900-01-01" })).toEqual({ field: "dateOfBirth", value: "1900-01-01" });
    for (const value of ["1899-12-31", "1990-02-30", "1990-13-01", "1900-02-29", "1990-2-3", "28/02/1990", "1990-02-28T00:00:00Z"]) {
      issues({ field: "dateOfBirth", value });
    }
  });
});

describe("hrProfileUpdateSchema", () => {
  const ADDRESS = { line1: "1 Test Street", line2: null, city: "Testville", state: null, postalCode: "500001", country: "India" };
  const CONTACT = { name: "Ravi Test", relationship: "Brother", phone: "+91 90000 00000" };

  it("hrProfileUpdateSchema is strict, lets null clear, and caps emergency contacts at 3", () => {
    expect(hrProfileUpdateSchema.parse({})).toEqual({});
    expect(
      hrProfileUpdateSchema.parse({
        personalEmail: null,
        currentAddress: null,
        permanentAddress: null,
        bloodGroup: null,
        maritalStatus: null,
        nationality: null,
        noticePeriodDays: null
      })
    ).toEqual({
      personalEmail: null,
      currentAddress: null,
      permanentAddress: null,
      bloodGroup: null,
      maritalStatus: null,
      nationality: null,
      noticePeriodDays: null
    });
    expect(hrProfileUpdateSchema.parse({ personalEmail: " Asha.Test@Example.COM ", currentAddress: ADDRESS, emergencyContacts: [CONTACT] })).toEqual({
      personalEmail: "asha.test@example.com",
      currentAddress: ADDRESS,
      emergencyContacts: [CONTACT]
    });
    expect(hrProfileUpdateSchema.parse({ emergencyContacts: [] })).toEqual({ emergencyContacts: [] });

    // Strict: unknown keys, sensitive fields and nested extras are refused, never stripped.
    for (const body of [{ legalName: "Asha Test" }, { pan: "ABCDE1234F" }, { userId: "someone-else" }, { currentAddress: { ...ADDRESS, extra: 1 } }]) {
      expect(hrProfileUpdateSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
    expect(HR_EMERGENCY_CONTACTS_MAX).toBe(3);
    expect(hrProfileUpdateSchema.safeParse({ emergencyContacts: [CONTACT, CONTACT, CONTACT] }).success).toBe(true);
    expect(hrProfileUpdateSchema.safeParse({ emergencyContacts: [CONTACT, CONTACT, CONTACT, CONTACT] }).success).toBe(false);
    expect(hrProfileUpdateSchema.safeParse({ emergencyContacts: [{ ...CONTACT, extra: true }] }).success).toBe(false);
  });

  it("refuses each malformed low-risk value", () => {
    const bad: Record<string, unknown>[] = [
      { personalEmail: "not-an-email" },
      { personalEmail: `${"a".repeat(250)}@x.io` },
      { currentAddress: { ...ADDRESS, line1: "" } },
      { currentAddress: { ...ADDRESS, city: "" } },
      { currentAddress: { ...ADDRESS, country: "I" } },
      { currentAddress: { ...ADDRESS, postalCode: "1".repeat(21) } },
      { emergencyContacts: [{ ...CONTACT, phone: "call me" }] },
      { emergencyContacts: [{ ...CONTACT, name: "R" }] },
      { emergencyContacts: [{ ...CONTACT, relationship: "" }] },
      { bloodGroup: "C+" },
      { maritalStatus: "COMPLICATED" },
      { nationality: "x".repeat(61) },
      { noticePeriodDays: -1 },
      { noticePeriodDays: 366 },
      { noticePeriodDays: 30.5 },
      { noticePeriodDays: "30" },
      { emergencyContacts: null }
    ];
    for (const body of bad) expect(hrProfileUpdateSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    expect(hrProfileUpdateSchema.parse({ bloodGroup: "AB-", maritalStatus: "MARRIED", noticePeriodDays: 0 })).toEqual({
      bloodGroup: "AB-",
      maritalStatus: "MARRIED",
      noticePeriodDays: 0
    });
  });

  it("stores a blank optional text (after trimming) as null, never as an empty string", () => {
    const out = hrProfileUpdateSchema.parse({ currentAddress: { ...ADDRESS, line2: "   ", state: "", postalCode: " 500001 " }, nationality: "  " });
    expect(out.currentAddress).toEqual({ ...ADDRESS, line2: null, state: null, postalCode: "500001" });
    expect(out.nationality).toBeNull();
  });

  it("a phone needs at least 7 digits, whatever punctuation surrounds them", () => {
    for (const phone of ["(((   )))", "+1 (23) 45-6", "--------", "123 456"]) {
      expect(hrProfileUpdateSchema.safeParse({ emergencyContacts: [{ ...CONTACT, phone }] }).success, phone).toBe(false);
    }
    for (const phone of ["1234567", "+91 90000 00000", "(040) 123-4567"]) {
      expect(hrProfileUpdateSchema.safeParse({ emergencyContacts: [{ ...CONTACT, phone }] }).success, phone).toBe(true);
    }
  });

  it("NFC: stores a decomposed name the same as its precomposed form", () => {
    const decomposed = "Jose\u0301 Test"; // e + combining acute
    const precomposed = "Jos\u00e9 Test";
    expect(decomposed).not.toBe(precomposed);
    expect(parsed({ field: "legalName", value: decomposed })).toEqual({ field: "legalName", value: precomposed });
    const contact = hrProfileUpdateSchema.parse({ emergencyContacts: [{ ...CONTACT, name: ` ${decomposed} ` }] });
    expect(contact.emergencyContacts?.[0]?.name).toBe(precomposed);
  });
});
