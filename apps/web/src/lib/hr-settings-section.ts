/** The People (HR) settings sections, chosen by the `section` search param. */
export const HR_SETTINGS_SECTIONS = ["modules", "numbering", "chains", "policies", "periods", "hiring", "interviews", "services", "joining", "probation", "exits", "encashment", "performance", "celebrations", "announcements", "surveys", "training", "learning", "helpdesk", "private", "assets", "expenses", "pay", "salary", "benefits"] as const;
export type HrSettingsSection = (typeof HR_SETTINGS_SECTIONS)[number];

/** Where HR settings live (Workspace settings: super admins and HR Admins). AI switches are on the AI tab, for super admins only. */
export function hrSettingsHref(section?: string | null): string {
  if (section === "ai") return "/app/settings?tab=ai&section=capabilities&area=people";
  return section ? `/app/settings?tab=people&section=${encodeURIComponent(section)}` : "/app/settings?tab=people";
}
