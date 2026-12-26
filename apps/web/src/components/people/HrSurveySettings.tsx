/** HR settings, Surveys: whether a new one starts anonymous, and the reminders. */
import { useId } from "react";
import { hrSurveySettingsSchema, type HrSurveySettings as Settings } from "@timesheet/shared";
import { hrSurveysApi } from "../../services/hr-surveys-api";
import { HrModuleSettingsCard } from "./HrModuleSettingsCard";
import { HrToggleRow } from "./HrSupportSettingsShared";
import { NumberSetting } from "./NumberSetting";

const problemOf = (draft: Settings) => hrSurveySettingsSchema.safeParse(draft).error?.issues[0]?.message ?? null;

export function HrSurveySettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const anonymous = useId();
  return (
    <HrModuleSettingsCard<Settings> module="surveys" name="Surveys" readOnly={readOnly} load={hrSurveysApi.settings} save={hrSurveysApi.saveSettings} problemOf={problemOf}>
      {({ draft, set, locked }) => (
        <>
          <HrToggleRow id={anonymous} label="A new survey starts as anonymous" hint="HR can change it for each survey until it opens." checked={draft.anonymousByDefault} disabled={locked} onChange={(anonymousByDefault) => set({ anonymousByDefault })} />
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <NumberSetting label="Days between reminders to answer" min={1} max={30} value={draft.remindEveryDays} disabled={locked} onChange={(remindEveryDays) => set({ remindEveryDays })} />
            <NumberSetting label="Reminders for each person, at most" help="0 sends none." min={0} max={5} value={draft.remindTimes} disabled={locked} onChange={(remindTimes) => set({ remindTimes })} />
          </div>
          <p className="text-xs text-muted-foreground">Results are never shown for fewer than 5 answers. That can't be changed.</p>
        </>
      )}
    </HrModuleSettingsCard>
  );
}
