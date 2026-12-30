/** HR settings, Benefits: how long new joiners and people with a life event may choose, the currency, and the window notice. */
import { useId } from "react";
import { HR_BENEFIT_NO_MEDICAL_NOTE, hrBenefitSettingsSchema, type HrBenefitSettings as Settings } from "@timesheet/shared";
import { hrBenefitsApi } from "../../services/hr-benefits-api";
import { Input } from "../ui/input";
import { HrModuleSettingsCard } from "./HrModuleSettingsCard";
import { HrToggleRow } from "./HrSupportSettingsShared";
import { NumberSetting } from "./NumberSetting";
import { HrField, HrReadOnlyNote } from "./hr-org-ui";

const problemOf = (draft: Settings) => hrBenefitSettingsSchema.safeParse(draft).error?.issues[0]?.message ?? null;

export function HrBenefitSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const tell = useId();
  return (
    <HrModuleSettingsCard<Settings> module="benefits" name="Benefits" readOnly={readOnly} load={hrBenefitsApi.settings} save={hrBenefitsApi.saveSettings} problemOf={problemOf}>
      {({ draft, set, locked }) => (
        <>
          <HrReadOnlyNote>{HR_BENEFIT_NO_MEDICAL_NOTE}</HrReadOnlyNote>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <NumberSetting label="Days a new joiner has to choose" help="Counted from the start date." min={1} max={180} value={draft.newJoinerDays} disabled={locked} onChange={(newJoinerDays) => set({ newJoinerDays })} />
            <NumberSetting label="Days to choose after a life event" min={1} max={180} value={draft.lifeEventDays} disabled={locked} onChange={(lifeEventDays) => set({ lifeEventDays })} />
            <HrField label="Currency" help="For new costs. Three letters, such as INR.">{(p) => <Input {...p} maxLength={3} className="uppercase sm:max-w-32" disabled={locked} value={draft.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />}</HrField>
          </div>
          <HrToggleRow id={tell} label="Tell people when a yearly window opens" hint="Everybody a plan is open to gets a notice and an email." checked={draft.tellWindowOpens} disabled={locked} onChange={(tellWindowOpens) => set({ tellWindowOpens })} />
        </>
      )}
    </HrModuleSettingsCard>
  );
}
