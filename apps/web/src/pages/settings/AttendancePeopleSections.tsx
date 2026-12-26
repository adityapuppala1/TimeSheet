/**
 * The three People (HR) settings that the attendance settings API stores: probation, exit
 * encashment and birthdays/work anniversaries.
 *
 * WHY THEY DO NOT WAIT FOR PEOPLE (HR): a workspace can use any of them with the HR module off, so
 * they are read from the attendance settings alone and stay reachable whatever HR says.
 */
import { Cake, Lock, UserCheck, Wallet } from "lucide-react";
import type { ReactNode } from "react";
import { CardError } from "../../components/attendance/attendance-ui";
import type { BoardSection } from "../../components/settings/settings-board";
import type { SectionState } from "../../components/settings/settings-sections";
import { Skeleton } from "../../components/ui/skeleton";
import { runInBackground } from "../../lib/run-in-background";
import type { AttendanceSettings } from "../../services/attendance-api";
import { StagedToggle } from "./attendance-fields";
import { useStagedAttendance } from "./attendance-staged";
import { ExitEncashmentField, ProbationFields } from "./HrPolicySections";

function Note({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <p className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
      <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}

export function useAttendancePeopleSections(readOnly: boolean, onRefused: (sectionId: string) => void) {
  const staged = useStagedAttendance({ readOnly, onRefused });
  const { config, values, dirtySections, disabled, changed, stage, leaveEntitled } = staged;
  const hrEntitled = Boolean(config.data?.entitlements?.hrPoliciesEnabled);

  const body = (render: (v: AttendanceSettings) => ReactNode) => () => {
    if (config.isLoading) return <Skeleton className="h-40 w-full" />;
    if (!values) return <CardError message="These settings could not be loaded." onRetry={() => runInBackground(config.refetch())} />;
    if (!config.data?.entitlements?.attendanceEnabled) return <Note>This needs Attendance & Leave, which is not in your plan. Ask your platform administrator to change the plan.</Note>;
    return render(values);
  };

  const status = (id: string, on: boolean): { state: SectionState; stateLabel: string } => {
    if (dirtySections.has(id)) return { state: "attention", stateLabel: "Unsaved changes" };
    return on ? { state: "live", stateLabel: "On" } : { state: "off", stateLabel: "Off" };
  };

  const sections: BoardSection[] = [
    {
      id: "probation",
      group: "Probation and leaving",
      name: "Probation tracking",
      blurb: "Whether probation is tracked, how long it lasts and when the reminder goes out.",
      Icon: UserCheck,
      ...status("probation", Boolean(values?.probationEnabled)),
      render: body((v) => <ProbationFields values={v} disabled={disabled} changed={changed} stage={stage} entitled={hrEntitled} />)
    },
    {
      id: "encashment",
      group: "Probation and leaving",
      name: "Exit encashment",
      blurb: "How many unused leave days would be paid out when someone leaves.",
      Icon: Wallet,
      ...status("encashment", values?.exitEncashmentMaxDays != null),
      render: body((v) =>
        leaveEntitled ? <ExitEncashmentField values={v} disabled={disabled} changed={changed} stage={stage} entitled={hrEntitled} /> : <Note>Exit encashment pays out leave days, and leave is not in this plan.</Note>
      )
    },
    {
      id: "celebrations",
      group: "Performance and culture",
      name: "Birthdays and anniversaries",
      blurb: "The this-week strip and the Celebrations page.",
      Icon: Cake,
      ...status("celebrations", Boolean(values?.celebrationsEnabled)),
      render: body((v) => (
        <StagedToggle
          id="att-celebrations"
          label="Show birthdays and work anniversaries this week"
          hint="Off by default. A small strip on the Dashboard and the Team leave calendar, for the people each person can already see in the team view. Day and month only, never a year or an age; people can opt out on their Profile. Admins set join dates in User management."
          checked={v.celebrationsEnabled}
          disabled={disabled}
          changed={changed("celebrationsEnabled")}
          onChange={(on) => stage({ celebrationsEnabled: on })}
        />
      ))
    }
  ];

  return { sections, bar: staged.bar, dialog: staged.dialog };
}
