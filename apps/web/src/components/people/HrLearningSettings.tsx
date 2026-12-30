/** HR settings, Learning courses: what a new quiz starts with, whether answers are shown, and suggestions by managers. */
import { useId } from "react";
import { hrLearningSettingsSchema, type HrLearningSettings as Settings } from "@timesheet/shared";
import { hrLearningApi } from "../../services/hr-learning-api";
import { Input } from "../ui/input";
import { HrModuleSettingsCard } from "./HrModuleSettingsCard";
import { HrToggleRow } from "./HrSupportSettingsShared";
import { NumberSetting } from "./NumberSetting";
import { HrField } from "./hr-org-ui";

const problemOf = (draft: Settings) => hrLearningSettingsSchema.safeParse(draft).error?.issues[0]?.message ?? null;

export function HrLearningSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const show = useId();
  const suggest = useId();
  return (
    <HrModuleSettingsCard<Settings> module="learning" name="Learning courses" readOnly={readOnly} load={hrLearningApi.settings} save={hrLearningApi.saveSettings} problemOf={problemOf}>
      {({ draft, set, locked }) => (
        <>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <NumberSetting label="Percent to pass a new quiz" min={1} max={100} value={draft.passPercent} disabled={locked} onChange={(passPercent) => set({ passPercent })} />
            <HrField label="Attempts of a new quiz" help="1 to 20. Empty: as many as they like.">
              {(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={20} className="min-h-[44px] sm:max-w-32" disabled={locked} value={draft.attempts === null || Number.isNaN(draft.attempts) ? "" : draft.attempts} onChange={(e) => set({ attempts: e.target.value === "" ? null : Number(e.target.value) })} />}
            </HrField>
          </div>
          <HrToggleRow id={show} label="Show the correct answers after a passed quiz" hint="After the last failed attempt it shows which questions were wrong, never the right answers." checked={draft.showAnswers} disabled={locked} onChange={(showAnswers) => set({ showAnswers })} />
          <HrToggleRow id={suggest} label="Managers may suggest courses" hint="To people who report to them. The person accepts or declines." checked={draft.managerSuggestions} disabled={locked} onChange={(managerSuggestions) => set({ managerSuggestions })} />
        </>
      )}
    </HrModuleSettingsCard>
  );
}
