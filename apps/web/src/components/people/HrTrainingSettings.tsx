/** HR settings, Training: when reminders go out, and whether managers hear about late courses. */
import { useId } from "react";
import { hrTrainingSettingsSchema, type HrTrainingSettings as Settings } from "@timesheet/shared";
import { hrTrainingApi } from "../../services/hr-training-api";
import { HrModuleSettingsCard } from "./HrModuleSettingsCard";
import { HrToggleRow } from "./HrSupportSettingsShared";
import { NumberSetting } from "./NumberSetting";

const problemOf = (draft: Settings) => hrTrainingSettingsSchema.safeParse(draft).error?.issues[0]?.message ?? null;

export function HrTrainingSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const managers = useId();
  return (
    <HrModuleSettingsCard<Settings> module="training" name="Training register" readOnly={readOnly} load={hrTrainingApi.settings} save={hrTrainingApi.saveSettings} problemOf={problemOf}>
      {({ draft, set, locked }) => (
        <>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <NumberSetting label="Days before the due date to remind" help="A second reminder goes out the day after." min={1} max={60} value={draft.dueRemindDays} disabled={locked} onChange={(dueRemindDays) => set({ dueRemindDays })} />
            <NumberSetting label="Days before a certificate ends to give the course again" min={7} max={180} value={draft.expiryRemindDays} disabled={locked} onChange={(expiryRemindDays) => set({ expiryRemindDays })} />
          </div>
          <HrToggleRow id={managers} label="Also tell the manager when somebody is late" hint="The manager sees the course and the date, never the certificate." checked={draft.tellManagers} disabled={locked} onChange={(tellManagers) => set({ tellManagers })} />
        </>
      )}
    </HrModuleSettingsCard>
  );
}
