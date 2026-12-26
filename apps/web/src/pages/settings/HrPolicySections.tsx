/**
 * The HR policy sections of the Attendance & Leave settings tab (7.6): work from home, probation and
 * exit encashment. They are STAGED with the rest of the tab like every other setting here.
 *
 * WHY LOCKED, NOT HIDDEN: the plan capability `hrPoliciesEnabled` gates turning any of these on
 * (the API answers 403). Without it the controls stay visible but disabled, with one line that says
 * why, so an admin can see what the plan would add.
 */
import { Lock } from "lucide-react";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { toast } from "../../components/ui/toaster";
import { EXIT_ENCASHMENT_DAYS, PROBATION_MONTHS, PROBATION_REMINDER_DAYS, WFH_DAYS_PER_QUARTER, WORK_MODE_LABEL } from "../../lib/attendance-settings-model";
import type { AttendanceSettings, WorkMode } from "../../services/attendance-api";
import { useAuthStore } from "../../store/auth";
import { StagedNumber, StagedSegment, StagedToggle } from "./attendance-fields";

type Stage = (patch: Partial<AttendanceSettings>) => void;

const WORK_MODES = Object.keys(WORK_MODE_LABEL) as WorkMode[];

export function HrPlanNote({ entitled }: Readonly<{ entitled: boolean }>) {
  if (entitled) return null;
  return (
    <p className="flex items-center gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground" data-testid="hr-plan-note">
      <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
      HR policies are not in your plan. You can see the options, but nothing here can be switched on until your platform administrator adds them.
    </p>
  );
}

export function WfhFields({
  values,
  disabled,
  changed,
  stage,
  entitled
}: Readonly<{ values: AttendanceSettings; disabled: boolean; changed: (k: keyof AttendanceSettings) => boolean; stage: Stage; entitled: boolean }>) {
  // A locked plan can still turn a policy OFF (the API only refuses turning one on).
  const lockOn = disabled || !entitled;
  const superAdmin = useAuthStore((s) => s.user?.role === "SUPER_ADMIN");
  const modes = values.wfhWorkModes ?? [];
  const toggleMode = (mode: WorkMode, on: boolean) => {
    const next = WORK_MODES.filter((m) => (m === mode ? on : modes.includes(m)));
    if (next.length > 0) stage({ wfhWorkModes: next });
  };
  return (
    <div className="grid min-w-0 gap-4">
      <HrPlanNote entitled={entitled} />
      <StagedToggle
        id="att-wfh"
        label="Work from home requests"
        hint="Off by default. People ask for work-from-home days against a quarterly quota. Approved days are not leave."
        checked={values.wfhEnabled}
        disabled={values.wfhEnabled ? disabled : lockOn}
        changed={changed("wfhEnabled")}
        onChange={(v) => stage({ wfhEnabled: v })}
      >
        <StagedNumber
          id="att-wfh-quota"
          label="Days a quarter"
          hint="Calendar quarters. Zero means no allowance: every request is over quota."
          value={values.wfhDaysPerQuarter}
          min={WFH_DAYS_PER_QUARTER.min}
          max={WFH_DAYS_PER_QUARTER.max}
          disabled={disabled}
          onChange={(v) => stage({ wfhDaysPerQuarter: v })}
        />
        <fieldset className="grid gap-2" disabled={disabled}>
          <legend className="text-sm font-medium">Eligible work modes</legend>
          <p className="text-xs text-muted-foreground">Only people whose work mode is ticked can ask. Set each person's work mode in User management. Keep at least one.</p>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {WORK_MODES.map((m) => (
              <div key={m} className="flex items-center gap-2">
                <Checkbox id={`att-wfh-mode-${m}`} checked={modes.includes(m)} disabled={disabled} onCheckedChange={(c) => toggleMode(m, c === true)} />
                <Label htmlFor={`att-wfh-mode-${m}`}>{WORK_MODE_LABEL[m]}</Label>
              </div>
            ))}
          </div>
        </fieldset>
        <StagedToggle
          id="att-wfh-approval"
          label="Requests need approval"
          hint={`Off: a request inside the quota is approved at once. On: an approver decides.${superAdmin ? "" : " Only a super admin can change this."}`}
          checked={values.wfhRequiresApproval}
          disabled={disabled || !superAdmin}
          changed={changed("wfhRequiresApproval")}
          onChange={(v) => stage({ wfhRequiresApproval: v })}
        />
        <StagedSegment
          label="When a request is over the quota"
          hint="Block refuses it. Allow and flag lets it through and marks it for the approver."
          value={values.wfhOverQuotaRule}
          disabled={disabled}
          onChange={(v) => stage({ wfhOverQuotaRule: v })}
          options={[
            { value: "BLOCK", label: "Block" },
            { value: "ALLOW_FLAGGED", label: "Allow and flag" }
          ]}
        />
      </StagedToggle>
    </div>
  );
}

export function ProbationFields({
  values,
  disabled,
  changed,
  stage,
  entitled
}: Readonly<{ values: AttendanceSettings; disabled: boolean; changed: (k: keyof AttendanceSettings) => boolean; stage: Stage; entitled: boolean }>) {
  const lockOn = disabled || !entitled;
  return (
    <div className="grid min-w-0 gap-4">
      <HrPlanNote entitled={entitled} />
      <StagedToggle
        id="att-probation"
        label="Track probation"
        hint="Off by default. A new joiner's probation ends a set number of months after their join date, unless an admin sets an end date in User management. It can be confirmed or extended."
        checked={values.probationEnabled}
        disabled={values.probationEnabled ? disabled : lockOn}
        changed={changed("probationEnabled")}
        onChange={(v) => stage({ probationEnabled: v })}
      >
        <StagedNumber
          id="att-probation-months"
          label="Probation length (months)"
          hint="Counted from the join date."
          value={values.probationMonths}
          min={PROBATION_MONTHS.min}
          max={PROBATION_MONTHS.max}
          disabled={disabled}
          onChange={(v) => stage({ probationMonths: v })}
        />
        <StagedNumber
          id="att-probation-reminder"
          label="Reminder before the end (days)"
          hint="A reminder goes out this many days before probation ends. Zero sends no reminder."
          value={values.probationReminderDays}
          min={PROBATION_REMINDER_DAYS.min}
          max={PROBATION_REMINDER_DAYS.max}
          disabled={disabled}
          onChange={(v) => stage({ probationReminderDays: v })}
        />
      </StagedToggle>
    </div>
  );
}

/** Exit encashment sits in the Leave settings section: it needs leave, and pays out leave days. */
export function ExitEncashmentField({
  values,
  disabled,
  changed,
  stage,
  entitled
}: Readonly<{ values: AttendanceSettings; disabled: boolean; changed: (k: keyof AttendanceSettings) => boolean; stage: Stage; entitled: boolean }>) {
  const cap = values.exitEncashmentMaxDays == null ? null : Number(values.exitEncashmentMaxDays);
  const on = cap != null;
  return (
    <div className="grid min-w-0 gap-3">
      <HrPlanNote entitled={entitled} />
      <StagedToggle
        id="att-exit-encashment"
        label="Exit encashment"
        hint="Off by default. Shows how many unused days would be paid out when someone leaves, capped per person. Only leave types marked as encashable count. A forecast in days: nothing is paid or debited."
        checked={on}
        disabled={on ? disabled : disabled || !entitled}
        changed={changed("exitEncashmentMaxDays")}
        onChange={(v) => stage({ exitEncashmentMaxDays: v ? 30 : null })}
      >
        <div className="grid min-w-0 gap-1.5 sm:max-w-xs">
          <Label htmlFor="att-exit-encashment-days">Most days paid out per person</Label>
          <Input
            id="att-exit-encashment-days"
            type="number"
            inputMode="decimal"
            step={0.5}
            min={EXIT_ENCASHMENT_DAYS.min}
            max={EXIT_ENCASHMENT_DAYS.max}
            disabled={disabled}
            key={cap ?? "off"}
            defaultValue={cap ?? ""}
            onBlur={(e) => {
              const n = Number(e.target.value);
              const valid = e.target.value !== "" && n >= EXIT_ENCASHMENT_DAYS.min && n <= EXIT_ENCASHMENT_DAYS.max && Number.isInteger(n * 2);
              if (!valid) {
                e.target.value = cap == null ? "" : String(cap);
                toast.error("Days paid out must be between 0.5 and 365, in steps of half a day");
              } else if (n !== cap) stage({ exitEncashmentMaxDays: n });
            }}
          />
          <p className="text-xs text-muted-foreground">Between 0.5 and 365, in steps of half a day. Mark each leave type as encashable in its settings.</p>
        </div>
      </StagedToggle>
    </div>
  );
}
