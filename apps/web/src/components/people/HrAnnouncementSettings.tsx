/** HR settings, Announcements: reminders to confirm, and whether a new one starts with an email. */
import { useId } from "react";
import { hrAnnouncementSettingsSchema, type HrAnnouncementSettings as Settings } from "@timesheet/shared";
import { hrAnnouncementsApi } from "../../services/hr-announcements-api";
import { HrModuleSettingsCard } from "./HrModuleSettingsCard";
import { HrToggleRow } from "./HrSupportSettingsShared";
import { NumberSetting } from "./NumberSetting";

const problemOf = (draft: Settings) => hrAnnouncementSettingsSchema.safeParse(draft).error?.issues[0]?.message ?? null;

export function HrAnnouncementSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const email = useId();
  return (
    <HrModuleSettingsCard<Settings> module="announcements" name="Announcements" readOnly={readOnly} load={hrAnnouncementsApi.settings} save={hrAnnouncementsApi.saveSettings} problemOf={problemOf}>
      {({ draft, set, locked }) => (
        <>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <NumberSetting label="Days between reminders to confirm" min={1} max={30} value={draft.remindAfterDays} disabled={locked} onChange={(remindAfterDays) => set({ remindAfterDays })} />
            <NumberSetting label="Reminders for each person, at most" help="0 sends none." min={0} max={10} value={draft.remindTimes} disabled={locked} onChange={(remindTimes) => set({ remindTimes })} />
          </div>
          <HrToggleRow id={email} label="A new announcement also sends an email" hint="HR can change it for each announcement." checked={draft.emailByDefault} disabled={locked} onChange={(emailByDefault) => set({ emailByDefault })} />
        </>
      )}
    </HrModuleSettingsCard>
  );
}
