/** 7.0.0 leave policies: employment types, in the order people pick them, with their words. */
export type EmploymentType = "FULL_TIME" | "PART_TIME" | "CONTRACT" | "INTERN";

export const EMPLOYMENT_TYPE_OPTIONS: ReadonlyArray<readonly [EmploymentType, string]> = [
  ["FULL_TIME", "Full time"],
  ["PART_TIME", "Part time"],
  ["CONTRACT", "Contract"],
  ["INTERN", "Intern"]
];

/** 7.6: the gender scope of a leave type, as the editor offers it. Any other stored list shows as itself. */
export const GENDER_SCOPE_OPTIONS: ReadonlyArray<readonly [string, string]> = [
  ["ALL", "Everyone"],
  ["FEMALE", "Women only"],
  ["MALE", "Men only"]
];

const GENDER_WORDS: Record<string, string> = { FEMALE: "Women", MALE: "Men", OTHER: "Other" };

/** "Women only" / "Men only" / "Women, Other" / "" (everyone). Pure. */
export function genderScopeText(genders: readonly string[] | undefined): string {
  if (!genders?.length) return "";
  if (genders.length === 1) return `${GENDER_WORDS[genders[0]] ?? genders[0]} only`;
  return genders.map((g) => GENDER_WORDS[g] ?? g).join(", ");
}

/** The select value for a stored gender list: ALL, FEMALE, MALE, or CUSTOM for anything else. Pure. */
export function genderScopeValue(genders: readonly string[] | undefined): string {
  if (!genders?.length) return "ALL";
  if (genders.length === 1 && (genders[0] === "FEMALE" || genders[0] === "MALE")) return genders[0];
  return "CUSTOM";
}

/** "Everyone" / "Full time, Contract · 2 sites" — a policy scope in words. Pure. */
export function scopeSummary(types: readonly string[] | undefined, siteIds: readonly string[] | undefined, siteName?: (id: string) => string | undefined): string {
  const parts: string[] = [];
  if (types?.length) parts.push(types.map((t) => EMPLOYMENT_TYPE_OPTIONS.find(([v]) => v === t)?.[1] ?? t).join(", "));
  if (siteIds?.length) {
    const names = siteIds.map((id) => siteName?.(id)).filter((n): n is string => Boolean(n));
    const count = `${siteIds.length} ${siteIds.length === 1 ? "site" : "sites"}`;
    parts.push(names.length === siteIds.length ? names.join(", ") : count);
  }
  return parts.length ? parts.join(" · ") : "Everyone";
}
