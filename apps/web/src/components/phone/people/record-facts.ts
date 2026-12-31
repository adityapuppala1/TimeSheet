/** What a record says, as label and words. Masked fields are not here: they stay in their own rows, by their own rules. */
import type { HrAddress, HrProfileView } from "@timesheet/shared";

export function formatAddress(a: HrAddress | null): string {
  if (!a) return "Not added";
  return [a.line1, a.line2, a.city, a.state, a.postalCode, a.country].filter((p) => p && p.trim() !== "").join(", ");
}

const words = (v: string) => (v.length <= 3 ? v : v.charAt(0) + v.slice(1).toLowerCase());

export function personalFacts(view: HrProfileView): Array<[string, string]> {
  return [
    ["Personal email", view.personalEmail ?? "Not added"],
    ["Nationality", view.nationality ?? "Not added"],
    ["Blood group", view.bloodGroup ?? "Not added"],
    ["Marital status", view.maritalStatus ? words(view.maritalStatus) : "Not added"],
    ["Notice period", view.noticePeriodDays === null ? "Not set" : `${view.noticePeriodDays} days`]
  ];
}

export function contactFacts(view: HrProfileView): Array<[string, string]> {
  const contacts = view.emergencyContacts.map((c) => `${c.name} (${c.relationship}), ${c.phone}`).join("; ");
  return [
    ["Current address", formatAddress(view.currentAddress)],
    ["Permanent address", formatAddress(view.permanentAddress)],
    ["Emergency contacts", contacts || "None added"],
    ["Work phone", view.phoneNumber ?? "Not added"]
  ];
}
