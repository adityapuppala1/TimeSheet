/**
 * HRMS phase 2 (plan 2 Task 2): the pure helpers of services/hr-profile/profile-fields.ts, the masks,
 * displays and AAD every profile read, reveal and (Task 3) request goes through. Invented values only.
 */
import { describe, expect, it } from "vitest";
import { hrSensitiveChangeSchema, hrProfileSensitiveFields, type HrSensitiveChange } from "@timesheet/shared";
import {
  BANK_INDEX_PURPOSE,
  EMPLOYEE_PROFILE_ENTITY,
  bankDisplay,
  digitsOnly,
  maskSensitive,
  profileAad,
  sensitiveDisplay
} from "../../src/services/hr-profile/profile-fields.js";
import { hrAadString } from "../../src/utils/hr-crypto.js";

const BANK = { accountNumber: "000123456789", ifsc: "TEST0001234", bankName: "Test Bank", accountHolderName: "Asha Test" };

/** Sample normalised values per field (run through the shared schema so they are what a request stores). */
const SAMPLES: HrSensitiveChange[] = [
  { field: "legalName", value: "Asha Test" },
  { field: "legalName", value: "Bo" },
  { field: "dateOfBirth", value: "1990-05-14" },
  { field: "pan", value: "ABCDE1234F" },
  { field: "aadhaarLast4", value: "1234" },
  { field: "uan", value: "100200300400" },
  { field: "esiNumber", value: "1234567890" },
  { field: "bank", value: BANK },
  { field: "bank", value: { ...BANK, accountNumber: "123456789" } }
].map((c) => hrSensitiveChangeSchema.parse(c));

describe("profile-fields", () => {
  it("maskSensitive never contains the whole value, for every field", () => {
    const covered = new Set<string>();
    for (const change of SAMPLES) {
      const display = sensitiveDisplay(change);
      const masked = maskSensitive(change.field, display);
      covered.add(change.field);
      expect(masked, change.field).not.toContain(display);
      expect(masked.startsWith("XXXX"), change.field).toBe(true);
      // The raw value of a bank change never appears either (the account, the IFSC, the bank, the holder).
      if (change.field === "bank") {
        for (const part of Object.values(change.value)) expect(masked).not.toContain(part);
      } else {
        expect(masked).not.toContain(change.value);
      }
    }
    expect([...covered].sort()).toEqual([...hrProfileSensitiveFields].sort());
  });

  it("bank masks to XXXX + the account's last 4 and hides IFSC, bank and holder", () => {
    const display = bankDisplay(BANK);
    expect(maskSensitive("bank", display)).toBe("XXXX6789");
    const masked = maskSensitive("bank", display);
    expect(masked).not.toContain("TEST0001234");
    expect(masked).not.toContain("Test Bank");
    expect(masked).not.toContain("Asha");
  });

  it("dateOfBirth masks to XXXX-MM-DD", () => {
    expect(maskSensitive("dateOfBirth", "1990-05-14")).toBe("XXXX-05-14");
    // Anything that is not a date shows nothing.
    expect(maskSensitive("dateOfBirth", "not a date")).toBe("XXXX");
  });

  it("the other fields use maskLast4", () => {
    expect(maskSensitive("pan", "ABCDE1234F")).toBe("XXXX234F");
    expect(maskSensitive("uan", "100200300400")).toBe("XXXX0400");
    expect(maskSensitive("aadhaarLast4", "1234")).toBe("XXXX34");
    expect(maskSensitive("legalName", "Asha Test")).toBe("XXXXTest");
  });

  it("profileAad takes the orgId it is given and refuses an empty part (hrAadString)", () => {
    const aad = profileAad("org-1", "user-1", "pan");
    expect(aad).toEqual({ orgId: "org-1", entity: EMPLOYEE_PROFILE_ENTITY, id: "user-1", field: "pan" });
    expect(hrAadString(aad)).toBe("org-1|EmployeeProfile|user-1|pan");
    expect(profileAad("org-2", "user-1", "bankAccount").orgId).toBe("org-2");
    expect(() => profileAad("", "user-1", "pan")).toThrow();
    expect(() => profileAad("org-1", "", "uan")).toThrow();
    expect(() => profileAad("org|1", "user-1", "pan")).toThrow();
  });

  it("bankDisplay and sensitiveDisplay are stable for the same input", () => {
    expect(bankDisplay(BANK)).toBe("000123456789 · TEST0001234 · Test Bank · Asha Test");
    expect(bankDisplay({ ...BANK })).toBe(bankDisplay(BANK));
    expect(sensitiveDisplay({ field: "bank", value: BANK })).toBe(bankDisplay(BANK));
    expect(sensitiveDisplay({ field: "pan", value: "ABCDE1234F" })).toBe("ABCDE1234F");
    expect(sensitiveDisplay({ field: "dateOfBirth", value: "1990-05-14" })).toBe("1990-05-14");
  });

  it("digitsOnly keeps digits only, and the bank index purpose is fixed", () => {
    expect(digitsOnly("0001 2345-6789")).toBe("000123456789");
    expect(digitsOnly("abc")).toBe("");
    expect(BANK_INDEX_PURPOSE).toBe("bankAccount");
  });
});
