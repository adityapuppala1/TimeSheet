import { useQuery } from "@tanstack/react-query";
import { api } from "../../../services/api";
import type { AttendanceSettings } from "../../../services/attendance-api";
import type { SettingsDraft } from "../../../lib/attendance-settings-model";
import { StagedToggle } from "../../../pages/settings/attendance-fields";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { CardError, SectionCard } from "../attendance-ui";
import { minuteText, type ShiftRow } from "../Shifts";
import { runInBackground } from "../../../lib/run-in-background";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

interface Props {
  values: AttendanceSettings;
  disabled: boolean;
  changed: (key: "rosterEnabled" | "rosterSwapsEnabled") => boolean;
  stage: (patch: SettingsDraft) => void;
  onManageShifts: () => void;
}

/** The shifts a planner can put on the board. Editing them stays in the Shifts section. */
function RosterShifts({ onManageShifts }: Readonly<{ onManageShifts: () => void }>) {
  const query = useQuery({
    queryKey: ["attendance-admin", "shifts"],
    queryFn: async () => (await api.get<{ shifts: ShiftRow[] }>("/attendance/admin/shifts")).data
  });
  const shifts = query.data?.shifts ?? [];
  return (
    <SectionCard
      title="Shifts used by the roster"
      headingId="roster-shifts"
      action={
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={onManageShifts}>
          Manage shifts
        </Button>
      }
    >
      {query.isLoading && <Skeleton className="h-24 w-full" />}
      {query.isError && <CardError message="The shifts could not be loaded." onRetry={() => runInBackground(query.refetch())} />}
      {query.data && shifts.length === 0 && <p className="text-sm text-muted-foreground">No shifts yet. Add one before planning a week.</p>}
      {shifts.length > 0 && (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th scope="col" className="py-2 pr-3 font-medium">Shift</th>
                <th scope="col" className="py-2 pr-3 font-medium">Hours</th>
                <th scope="col" className="py-2 pr-3 font-medium">Break</th>
                <th scope="col" className="py-2 font-medium">Days</th>
              </tr>
            </thead>
            <tbody>
              {shifts.map((s) => (
                <tr key={s.id} className="border-b border-border last:border-0">
                  <th scope="row" className="py-2 pr-3 text-left font-medium text-foreground">{s.name}</th>
                  <td className="py-2 pr-3 tabular-nums">{`${minuteText(s.startMinute)}–${minuteText(s.endMinute)}`}</td>
                  <td className="py-2 pr-3 tabular-nums">{s.breakMinutes ? `${s.breakMinutes} min` : "None"}</td>
                  <td className="py-2">{[...s.workingDays].sort((a, b) => a - b).map((d) => DAYS[d]).join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SectionCard>
  );
}

/** Attendance settings → Roster (phase 9). Shown only once the server sends the two roster switches. */
export function RosterSettingsSection({ values, disabled, changed, stage, onManageShifts }: Readonly<Props>) {
  return (
    <div className="grid min-w-0 gap-4">
      <SectionCard title="Weekly roster" headingId="roster-switches">
        <StagedToggle
          id="att-roster"
          label="Use a weekly roster"
          hint="Managers plan the week for the people who report to them."
          checked={Boolean(values.rosterEnabled)}
          disabled={disabled}
          changed={changed("rosterEnabled")}
          onChange={(v) => stage({ rosterEnabled: v })}
        />
        <StagedToggle
          id="att-roster-swaps"
          label="Allow shift swaps"
          hint="Two people agree, then the manager approves."
          checked={Boolean(values.rosterSwapsEnabled)}
          disabled={disabled || !values.rosterEnabled}
          changed={changed("rosterSwapsEnabled")}
          onChange={(v) => stage({ rosterSwapsEnabled: v })}
        />
      </SectionCard>
      <RosterShifts onManageShifts={onManageShifts} />
      <SectionCard title="What a published day does" headingId="roster-effect">
        <ul className="grid list-disc gap-1 pl-5 text-sm text-muted-foreground">
          <li>It comes before the person’s usual shift for lateness, absence, overtime and the payroll export.</li>
          <li>Holidays and approved leave still win.</li>
          <li>Past days never change, even if the shift is edited or the roster is switched off.</li>
        </ul>
      </SectionCard>
    </div>
  );
}
