/**
 * WHAT: the Workspace Settings tab for Attendance & Leave (V17 A1) — the master switch, punch-in,
 * reminders, holiday calendars, missed-day reasons, AI insights and privacy, as a board over
 * folding sections (the ChangeManagementSettingsCard shape).
 *
 * WHY EVERYTHING STARTS OFF: the module touches people's mornings (a punch-in prompt) and their
 * location, so an upgrade must never switch any of it on. The admin opts in here.
 *
 * WHY THE WHOLE TAB LOCKS WITHOUT THE PLAN (unlike change management's lock badge): every write
 * here is refused server-side without the entitlement, including the holiday and reason editors.
 * A form whose every save 403s is worse than one sentence explaining the plan.
 *
 * Leave types and approvals are placeholders until phase B. Sources & integrations (A3) live in
 * AttendanceSourcesSection.
 */
import { calendarAssignmentLine, groupHolidaysByMonth, holidayDateLabel, holidaySummary } from "../../lib/holiday-groups";
import { ScopePicker } from "../../components/attendance/ScopePicker";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Lock, MessageSquareWarning, Pencil, Plus } from "lucide-react";
import { CardError } from "../../components/attendance/attendance-ui";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../components/ui/alert-dialog";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { EmptyState } from "../../components/ui/empty-state";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { toast } from "../../components/ui/toaster";
import {
  ABSENCE_PATTERN_MIN_DAYS,
  ABSENCE_PATTERN_SHARE,
  ABSENCE_PATTERN_WINDOW_DAYS,
  absenceSettingsProblem,
  ANOMALY_LOCATION_KM,
  ANOMALY_PUNCH_SHIFT_MINUTES,
  BRADFORD_THRESHOLD,
  COVERAGE_MIN_GROUP,
  COVERAGE_PEOPLE,
  COVERAGE_PERCENT,
  changesPayload,
  cleanDraft,
  diffLeaveSettings,
  diffSettings,
  AUTO_PUNCH_OUT_MINUTES,
  impactReasons,
  LATE_MARK_DEDUCTION_DAYS,
  LATE_MARK_THRESHOLD,
  matchPreset,
  minutesText,
  PRESETS,
  PUNCH_OUT_REMINDER_MINUTES,
  punchOutSettingsProblem,
  settingsSections,
  settingsSummary,
  stagePreset,
  type NavSection,
  type PresetId,
  type SettingsDraft,
  WORK_HOURS_THRESHOLD_MINUTES
} from "../../lib/attendance-settings-model";
import { DEFAULT_ATTRIBUTION, DEFAULT_TILE_URL, tileUrlProblem } from "../../lib/tile-url";
import { planSettingsSave, runSettingsSave } from "../../lib/attendance-settings-save";
import { runInBackground } from "../../lib/run-in-background";
import { cn } from "../../lib/utils";
import {
  attendanceAdminApi,
  MY_TODAY_QUERY_KEY,
  type AttendanceSettings,
  type HolidayCalendarRow,
  type HolidayRow,
  type MissedReasonOptionRow
} from "../../services/attendance-api";
import { LEAVE_STATUS_KEY, leaveAdminApi, type LeaveSettings } from "../../services/leave-api";
import { StagedNumber, StagedSegment, StagedSelect, StagedToggle } from "./attendance-fields";
import { AttendanceConfirmDelete } from "./AttendanceConfirmDelete";
import { OptionalHolidayCapField } from "./OptionalHolidayCapField";
import { AttendanceSourcesSection } from "./AttendanceSourcesSection";
import { CompOffSettingsSection } from "../../components/attendance/CompOff";
import { ShiftsSettingsSection } from "../../components/attendance/Shifts";
import { WorkSitesSection } from "../../components/attendance/WorkSites";
import { KioskDevicesSection } from "../../components/attendance/Kiosk";
import { DataTransferSection } from "./DataTransferSection";
import { ExitEncashmentField, ProbationFields, WfhFields } from "./HrPolicySections";
import { BalanceAdjustments, LEAVE_SETTINGS_KEY, LEAVE_TYPES_KEY, LeaveSettingsFields, LeaveTypesSection } from "./LeaveSettingsSections";

const serverMessage = (err: any, fallback: string) => err?.response?.data?.message ?? fallback;

const SETTINGS_KEY = ["attendance-admin", "settings"] as const;
const CALENDARS_KEY = ["attendance-admin", "calendars"] as const;
const REASONS_KEY = ["attendance-admin", "reasons"] as const;

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

export function AttendanceSettingsCard({ readOnly }: { readOnly: boolean }) {
  const queryClient = useQueryClient();
  const config = useQuery({ queryKey: SETTINGS_KEY, queryFn: attendanceAdminApi.settings.get });
  const entitled = Boolean(config.data?.entitlements.attendanceEnabled);
  const leaveEntitled = Boolean(config.data?.entitlements.leaveManagementEnabled);
  const calendars = useQuery({ queryKey: CALENDARS_KEY, queryFn: attendanceAdminApi.calendars.list, enabled: entitled });
  const reasons = useQuery({ queryKey: REASONS_KEY, queryFn: attendanceAdminApi.reasons.list, enabled: entitled });
  const leaveCfg = useQuery({ queryKey: LEAVE_SETTINGS_KEY, queryFn: leaveAdminApi.settings, enabled: leaveEntitled });
  const leaveTypes = useQuery({ queryKey: LEAVE_TYPES_KEY, queryFn: leaveAdminApi.types, enabled: leaveEntitled });

  const [section, setSection] = useState("overview");
  const [draft, setDraft] = useState<SettingsDraft>({});
  const [leaveDraft, setLeaveDraft] = useState<Partial<LeaveSettings>>({});
  const [confirm, setConfirm] = useState<{ reasons: string[]; people: number | null } | null>(null);

  const saved = config.data?.settings;
  const savedLeave = leaveCfg.data?.settings;
  const changes = useMemo(() => (saved ? diffSettings(saved, draft) : []), [saved, draft]);
  const leaveChanges = useMemo(() => (savedLeave ? diffLeaveSettings(savedLeave, leaveDraft) : []), [savedLeave, leaveDraft]);
  const dirty = changes.length + leaveChanges.length;
  const sections = useMemo(() => settingsSections(leaveEntitled, !readOnly), [leaveEntitled, readOnly]);

  // WFH and probation screens key off the HR status, so a switch must reach them at once, not after staleTime.
  const refreshHrViews = () => {
    for (const queryKey of [["attendance", "hr"], ["attendance", "wfh"], ["attendance", "probation"], ["leave", "types"], ["leave", "preview"]]) {
      runInBackground(queryClient.invalidateQueries({ queryKey }));
    }
  };

  const afterSave = () => {
    setDraft({});
    setLeaveDraft({});
    setConfirm(null);
    toast.success("Settings saved");
    runInBackground(queryClient.invalidateQueries({ queryKey: SETTINGS_KEY }));
    runInBackground(queryClient.invalidateQueries({ queryKey: LEAVE_SETTINGS_KEY }));
    // The sidebar and the leave screens key off these, so they must notice the switch at once.
    runInBackground(queryClient.invalidateQueries({ queryKey: LEAVE_STATUS_KEY }));
    runInBackground(queryClient.invalidateQueries({ queryKey: MY_TODAY_QUERY_KEY }));
    refreshHrViews();
  };

  const saveAll = useMutation({
    mutationFn: async () => {
      // Only attendance must be loaded: on the Team plan (or when the leave GET failed) there is no leave half.
      if (!saved) throw new Error("not loaded");
      const plan = planSettingsSave({ attendancePayload: changesPayload(saved, draft), leaveLoaded: Boolean(savedLeave), leaveChangeCount: leaveChanges.length, leaveDraft });
      const outcome = await runSettingsSave(plan, { saveAttendance: attendanceAdminApi.settings.update, saveLeave: leaveAdminApi.updateSettings });
      if (outcome.status === "failed") throw outcome.error;
      return outcome;
    },
    onSuccess: (outcome) => {
      if (outcome.status === "saved") {
        afterSave();
        return;
      }
      // Half-saved: the attendance part is live, so it leaves the staged set; only leave stays staged.
      setDraft({});
      setConfirm(null);
      runInBackground(queryClient.invalidateQueries({ queryKey: SETTINGS_KEY }));
      runInBackground(queryClient.invalidateQueries({ queryKey: MY_TODAY_QUERY_KEY }));
      refreshHrViews();
      toast.error("Attendance settings saved; leave settings were not", {
        description: serverMessage(outcome.error, "Your leave changes are still staged. Try saving again.")
      });
    },
    onError: (err: unknown) => {
      toast.error("Could not save", { description: serverMessage(err, "Nothing was lost; your changes are still staged.") });
      setConfirm(null);
    }
  });

  // An immediate save for the one control that is not staged (source priorities in the Sources section).
  const saveNow = useMutation({
    mutationFn: (payload: Partial<AttendanceSettings>) => attendanceAdminApi.settings.update(payload),
    onSuccess: () => {
      toast.success("Saved");
      runInBackground(queryClient.invalidateQueries({ queryKey: SETTINGS_KEY }));
      refreshHrViews();
    },
    onError: (err: unknown) => toast.error("Could not save", { description: serverMessage(err, "Try again.") })
  });

  if (config.isLoading) return <Skeleton className="h-64 w-full" />;
  if (config.isError || !config.data || !saved) {
    return <CardError message="Attendance settings could not be loaded." onRetry={() => runInBackground(config.refetch())} />;
  }
  const { entitlements } = config.data;

  if (!entitlements.attendanceEnabled) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <CalendarDays className="h-4 w-4 text-primary" />
            Attendance & Leave
            <Badge variant="secondary" className="gap-1">
              <Lock className="h-3 w-3" />
              Not in your plan
            </Badge>
          </CardTitle>
          <CardDescription>
            Punch-in, holiday calendars and reasons for missed days are part of the Team and Enterprise plans; leave,
            integrations and AI insights are Enterprise. Ask your platform administrator to change the plan — nothing
            here can be switched on until then.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const values: AttendanceSettings = { ...saved, ...draft };
  const leaveValues: LeaveSettings | null = savedLeave ? { ...savedLeave, ...leaveDraft } : null;
  const disabled = readOnly || saveAll.isPending;
  const stage = (patch: SettingsDraft) => setDraft((d) => cleanDraft(saved, { ...d, ...patch }));
  const stageLeave = (patch: Partial<LeaveSettings>) =>
    setLeaveDraft((d) => {
      const next = { ...d, ...patch } as Partial<LeaveSettings>;
      for (const k of Object.keys(next) as Array<keyof LeaveSettings>) if (savedLeave && next[k] === savedLeave[k]) delete next[k];
      return next;
    });
  const changed = (key: keyof AttendanceSettings) => key in draft;
  const on = config.data.effective;
  const hrEntitled = Boolean(entitlements.hrPoliciesEnabled);
  const enabledTypes = (leaveTypes.data ?? []).filter((t) => t.enabled).length;

  const requestSave = async () => {
    // The server refuses this combination too (422); saying so here keeps the draft intact.
    const punchOutProblem = punchOutSettingsProblem({ ...saved, ...draft });
    if (punchOutProblem) {
      setSection("punch-out");
      toast.error("Check the punch-out settings", { description: punchOutProblem });
      return;
    }
    const absenceProblem = absenceSettingsProblem({ ...saved, ...draft });
    if (absenceProblem) {
      setSection("absence");
      toast.error("Check the absence insights settings", { description: absenceProblem });
      return;
    }
    const reasonsList = impactReasons(saved, draft);
    if (reasonsList.length === 0) {
      saveAll.mutate();
      return;
    }
    let people: number | null = null;
    try {
      people = (await attendanceAdminApi.settings.impact()).people;
    } catch {
      /* the count is context, not a gate: confirm without it */
    }
    setConfirm({ reasons: reasonsList, people });
  };

  const summary = settingsSummary(values);
  const preset = matchPreset(values);

  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid min-w-0 gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
        <SectionNav sections={sections} value={section} onChange={setSection} dirtySections={dirtySections(changes, leaveChanges)} />
        <div className="grid min-w-0 content-start gap-4 pb-24">
          <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground" aria-live="polite">
            <span className="font-semibold text-foreground">Right now: </span>
            {summary}
          </p>

          {section === "overview" && (
            <div className="grid gap-4">
              <StagedToggle
                id="att-enabled"
                emphasis
                label="Enable attendance"
                hint="Turns on the module for this workspace. Each part has its own switch and stays off until you choose otherwise."
                checked={values.attendanceEnabled}
                disabled={disabled}
                changed={changed("attendanceEnabled")}
                onChange={(v) => stage({ attendanceEnabled: v })}
              >
                <PresetPicker active={preset} disabled={disabled} onPick={(id) => stage(stagePreset(values, id))} />
              </StagedToggle>
            </div>
          )}

          {section === "punch-in" && (
            <div className="grid gap-4">
              <PresetPicker active={preset} disabled={disabled} onPick={(id) => stage(stagePreset(values, id))} />
              <StagedToggle
                id="att-punch"
                label="Ask people to punch in"
                hint="A prompt when they open TimeSphere. Optional can be dismissed for the day; mandatory blocks the app (except profile and sign-out) until done."
                checked={values.punchInMode !== "OFF"}
                disabled={disabled}
                changed={changed("punchInMode")}
                onChange={(v) => stage({ punchInMode: v ? "OPTIONAL" : "OFF" })}
              >
                <StagedSegment
                  label="How firmly"
                  value={values.punchInMode === "MANDATORY" ? "MANDATORY" : "OPTIONAL"}
                  disabled={disabled}
                  onChange={(v) => stage({ punchInMode: v })}
                  options={[
                    { value: "OPTIONAL", label: "Optional" },
                    { value: "MANDATORY", label: "Mandatory" }
                  ]}
                />
              </StagedToggle>
              <StagedToggle
                id="att-location"
                label="Confirm work location"
                hint="Asked from the browser with consent; the network address is the fallback when it is refused."
                checked={values.locationMode !== "OFF"}
                disabled={disabled}
                changed={changed("locationMode")}
                onChange={(v) => stage({ locationMode: v ? "OPTIONAL" : "OFF" })}
              >
                <StagedSegment
                  label="How firmly"
                  value={values.locationMode === "REQUIRED" ? "REQUIRED" : "OPTIONAL"}
                  disabled={disabled}
                  onChange={(v) => stage({ locationMode: v })}
                  options={[
                    { value: "OPTIONAL", label: "Optional" },
                    { value: "REQUIRED", label: "Required" }
                  ]}
                />
              </StagedToggle>
              <StagedToggle
                id="att-face"
                label="Face check to punch in"
                hint="Reuses face verification (liveness and match). Needs face verification enabled and in your plan."
                checked={values.punchInFaceRequired}
                disabled={disabled}
                changed={changed("punchInFaceRequired")}
                onChange={(v) => stage({ punchInFaceRequired: v })}
              >
                <StagedSegment
                  label="When the face check fails"
                  hint="Allow and flag records the punch and queues it for review, so a bad camera never costs someone a day."
                  value={values.faceFailureRule}
                  disabled={disabled}
                  onChange={(v) => stage({ faceFailureRule: v })}
                  options={[
                    { value: "BLOCK", label: "Block the punch" },
                    { value: "ALLOW_FLAGGED", label: "Allow and flag" }
                  ]}
                />
              </StagedToggle>
            </div>
          )}

          {section === "reminders" && (
            <div className="grid gap-4">
            <StagedToggle
              id="att-reminder"
              label="Remind people who have not punched in"
              hint="Working days only — never on a weekend, a holiday or approved leave, and never if a punch arrived from any source."
              checked={values.punchInReminderEnabled}
              disabled={disabled}
              changed={changed("punchInReminderEnabled")}
              onChange={(v) => stage({ punchInReminderEnabled: v })}
            >
              <StagedSelect
                id="att-reminder-hour"
                label="Reminder time (each person's own timezone)"
                hint="The end-of-day timesheet reminder is separate and unchanged."
                value={String(values.punchInReminderHour)}
                options={HOURS.map((h) => [String(h), hourLabel(h)] as [string, string])}
                disabled={disabled}
                onChange={(v) => stage({ punchInReminderHour: Number(v) })}
              />
            </StagedToggle>
            <StagedToggle
              id="att-unexplained-nudge"
              label="Point out unexplained days the next day"
              hint="A card on My attendance for a past working day with no punch, no leave, no holiday and no reason, with Apply for leave and Request a correction ready for that date. In the app only."
              checked={values.unexplainedDayNudgeEnabled}
              disabled={disabled}
              changed={changed("unexplainedDayNudgeEnabled")}
              onChange={(v) => stage({ unexplainedDayNudgeEnabled: v })}
            />
            <StagedToggle
              id="att-unexplained-nudge-notify"
              label="Also notify them at 9 AM"
              hint="On a working day, at 9 AM in the person's own timezone, a notification about their previous working day when it is still unexplained, once per day. Emailed too while the Unexplained-day nudge email is on under Notifications. Needs the card above."
              checked={values.unexplainedDayNudgeNotifyEnabled}
              disabled={disabled || !values.unexplainedDayNudgeEnabled}
              changed={changed("unexplainedDayNudgeNotifyEnabled")}
              onChange={(v) => stage({ unexplainedDayNudgeNotifyEnabled: v })}
            />
            <StagedToggle
              id="att-unexplained-digest"
              label="Weekly unexplained-days digest for managers"
              hint="At most one notification a week, on Monday, listing their direct reports' unexplained days. Emailed too while the Weekly unexplained-days digest email is on under Notifications."
              checked={values.unexplainedDayDigestEnabled}
              disabled={disabled}
              changed={changed("unexplainedDayDigestEnabled")}
              onChange={(v) => stage({ unexplainedDayDigestEnabled: v })}
            />
            </div>
          )}

          {section === "punch-out" && <PunchOutFields values={values} disabled={disabled} changed={changed} stage={stage} />}

          {section === "holidays" && <HolidayCalendarsEditor readOnly={readOnly} query={calendars} />}
          {section === "shifts" && <ShiftsSettingsSection readOnly={readOnly} />}

          {section === "reasons" && (
            <div className="grid gap-4">
              <StagedToggle
                id="att-reasons"
                label="Ask for a reason on empty past days"
                hint="When someone logs time for a past working day that has no entries at all, they pick a reason. No approval — it is an explanation."
                checked={values.missedDayReasonEnabled}
                disabled={disabled}
                changed={changed("missedDayReasonEnabled")}
                onChange={(v) => stage({ missedDayReasonEnabled: v })}
              />
              <MissedReasonsEditor readOnly={readOnly} query={reasons} />
            </div>
          )}

          {section === "corrections" && (
            <StagedToggle
              id="att-regularization"
              label="Let people ask to correct a past day's punch"
              hint="Off by default. Someone who forgot to punch in or out asks for the right times with a reason; their manager (or an active delegate) decides. Approval replaces the day's punch and the original stays in the history."
              checked={values.regularizationEnabled}
              disabled={disabled}
              changed={changed("regularizationEnabled")}
              onChange={(v) => stage({ regularizationEnabled: v })}
            >
              <StagedNumber id="att-reg-days" label="How many days back" hint="Today is never corrected this way: people punch as usual." value={values.regularizationMaxDaysBack} min={1} max={60} disabled={disabled} onChange={(v) => stage({ regularizationMaxDaysBack: v })} />
              <StagedNumber id="att-reg-cap" label="Corrections per person per month" hint="Pending and approved requests count; cancelled and rejected ones do not." value={values.regularizationMonthlyCap} min={1} max={31} disabled={disabled} onChange={(v) => stage({ regularizationMonthlyCap: v })} />
            </StagedToggle>
          )}

          {section === "sites" && (
            <div className="grid min-w-0 gap-4">
              <StagedSegment
                label="When someone punches in from the web outside every site"
                hint="Needs location on and at least one site. Label only never refuses anyone; Allow and flag records the punch for review; Block refuses it."
                value={values.requireSite}
                disabled={disabled}
                onChange={(v) => stage({ requireSite: v })}
                options={[
                  { value: "OFF", label: "Label only" },
                  { value: "ALLOW_FLAGGED", label: "Allow and flag" },
                  { value: "BLOCK", label: "Block" }
                ]}
              />
              <WorkSitesSection readOnly={readOnly} />
              <StreetMapFields values={values} disabled={disabled} changed={changed} stage={stage} />
            </div>
          )}

          {section === "kiosk" && (
            <div className="grid min-w-0 gap-4">
              <StagedToggle
                id="att-kiosk"
                label="Let people punch in by scanning a kiosk's QR code"
                hint="Off by default. A kiosk screen shows a code that changes every 30 seconds; people scan it with their own phone while signed in. A kiosk punch counts as being at the kiosk's site, and the face check applies as usual."
                checked={values.kioskEnabled}
                disabled={disabled}
                changed={changed("kioskEnabled")}
                onChange={(v) => stage({ kioskEnabled: v })}
              />
              <KioskDevicesSection readOnly={readOnly} />
            </div>
          )}

          {section === "celebrations" && (
            <StagedToggle
              id="att-celebrations"
              label="Show birthdays and work anniversaries this week"
              hint="Off by default. A small strip on the Dashboard and the Team leave calendar, for the people each person can already see in the team view. Day and month only, never a year or an age; people can opt out on their Profile. Admins set join dates in User management."
              checked={values.celebrationsEnabled}
              disabled={disabled}
              changed={changed("celebrationsEnabled")}
              onChange={(v) => stage({ celebrationsEnabled: v })}
            />
          )}

          {section === "overtime" && (
            <StagedToggle
              id="att-overtime"
              label="Count overtime"
              hint="Off by default. Timesheet hours above each person's expected day (their shift, else the workspace day) and week. Shown to the person, as a total for teams and the organisation (hidden below the smallest group size), and as a payroll export column."
              checked={values.overtimeEnabled}
              disabled={disabled}
              changed={changed("overtimeEnabled")}
              onChange={(v) => stage({ overtimeEnabled: v })}
            >
              <StagedNumber id="att-ot-daily" label="Daily threshold (hours over the expected day)" hint="0 counts any excess. A day's excess below this is not overtime." value={values.overtimeDailyThresholdHours} min={0} max={24} disabled={disabled} onChange={(v) => stage({ overtimeDailyThresholdHours: v })} />
              <StagedNumber id="att-ot-weekly" label="Weekly threshold (hours over the expected week)" hint="A week's overtime is the larger of the daily total and the weekly excess, never both." value={values.overtimeWeeklyThresholdHours} min={0} max={168} disabled={disabled} onChange={(v) => stage({ overtimeWeeklyThresholdHours: v })} />
              <StagedToggle
                id="att-ot-approval"
                label="Overtime needs approval"
                hint="Off: payroll reports the computed hours. On: people claim each finished week and their approver decides; payroll reports approved hours only."
                checked={values.overtimeRequireApproval}
                disabled={disabled}
                changed={changed("overtimeRequireApproval")}
                onChange={(v) => stage({ overtimeRequireApproval: v })}
              />
            </StagedToggle>
          )}
          {section === "overtime" && <WorkHoursFields values={values} disabled={disabled} changed={changed} stage={stage} />}
          {section === "late-marks" && (
            <LateMarkFields
              values={values}
              saved={saved}
              disabled={disabled}
              changed={changed}
              stage={stage}
              leaveEntitled={leaveEntitled}
              leaveTypes={(leaveTypes.data ?? []).map((t) => ({ id: t.id, name: t.name, enabled: t.enabled }))}
            />
          )}
          {section === "absence" && <AbsenceInsightFields values={values} saved={saved} disabled={disabled} changed={changed} stage={stage} />}
          {section === "wfh" && <WfhFields values={values} disabled={disabled} changed={changed} stage={stage} entitled={hrEntitled} />}
          {section === "probation" && <ProbationFields values={values} disabled={disabled} changed={changed} stage={stage} entitled={hrEntitled} />}
          {section === "payroll" && (
            <>
              <StagedToggle
                id="att-payroll-absent-unpaid"
                label="Count absent days as unpaid in the payroll export"
                hint="Off by default: an absent day (a working day that is over with no punch and no approved leave) is listed apart as 'Absent (unapproved)' and payroll decides. On: those days are added to loss of pay and taken off payable days."
                checked={values.payrollAbsentIsUnpaid}
                disabled={disabled}
                changed={changed("payrollAbsentIsUnpaid")}
                onChange={(v) => stage({ payrollAbsentIsUnpaid: v })}
              />
              <StagedToggle
                id="att-payroll-lock"
                label="Lock payroll months"
                hint="Off by default. On: an admin who runs the payroll export can lock a month after review (Attendance, Organisation). A locked month keeps its exported figures exactly, and punches, corrections, leave decisions and late-mark decisions for it are refused until it is unlocked with a reason. Admins are told when a month is locked or unlocked. It stays on, and cannot be turned off here, while HR payroll is switched on in People settings."
                checked={values.payrollLockEnabled}
                disabled={disabled}
                changed={changed("payrollLockEnabled")}
                onChange={(v) => stage({ payrollLockEnabled: v })}
              />
            </>
          )}

          {section === "leave-types" && <LeaveTypesSection readOnly={readOnly} hrEntitled={hrEntitled} />}
          {section === "leave-settings" && (
            <div className="grid min-w-0 gap-4">
              <LeaveSettingsPanel query={leaveCfg} saved={savedLeave} values={leaveValues} readOnly={readOnly} enabledTypes={enabledTypes} onChange={stageLeave} />
              <ExitEncashmentField values={values} disabled={disabled} changed={changed} stage={stage} entitled={hrEntitled} />
              <CompOffSettingsSection readOnly={readOnly} />
            </div>
          )}
          {section === "leave-balances" && <BalanceAdjustments readOnly={readOnly} />}

          {section === "import-export" && !readOnly && <DataTransferSection />}

          {section === "sources" && (
            <AttendanceSourcesSection readOnly={readOnly} locked={!entitlements.attendanceIntegrationsEnabled} settings={saved} onSaveSettings={(p) => saveNow.mutate(p)} />
          )}

          {section === "analytics" && (
            <div className="grid gap-4">
              {!entitlements.attendanceAiInsightsEnabled && <PlanNote text="AI insights are part of the Enterprise plan." />}
              <StagedToggle
                id="att-ai-self"
                label="Insights for each person about themselves"
                hint="Their own patterns only."
                checked={values.aiInsightsSelf}
                disabled={disabled || !entitlements.attendanceAiInsightsEnabled}
                changed={changed("aiInsightsSelf")}
                onChange={(v) => stage({ aiInsightsSelf: v })}
              />
              <StagedToggle
                id="att-ai-manager"
                label="Insights for managers about their team"
                hint="Aggregates only — never raw location, face data or anyone's free-text notes."
                checked={values.aiInsightsManager}
                disabled={disabled || !entitlements.attendanceAiInsightsEnabled}
                changed={changed("aiInsightsManager")}
                onChange={(v) => stage({ aiInsightsManager: v })}
              />
              <StagedToggle
                id="att-ai-org"
                label="Organisation-wide insights for super admins"
                hint="Aggregates across the workspace."
                checked={values.aiInsightsOrg}
                disabled={disabled || !entitlements.attendanceAiInsightsEnabled}
                changed={changed("aiInsightsOrg")}
                onChange={(v) => stage({ aiInsightsOrg: v })}
              />
              <StagedNumber id="att-min-group" label="Smallest group an aggregate may describe" hint="Below this, an average is really one person. Minimum 3." value={values.minGroupSize} min={3} max={100} disabled={disabled} onChange={(v) => stage({ minGroupSize: v })} />
              <StagedSegment
                label="Refresh AI suggestions"
                hint="AI suggestions are reused for this long; rule-based suggestions are always current."
                value={values.aiInsightsFrequency}
                disabled={disabled || !entitlements.attendanceAiInsightsEnabled}
                onChange={(v) => stage({ aiInsightsFrequency: v })}
                options={[
                  { value: "DAILY", label: "Daily" },
                  { value: "WEEKLY", label: "Weekly" }
                ]}
              />
              <StagedToggle
                id="att-lateness"
                label="Measure punch-ins against an expected start time"
                hint="Off by default. Without it, analytics compare each person with their own usual time, never with a rule. It is informational: nobody is asked to explain."
                checked={values.latenessEnabled}
                disabled={disabled}
                changed={changed("latenessEnabled")}
                onChange={(v) => stage({ latenessEnabled: v })}
              >
                <StagedSelect id="att-expected-start" label="Expected start" hint="In each person's own timezone." value={String(values.expectedStartMinute)} options={EXPECTED_START_OPTIONS} disabled={disabled} onChange={(v) => stage({ expectedStartMinute: Number(v) })} />
              </StagedToggle>
            </div>
          )}

          {section === "privacy" && (
            <div className="grid gap-4">
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="att-consent">Location consent text</Label>
                <Textarea
                  id="att-consent"
                  rows={4}
                  maxLength={2000}
                  disabled={disabled}
                  value={values.locationConsentText ?? ""}
                  placeholder="Shown the first time someone is asked for their location. Leave empty for the built-in wording."
                  onChange={(e) => stage({ locationConsentText: e.target.value.trim() === "" ? null : e.target.value })}
                />
                <p className="text-xs text-muted-foreground">Say what is kept, for how long and who can see it. People read this before their first punch with location.</p>
              </div>
              <StagedNumber id="att-retention" label="Keep raw location, IP and device for (days)" hint="After this the evidence is cleared; the punch time and source are kept." value={values.locationRetentionDays} min={1} max={3650} disabled={disabled} onChange={(v) => stage({ locationRetentionDays: v })} />
            </div>
          )}

          {!on && section !== "overview" && <p className="text-xs text-muted-foreground">Attendance is off, so nothing here affects anyone yet.</p>}
        </div>
      </div>

      {dirty > 0 && !readOnly && (
        <DirtyBar changes={[...changes, ...leaveChanges]} saving={saveAll.isPending} onDiscard={() => { setDraft({}); setLeaveDraft({}); }} onSave={() => runInBackground(requestSave())} />
      )}

      <ImpactDialog confirm={confirm} onCancel={() => setConfirm(null)} onConfirm={() => saveAll.mutate()} />
    </div>
  );
}

function LeaveSettingsPanel({ query, saved, values, readOnly, enabledTypes, onChange }: Readonly<{ query: { isLoading: boolean; isError: boolean; refetch: () => Promise<unknown>; data?: { leaveYearLockedMessage?: string | null } }; saved: LeaveSettings | undefined; values: LeaveSettings | null; readOnly: boolean; enabledTypes: number; onChange: (patch: Partial<LeaveSettings>) => void }>) {
  if (query.isLoading) return <Skeleton className="h-40 w-full" />;
  if (query.isError || !values || !saved) return <CardError message="Leave settings could not be loaded." onRetry={() => runInBackground(query.refetch())} />;
  return <LeaveSettingsFields saved={saved} values={values} readOnly={readOnly} enabledTypes={enabledTypes} yearLockedMessage={query.data?.leaveYearLockedMessage ?? null} onChange={onChange} />;
}

function DirtyBar({ changes, saving, onDiscard, onSave }: Readonly<{ changes: Array<{ label: string; from: string; to: string }>; saving: boolean; onDiscard: () => void; onSave: () => void }>) {
  const n = changes.length;
  const preview = changes.slice(0, 2).map((c) => c.label + ": " + c.from + " → " + c.to).join(" · ") + (n > 2 ? " · +" + (n - 2) + " more" : "");
  return (
    <div className="sticky bottom-[68px] z-30 flex flex-wrap items-center gap-3 rounded-lg border border-primary/40 bg-card p-3 pr-16 shadow-lg lg:bottom-4" role="region" aria-label="Unsaved changes">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold tabular-nums">{n} unsaved {n === 1 ? "change" : "changes"}</p>
        <p className="truncate text-xs text-muted-foreground">{preview}</p>
      </div>
      <Button variant="ghost" className="min-h-[44px]" disabled={saving} onClick={onDiscard}>Discard</Button>
      <Button className="min-h-[44px]" disabled={saving} onClick={onSave}>{saving ? "Saving…" : "Save"}</Button>
    </div>
  );
}

function ImpactDialog({ confirm, onCancel, onConfirm }: Readonly<{ confirm: { reasons: string[]; people: number | null } | null; onCancel: () => void; onConfirm: () => void }>) {
  const people = confirm?.people;
  let title = "This affects everyone";
  if (people != null) title = "This affects " + people + (people === 1 ? " person" : " people");
  return (
    <AlertDialog open={Boolean(confirm)} onOpenChange={(o) => !o && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="grid gap-2">
              <ul className="list-disc pl-5">{confirm?.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
              <p>Save these changes?</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Go back</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Save changes</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Which nav sections hold unsaved values, so the nav can say where the work is. */
function dirtySections(changes: Array<{ key: string }>, leaveChanges: unknown[]): Set<string> {
  const map: Record<string, string> = {
    attendanceEnabled: "overview",
    punchInMode: "punch-in",
    locationMode: "punch-in",
    punchInFaceRequired: "punch-in",
    faceFailureRule: "punch-in",
    punchInReminderEnabled: "reminders",
    punchInReminderHour: "reminders",
    unexplainedDayNudgeEnabled: "reminders",
    unexplainedDayNudgeNotifyEnabled: "reminders",
    unexplainedDayDigestEnabled: "reminders",
    missedDayReasonEnabled: "reasons",
    aiInsightsSelf: "analytics",
    aiInsightsManager: "analytics",
    aiInsightsOrg: "analytics",
    minGroupSize: "analytics",
    aiInsightsFrequency: "analytics",
    latenessEnabled: "analytics",
    expectedStartMinute: "analytics",
    locationConsentText: "privacy",
    locationRetentionDays: "privacy",
    regularizationEnabled: "corrections",
    regularizationMaxDaysBack: "corrections",
    regularizationMonthlyCap: "corrections",
    requireSite: "sites",
    streetMapEnabled: "sites",
    streetMapTileUrl: "sites",
    streetMapAttribution: "sites",
    kioskEnabled: "kiosk",
    celebrationsEnabled: "celebrations",
    overtimeEnabled: "overtime",
    overtimeDailyThresholdHours: "overtime",
    overtimeWeeklyThresholdHours: "overtime",
    overtimeRequireApproval: "overtime",
    punchOutReminderEnabled: "punch-out",
    punchOutReminderAfterMinutes: "punch-out",
    autoPunchOutEnabled: "punch-out",
    autoPunchOutAfterMinutes: "punch-out",
    workHoursEnabled: "overtime",
    workHoursOvertimeAfterMinutes: "overtime",
    workHoursShortAfterMinutes: "overtime",
    workHoursDayOffAsOvertime: "overtime",
    lateMarkEnabled: "late-marks",
    lateMarkThreshold: "late-marks",
    lateMarkDeductionDays: "late-marks",
    lateMarkRepeat: "late-marks",
    lateMarkLeaveTypeId: "late-marks",
    payrollAbsentIsUnpaid: "payroll",
    payrollLockEnabled: "payroll",
    bradfordEnabled: "absence",
    bradfordCountUnapproved: "absence",
    bradfordVisibleToEmployee: "absence",
    bradfordReviewThreshold: "absence",
    bradfordConcernThreshold: "absence",
    bradfordSeriousThreshold: "absence",
    bradfordReviewLabel: "absence",
    bradfordConcernLabel: "absence",
    bradfordSeriousLabel: "absence",
    absencePatternEnabled: "absence",
    absencePatternWindowDays: "absence",
    absencePatternSharePercent: "absence",
    absencePatternMinDays: "absence",
    coverageWarningEnabled: "absence",
    coverageThresholdPercent: "absence",
    coverageThresholdPeople: "absence",
    coverageGroupBy: "absence",
    coverageMinGroupSize: "absence",
    aiAttendanceSummaryEnabled: "absence",
    attendanceAnomalyAlertsEnabled: "absence",
    anomalyLocationKm: "absence",
    anomalyPunchShiftMinutes: "absence",
    wfhEnabled: "wfh",
    wfhDaysPerQuarter: "wfh",
    wfhWorkModes: "wfh",
    wfhRequiresApproval: "wfh",
    wfhOverQuotaRule: "wfh",
    probationEnabled: "probation",
    probationMonths: "probation",
    probationReminderDays: "probation",
    exitEncashmentMaxDays: "leave-settings"
  };
  const out = new Set(changes.map((c) => map[c.key]).filter(Boolean));
  if (leaveChanges.length > 0) out.add("leave-settings");
  return out;
}

function SectionNav({ sections, value, onChange, dirtySections: dirtySet }: Readonly<{ sections: NavSection[]; value: string; onChange: (id: string) => void; dirtySections: Set<string> }>) {
  const groups = ["Attendance", "Leave", "Workspace"] as const;
  return (
    <>
      <div className="lg:hidden">
        <Label htmlFor="att-section-select" className="sr-only">
          Settings section
        </Label>
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger id="att-section-select" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sections.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.label}
                {dirtySet.has(s.id) ? " •" : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <nav aria-label="Settings sections" className="hidden content-start gap-4 lg:sticky lg:top-20 lg:grid lg:max-h-[calc(100vh-6rem)] lg:self-start lg:overflow-y-auto">
        {groups.map((g) => {
          const items = sections.filter((s) => s.group === g);
          if (items.length === 0) return null;
          return (
            <div key={g} className="grid gap-0.5">
              <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{g}</p>
              {items.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-current={value === s.id ? "page" : undefined}
                  onClick={() => onChange(s.id)}
                  className={cn(
                    "focus-ring flex min-h-[40px] items-center justify-between gap-2 rounded-md px-3 text-left text-sm transition-colors",
                    value === s.id ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  <span className="truncate">{s.label}</span>
                  {dirtySet.has(s.id) && <span className="h-2 w-2 shrink-0 rounded-full bg-primary" role="img" aria-label="Unsaved changes" />}
                </button>
              ))}
            </div>
          );
        })}
      </nav>
    </>
  );
}

function PresetPicker({ active, disabled, onPick }: Readonly<{ active: PresetId; disabled: boolean; onPick: (id: PresetId) => void }>) {
  return (
    <div className="grid gap-2">
      <Label>Start from a preset</Label>
      <p className="text-xs text-muted-foreground">A preset fills the values below. Nothing is saved until you press Save, and you can still change each one.</p>
      <div role="radiogroup" aria-label="Preset" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={active === p.id}
            disabled={disabled}
            onClick={() => onPick(p.id)}
            className={cn(
              "focus-ring grid min-h-[44px] min-w-0 gap-0.5 rounded-lg border p-3 text-left transition-colors disabled:opacity-60",
              active === p.id ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border bg-card hover:bg-muted/50"
            )}
          >
            <span className="text-sm font-semibold">{p.label}</span>
            <span className="text-xs text-muted-foreground">{p.blurb}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Small fields
 * ------------------------------------------------------------------ */

/** 05:00 to 14:00 in half hours — the server accepts 300-840. */
const EXPECTED_START_OPTIONS: Array<[string, string]> = Array.from({ length: 19 }, (_, i) => {
  const minute = 300 + i * 30;
  return [String(minute), `${String(Math.floor(minute / 60)).padStart(2, "0")}:${minute % 60 === 0 ? "00" : "30"}`];
});

function PlanNote({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-2 text-xs text-muted-foreground">
      <Lock className="h-3 w-3 shrink-0" />
      {text}
    </p>
  );
}

/* ------------------------------------------------------------------ *
 * Holiday calendars
 * ------------------------------------------------------------------ */

type ListQuery<T> = { data?: T[]; isLoading: boolean; isError: boolean; refetch: () => unknown };

function HolidayCalendarsEditor({ readOnly, query }: { readOnly: boolean; query: ListQuery<HolidayCalendarRow> }) {
  const queryClient = useQueryClient();
  const [newName, setNewName] = useState("");
  const refresh = () => runInBackground(queryClient.invalidateQueries({ queryKey: CALENDARS_KEY }));
  const onError = (err: any) => toast.error("Could not save", { description: serverMessage(err, "Try again.") });

  const create = useMutation({
    mutationFn: (name: string) => attendanceAdminApi.calendars.create({ name }),
    onSuccess: () => {
      setNewName("");
      refresh();
    },
    onError
  });
  const makeDefault = useMutation({ mutationFn: (id: string) => attendanceAdminApi.calendars.update(id, { isDefault: true }), onSuccess: refresh, onError });
  const remove = useMutation({ mutationFn: (id: string) => attendanceAdminApi.calendars.remove(id), onSuccess: refresh, onError });

  if (query.isLoading) return <Skeleton className="h-32 w-full" />;
  if (query.isError) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 p-3">
        <p role="alert" className="text-sm text-destructive">Holiday calendars could not be loaded.</p>
        <Button size="sm" variant="outline" onClick={() => query.refetch()}>Retry</Button>
      </div>
    );
  }
  const list = query.data ?? [];

  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-xs text-muted-foreground">
        Weekends come from the working days under Planning. Each person follows their own calendar if assigned one, else a calendar scoped to their work site or employment type, else the default.
      </p>
      {list.length === 0 && (
        <EmptyState compact icon={CalendarDays} title="No holiday calendars yet" description="The first calendar you add becomes the default for everyone." />
      )}
      {list.map((calendar) => (
        <div key={calendar.id} className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 truncate font-medium">{calendar.name}</span>
            {calendar.isDefault && <Badge variant="success">Default</Badge>}
            <span className="text-xs text-muted-foreground">{calendarAssignmentLine(calendar.isDefault, calendar._count.users)}</span>
            <div className="ml-auto flex flex-wrap gap-2">
              {!calendar.isDefault && (
                <Button size="sm" variant="outline" disabled={readOnly || makeDefault.isPending} onClick={() => makeDefault.mutate(calendar.id)}>
                  Make default
                </Button>
              )}
              {!calendar.isDefault && (
                <AttendanceConfirmDelete
                  label={`Delete ${calendar.name}`}
                  title={`Delete "${calendar.name}"?`}
                  description={`This removes the calendar and its ${calendar.holidays.length} holidays. People assigned to it fall back to the default.`}
                  className="text-destructive hover:text-destructive"
                  iconClassName="h-4 w-4"
                  disabled={readOnly || remove.isPending}
                  onConfirm={() => remove.mutate(calendar.id)}
                />
              )}
            </div>
          </div>
          <OptionalHolidayCapField calendarId={calendar.id} value={calendar.maxOptionalPerYear} readOnly={readOnly} onSaved={refresh} />
          {!calendar.isDefault && <CalendarScopeField calendar={calendar} readOnly={readOnly} onSaved={refresh} />}
          <HolidayList calendarId={calendar.id} holidays={calendar.holidays} maxOptionalPerYear={calendar.maxOptionalPerYear} readOnly={readOnly} onChanged={refresh} />
        </div>
      ))}
      {!readOnly && (
        <form
          className="flex min-w-0 flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (newName.trim()) create.mutate(newName.trim());
          }}
        >
          <div className="grid min-w-0 flex-1 gap-1.5">
            <Label htmlFor="att-new-calendar">New calendar</Label>
            <Input id="att-new-calendar" value={newName} maxLength={120} placeholder="e.g. India 2027" onChange={(e) => setNewName(e.target.value)} />
          </div>
          <Button type="submit" disabled={!newName.trim() || create.isPending}>
            <Plus className="mr-1 h-4 w-4" />
            Add calendar
          </Button>
        </form>
      )}
    </div>
  );
}

/** 7.0.0: limit a calendar to some sites / employment types; it then applies to matching people with no calendar of their own. */
function CalendarScopeField({ calendar, readOnly, onSaved }: { calendar: HolidayCalendarRow; readOnly: boolean; onSaved: () => void }) {
  const saved = { scopeEmploymentTypes: calendar.scopeEmploymentTypes ?? [], scopeSiteIds: calendar.scopeSiteIds ?? [] };
  const [value, setValue] = useState(saved);
  useEffect(() => setValue({ scopeEmploymentTypes: calendar.scopeEmploymentTypes ?? [], scopeSiteIds: calendar.scopeSiteIds ?? [] }), [calendar.scopeEmploymentTypes, calendar.scopeSiteIds]);
  const save = useMutation({
    mutationFn: () => attendanceAdminApi.calendars.update(calendar.id, value),
    onSuccess: () => {
      toast.success("Calendar scope saved");
      onSaved();
    },
    onError: (err: any) => toast.error("Could not save", { description: serverMessage(err, "Try again.") })
  });
  const dirty = JSON.stringify(value) !== JSON.stringify(saved);
  return (
    <div className="grid min-w-0 gap-2">
      <ScopePicker id={`cal-scope-${calendar.id}`} what="calendar" value={value} onChange={setValue} disabled={readOnly} />
      {dirty && !readOnly && (
        <Button size="sm" className="min-h-[44px] justify-self-start sm:min-h-8" disabled={save.isPending} onClick={() => save.mutate()}>
          Save scope
        </Button>
      )}
    </div>
  );
}

function HolidayList({ calendarId, holidays, maxOptionalPerYear, readOnly, onChanged }: { calendarId: string; holidays: HolidayRow[]; maxOptionalPerYear?: number | null; readOnly: boolean; onChanged: () => void }) {
  const [draft, setDraft] = useState({ date: "", name: "", isOptional: false });
  const [editing, setEditing] = useState<{ id: string; date: string; name: string; isOptional: boolean } | null>(null);
  const onError = (err: any) => toast.error("Could not save", { description: serverMessage(err, "Try again.") });

  const create = useMutation({
    mutationFn: () => attendanceAdminApi.holidays.create(calendarId, draft),
    onSuccess: () => {
      setDraft({ date: "", name: "", isOptional: false });
      onChanged();
    },
    onError
  });
  const save = useMutation({
    mutationFn: (h: { id: string; date: string; name: string; isOptional: boolean }) =>
      attendanceAdminApi.holidays.update(calendarId, h.id, { date: h.date, name: h.name, isOptional: h.isOptional }),
    onSuccess: () => {
      setEditing(null);
      onChanged();
    },
    onError
  });
  const remove = useMutation({ mutationFn: (id: string) => attendanceAdminApi.holidays.remove(calendarId, id), onSuccess: onChanged, onError });

  return (
    <div className="grid min-w-0 gap-2">
      {!readOnly && (
        <form
          className="flex min-w-0 flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.date && draft.name.trim()) create.mutate();
          }}
        >
          <Input type="date" aria-label="Holiday date" className="h-[44px] w-full sm:h-9 sm:w-auto" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
          <Input aria-label="Holiday name" className="h-[44px] w-full min-w-0 sm:h-9 sm:w-auto sm:flex-1" maxLength={120} placeholder="Holiday name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <label className="flex items-center gap-2 text-xs">
            <Switch checked={draft.isOptional} onCheckedChange={(v) => setDraft({ ...draft, isOptional: v })} />
            Optional
          </label>
          <Button type="submit" size="sm" variant="outline" className="min-h-[44px] w-full sm:min-h-8 sm:w-auto" disabled={!draft.date || !draft.name.trim() || create.isPending}>
            <Plus className="mr-1 h-4 w-4" />
            Add holiday
          </Button>
        </form>
      )}
      {holidays.length > 0 && (
        <div className="grid min-w-0 gap-3">
          <p className="text-xs text-muted-foreground">{holidaySummary(holidays, maxOptionalPerYear)}</p>
          {groupHolidaysByMonth(holidays).map((month) => (
            <section key={month.key} aria-labelledby={`hol-month-${month.key}`} className="grid min-w-0 gap-1">
              <h4 id={`hol-month-${month.key}`} className="px-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{month.label}</h4>
              <ul className="grid min-w-0 gap-1">
                {month.items.map((h) =>
                  editing?.id === h.id ? (
                    <li key={h.id} className="flex min-w-0 flex-wrap items-center gap-2 rounded-md bg-muted/40 p-2">
                      <Input type="date" aria-label="Date" className="w-full sm:w-auto" value={editing.date} onChange={(e) => setEditing({ ...editing, date: e.target.value })} />
                      <Input aria-label="Name" className="w-full min-w-0 sm:w-auto sm:flex-1" maxLength={120} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                      <label className="flex items-center gap-2 text-xs">
                        <Switch checked={editing.isOptional} onCheckedChange={(v) => setEditing({ ...editing, isOptional: v })} />
                        Optional
                      </label>
                      <Button size="sm" disabled={!editing.date || !editing.name.trim() || save.isPending} onClick={() => save.mutate(editing)}>Save</Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                    </li>
                  ) : (
                    <li key={h.id} className="flex min-w-0 items-start gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted/40">
                      <span className="w-20 shrink-0 text-xs text-muted-foreground">{holidayDateLabel(h.date)}</span>
                      {/* Below sm the badge sits under the name: beside it, the name column was ~70px
                          and long names broke mid-word ("Mahashivara / tri"). */}
                      <span className="flex min-w-0 flex-1 flex-col items-start gap-1 sm:flex-row sm:items-center">
                        <span className="min-w-0 break-words sm:flex-1">{h.name}</span>
                        {h.isOptional && <Badge variant="secondary">Optional</Badge>}
                      </span>
                      {!readOnly && (
                        <>
                          <Button size="sm" variant="ghost" aria-label={`Edit ${h.name}`} onClick={() => setEditing({ id: h.id, date: h.date, name: h.name, isOptional: h.isOptional })}>
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <AttendanceConfirmDelete
                            label={`Delete ${h.name}`}
                            title={`Delete "${h.name}"?`}
                            description={`${holidayDateLabel(h.date)} ${h.date.slice(0, 4)} stops counting as a holiday for everyone on this calendar.`}
                            disabled={remove.isPending}
                            onConfirm={() => remove.mutate(h.id)}
                          />
                        </>
                      )}
                    </li>
                  )
                )}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Missed-day reason options
 * ------------------------------------------------------------------ */

function MissedReasonsEditor({ readOnly, query }: { readOnly: boolean; query: ListQuery<MissedReasonOptionRow> }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState({ code: "", label: "" });
  const refresh = () => runInBackground(queryClient.invalidateQueries({ queryKey: REASONS_KEY }));
  const onError = (err: any) => toast.error("Could not save", { description: serverMessage(err, "Try again.") });

  const update = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Partial<MissedReasonOptionRow> }) => attendanceAdminApi.reasons.update(id, payload),
    onSuccess: refresh,
    onError
  });
  const create = useMutation({
    mutationFn: () => attendanceAdminApi.reasons.create({ code: draft.code, label: draft.label, order: ((query.data ?? []).length + 1) * 10 }),
    onSuccess: () => {
      setDraft({ code: "", label: "" });
      refresh();
    },
    onError
  });
  const remove = useMutation({ mutationFn: (id: string) => attendanceAdminApi.reasons.remove(id), onSuccess: refresh, onError });

  if (query.isLoading) return <Skeleton className="h-32 w-full" />;
  if (query.isError) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 p-3">
        <p role="alert" className="text-sm text-destructive">Reasons could not be loaded.</p>
        <Button size="sm" variant="outline" onClick={() => query.refetch()}>Retry</Button>
      </div>
    );
  }

  return (
    <div className="grid min-w-0 gap-2">
      {(query.data ?? []).length === 0 && (
        <EmptyState compact icon={MessageSquareWarning} title="No reasons yet" description="Add the choices people can give for a past day with no time. Nothing is asked until at least one is enabled." />
      )}
      <ul className="grid min-w-0 gap-2">
        {(query.data ?? []).map((r) => (
          <li key={r.id} className="grid min-w-0 gap-2 rounded-md border border-border p-2 sm:flex sm:flex-wrap sm:items-center">
            <span className="shrink-0 font-mono text-xs text-muted-foreground">{r.code}</span>
            <Input
              aria-label={`Label for ${r.code}`}
              className="min-w-0 sm:flex-1"
              maxLength={120}
              disabled={readOnly}
              defaultValue={r.label}
              onBlur={(e) => {
                const next = e.target.value.trim();
                if (next && next !== r.label) update.mutate({ id: r.id, payload: { label: next } });
              }}
            />
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs">
                <Switch checked={r.requiresNote} disabled={readOnly} onCheckedChange={(v) => update.mutate({ id: r.id, payload: { requiresNote: v } })} />
                Note required
              </label>
              <label className="flex items-center gap-2 text-xs">
                <Switch checked={r.enabled} disabled={readOnly} onCheckedChange={(v) => update.mutate({ id: r.id, payload: { enabled: v } })} />
                Enabled
              </label>
              {!readOnly && (
                <AttendanceConfirmDelete
                  label={`Delete ${r.code}`}
                  title={`Delete the "${r.label}" reason?`}
                  description="People can no longer pick it. Days already submitted with it keep it."
                  disabled={remove.isPending}
                  onConfirm={() => remove.mutate(r.id)}
                />
              )}
            </div>
          </li>
        ))}
      </ul>
      {!readOnly && (
        <form
          className="flex min-w-0 flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.code && draft.label.trim()) create.mutate();
          }}
        >
          <Input
            aria-label="New reason code"
            className="w-full sm:w-44"
            maxLength={40}
            placeholder="CODE"
            value={draft.code}
            onChange={(e) => setDraft({ ...draft, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_") })}
          />
          <Input aria-label="New reason label" className="min-w-0 flex-1" maxLength={120} placeholder="Label people see" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
          <Button type="submit" size="sm" variant="outline" disabled={!draft.code || !draft.label.trim() || create.isPending}>
            <Plus className="mr-1 h-4 w-4" />
            Add reason
          </Button>
        </form>
      )}
    </div>
  );
}

/**
 * Team → Map's opt-in street map. Off, the map is an offline drawing and the app makes no request to
 * any map server. On, super admins (the only viewers who receive coordinates) get map tiles from
 * the host below, which the web server's CSP must also allow as img-src (CSP_IMG_SRC).
 */
/**
 * Punch-out (7.x, api attendance-punch-out.service.ts): the reminder and the automatic close of a
 * forgotten punch-out. Both OFF by default; both count from each person's shift end (their shift,
 * else the workspace day), in their own timezone.
 */
function PunchOutFields({
  values,
  disabled,
  changed,
  stage
}: Readonly<{ values: AttendanceSettings; disabled: boolean; changed: (k: keyof AttendanceSettings) => boolean; stage: (d: Partial<AttendanceSettings>) => void }>) {
  const problem = punchOutSettingsProblem(values);
  return (
    <div className="grid min-w-0 gap-4">
      <StagedToggle
        id="att-punch-out-reminder"
        label="Remind people who are still punched in after their shift"
        hint="Off by default. One notification in the app per person per day, never an email. Counted from the end of their shift (or the workspace day when they have none), in their own timezone."
        checked={values.punchOutReminderEnabled}
        disabled={disabled}
        changed={changed("punchOutReminderEnabled")}
        onChange={(v) => stage({ punchOutReminderEnabled: v })}
      >
        <StagedNumber
          id="att-punch-out-reminder-minutes"
          label="Minutes after the shift end"
          hint={`${PUNCH_OUT_REMINDER_MINUTES.min} sends it at the shift end; at most ${minutesText(PUNCH_OUT_REMINDER_MINUTES.max)}. Now: ${minutesText(values.punchOutReminderAfterMinutes)}.`}
          value={values.punchOutReminderAfterMinutes}
          min={PUNCH_OUT_REMINDER_MINUTES.min}
          max={PUNCH_OUT_REMINDER_MINUTES.max}
          disabled={disabled}
          onChange={(v) => stage({ punchOutReminderAfterMinutes: v })}
        />
      </StagedToggle>
      <StagedToggle
        id="att-auto-punch-out"
        label="Close forgotten punch-outs automatically"
        hint="Off by default. A day still open this long after the shift end gets a punch-out at the shift end, marked Auto-closed everywhere it shows, so its hours are not taken as fact. The person is told in the app and can request a correction; an approved correction replaces it. Days with a punch-out, revoked days and corrected days are never touched."
        checked={values.autoPunchOutEnabled}
        disabled={disabled}
        changed={changed("autoPunchOutEnabled")}
        onChange={(v) => stage({ autoPunchOutEnabled: v })}
      >
        <StagedNumber
          id="att-auto-punch-out-minutes"
          label="Minutes after the shift end"
          hint={`Between ${minutesText(AUTO_PUNCH_OUT_MINUTES.min)} and ${minutesText(AUTO_PUNCH_OUT_MINUTES.max)}. Now: ${minutesText(values.autoPunchOutAfterMinutes)}. Long enough that people working late are not closed early.`}
          value={values.autoPunchOutAfterMinutes}
          min={AUTO_PUNCH_OUT_MINUTES.min}
          max={AUTO_PUNCH_OUT_MINUTES.max}
          disabled={disabled}
          onChange={(v) => stage({ autoPunchOutAfterMinutes: v })}
        />
      </StagedToggle>
      {problem && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}

/**
 * Worked hours from punches (7.x, api attendance-work-hours.ts): punch-in to punch-out against each
 * person's expected day. OFF by default and informational only: no pay, balance or approval moves.
 * Separate from the timesheet overtime above, which counts logged hours.
 */
function WorkHoursFields({
  values,
  disabled,
  changed,
  stage
}: Readonly<{ values: AttendanceSettings; disabled: boolean; changed: (k: keyof AttendanceSettings) => boolean; stage: (d: Partial<AttendanceSettings>) => void }>) {
  const range = `Between ${minutesText(WORK_HOURS_THRESHOLD_MINUTES.min)} and ${minutesText(WORK_HOURS_THRESHOLD_MINUTES.max)}.`;
  return (
    <StagedToggle
      id="att-work-hours"
      label="Show worked hours from punches"
      hint="Off by default. Punch-in to punch-out, minus the shift break, against each person's expected day (their shift, else the workspace day; half on a half-day leave). Shows overtime and short days on My attendance, Who's in, the person card, Team Insights and the calendar CSV. Days closed automatically are estimates and are left out of totals. Informational only: nothing about pay, leave balances or approvals changes."
      checked={values.workHoursEnabled}
      disabled={disabled}
      changed={changed("workHoursEnabled")}
      onChange={(v) => stage({ workHoursEnabled: v })}
    >
      <StagedNumber
        id="att-work-hours-overtime"
        label="Overtime after (minutes over the expected day)"
        hint={`${range} Now: ${minutesText(values.workHoursOvertimeAfterMinutes)}. Extra time up to this is not called overtime.`}
        value={values.workHoursOvertimeAfterMinutes}
        min={WORK_HOURS_THRESHOLD_MINUTES.min}
        max={WORK_HOURS_THRESHOLD_MINUTES.max}
        disabled={disabled}
        onChange={(v) => stage({ workHoursOvertimeAfterMinutes: v })}
      />
      <StagedNumber
        id="att-work-hours-short"
        label="Short day after (minutes under the expected day)"
        hint={`${range} Now: ${minutesText(values.workHoursShortAfterMinutes)}. A day this close to the expected hours is not called short.`}
        value={values.workHoursShortAfterMinutes}
        min={WORK_HOURS_THRESHOLD_MINUTES.min}
        max={WORK_HOURS_THRESHOLD_MINUTES.max}
        disabled={disabled}
        onChange={(v) => stage({ workHoursShortAfterMinutes: v })}
      />
      <StagedToggle
        id="att-work-hours-day-off"
        label="Count work on a day off as overtime"
        hint="Off: hours on a weekend, holiday or full-day leave are shown on their own as day-off work. On: they count as overtime."
        checked={values.workHoursDayOffAsOvertime}
        disabled={disabled}
        changed={changed("workHoursDayOffAsOvertime")}
        onChange={(v) => stage({ workHoursDayOffAsOvertime: v })}
      />
    </StagedToggle>
  );
}

/** The Select's "no leave type" value: Radix refuses an empty string. */
const NO_LEAVE_TYPE = "__none";

/**
 * Late marks (7.x, api attendance-late-mark.service.ts): N late punch-ins in a calendar month PROPOSE a
 * leave deduction; nothing is deducted until a super admin confirms it under Attendance, Team.
 */
function LateMarkFields({
  values,
  saved,
  disabled,
  changed,
  stage,
  leaveEntitled,
  leaveTypes
}: Readonly<{
  values: AttendanceSettings;
  saved: AttendanceSettings;
  disabled: boolean;
  changed: (k: keyof AttendanceSettings) => boolean;
  stage: (d: Partial<AttendanceSettings>) => void;
  leaveEntitled: boolean;
  leaveTypes: ReadonlyArray<{ id: string; name: string; enabled: boolean }>;
}>) {
  const typeOptions: Array<[string, string]> = [
    [NO_LEAVE_TYPE, "None: record as unpaid days for payroll"],
    ...leaveTypes.filter((t) => t.enabled || t.id === values.lateMarkLeaveTypeId).map((t): [string, string] => [t.id, t.enabled ? t.name : `${t.name} (disabled)`])
  ];
  // The API sends the decimal as text ("0.5"); staging the saved value back keeps the draft clean.
  const days = Number(values.lateMarkDeductionDays);
  const stageDays = (v: string) => stage({ lateMarkDeductionDays: Number(v) === Number(saved.lateMarkDeductionDays) ? saved.lateMarkDeductionDays : Number(v) });
  return (
    <StagedToggle
      id="att-late-marks"
      label="Propose a leave deduction for repeated late punch-ins"
      hint="Off by default. Late means the same as everywhere else: after the start of the person's shift (else the workspace day) plus its grace, in their own timezone. Nothing is deducted automatically: each proposal waits for a super admin under Attendance, Team, who confirms or waives it. Lates before the rule is switched on never count."
      checked={values.lateMarkEnabled}
      disabled={disabled}
      changed={changed("lateMarkEnabled")}
      onChange={(v) => stage({ lateMarkEnabled: v })}
    >
      <StagedNumber
        id="att-late-mark-threshold"
        label="Late punch-ins per proposal (in one calendar month)"
        hint={`Between ${LATE_MARK_THRESHOLD.min} and ${LATE_MARK_THRESHOLD.max}. The month is each person's own calendar month.`}
        value={values.lateMarkThreshold}
        min={LATE_MARK_THRESHOLD.min}
        max={LATE_MARK_THRESHOLD.max}
        disabled={disabled}
        onChange={(v) => stage({ lateMarkThreshold: v })}
      />
      <StagedSelect
        id="att-late-mark-days"
        label="Days proposed each time"
        value={String(days)}
        options={LATE_MARK_DEDUCTION_DAYS.map((d): [string, string] => [String(d), d === 1 ? "1 day" : "Half a day"])}
        disabled={disabled}
        onChange={stageDays}
      />
      <StagedToggle
        id="att-late-mark-repeat"
        label="Repeat within the month"
        hint={`On: every further ${values.lateMarkThreshold} late punch-ins in the same month is another proposal. Off: at most one proposal per person per month.`}
        checked={values.lateMarkRepeat}
        disabled={disabled}
        changed={changed("lateMarkRepeat")}
        onChange={(v) => stage({ lateMarkRepeat: v })}
      />
      <StagedSelect
        id="att-late-mark-type"
        label="Deduct from"
        hint={
          leaveEntitled
            ? "Only as far as the person's balance covers it, in half days. The rest, or all of it with no leave type, is recorded as unpaid days for payroll; no balance goes below zero."
            : "Leave is not in this plan, so a confirmed deduction is recorded as unpaid days for payroll."
        }
        value={values.lateMarkLeaveTypeId ?? NO_LEAVE_TYPE}
        options={leaveEntitled ? typeOptions : [typeOptions[0]]}
        disabled={disabled || !leaveEntitled}
        onChange={(v) => stage({ lateMarkLeaveTypeId: v === NO_LEAVE_TYPE ? null : v })}
      />
    </StagedToggle>
  );
}

type BandKey = "Review" | "Concern" | "Serious";
const BANDS: ReadonlyArray<{ key: BandKey; ordinal: string }> = [
  { key: "Review", ordinal: "First" },
  { key: "Concern", ordinal: "Second" },
  { key: "Serious", ordinal: "Third" }
];

/**
 * Absence insights (7.x, api absence-score.service.ts and leave-coverage.service.ts): the Bradford
 * factor, the weekend/holiday pattern and the coverage warning. Each is OFF by default and only ever
 * shown to the person's manager and admins (the score also to the person, if allowed). Informational:
 * nothing is blocked or deducted.
 */
function AbsenceInsightFields({
  values,
  saved,
  disabled,
  changed,
  stage
}: Readonly<{ values: AttendanceSettings; saved: AttendanceSettings; disabled: boolean; changed: (k: keyof AttendanceSettings) => boolean; stage: (d: Partial<AttendanceSettings>) => void }>) {
  const problem = absenceSettingsProblem(values);
  const thresholdRange = `Between ${BRADFORD_THRESHOLD.min} and ${BRADFORD_THRESHOLD.max.toLocaleString("en-GB")}.`;
  return (
    <div className="grid min-w-0 gap-4">
      <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs leading-5 text-muted-foreground" role="note">
        These figures are a prompt for a conversation, not a decision. They only count the leave types you mark &ldquo;Counts toward absence score&rdquo; (Leave types), plus
        unapproved absences if you allow it. Leave linked to disability, pregnancy or another protected reason should never count: leave those types unmarked. Never shown to
        colleagues, in exports, on profile cards or in celebrations.
      </p>
      <StagedToggle
        id="att-bradford"
        label="Absence score (Bradford factor)"
        hint="Off by default. Over the last 52 weeks: separate absences × separate absences × total days. Weekends, holidays and days off do not split an absence. Shown to admins for everyone and to managers for their team (person card, Team Insights). When switched on, people already over a band are not announced; only later crossings are."
        checked={values.bradfordEnabled}
        disabled={disabled}
        changed={changed("bradfordEnabled")}
        onChange={(v) => stage({ bradfordEnabled: v })}
      >
        <StagedToggle
          id="att-bradford-unapproved"
          label="Count unapproved absences"
          hint="On by default. A working day with no punch, no leave, no pending request or correction and no logged time counts, from the person's first punch on. Needs attendance tracking."
          checked={values.bradfordCountUnapproved}
          disabled={disabled}
          changed={changed("bradfordCountUnapproved")}
          onChange={(v) => stage({ bradfordCountUnapproved: v })}
        />
        <StagedToggle
          id="att-bradford-self"
          label="Let people see their own score"
          hint="Off by default. On: each person sees their own score and band on My attendance. Never anyone else's."
          checked={values.bradfordVisibleToEmployee}
          disabled={disabled}
          changed={changed("bradfordVisibleToEmployee")}
          onChange={(v) => stage({ bradfordVisibleToEmployee: v })}
        />
        {BANDS.map((b) => {
          const tKey = `bradford${b.key}Threshold` as const;
          const lKey = `bradford${b.key}Label` as const;
          return (
            <div key={b.key} className="grid min-w-0 gap-3 sm:grid-cols-2">
              <StagedNumber
                id={`att-bradford-${b.key.toLowerCase()}-from`}
                label={`${b.ordinal} band from (score)`}
                hint={thresholdRange}
                value={values[tKey]}
                min={BRADFORD_THRESHOLD.min}
                max={BRADFORD_THRESHOLD.max}
                disabled={disabled}
                onChange={(v) => stage({ [tKey]: v })}
              />
              <div className="grid min-w-0 content-start gap-1.5">
                <Label htmlFor={`att-bradford-${b.key.toLowerCase()}-label`}>{`${b.ordinal} band name`}</Label>
                <Input
                  id={`att-bradford-${b.key.toLowerCase()}-label`}
                  maxLength={40}
                  disabled={disabled}
                  value={values[lKey]}
                  placeholder={b.key}
                  onChange={(e) => stage({ [lKey]: e.target.value })}
                />
                <p className="text-xs text-muted-foreground">Plain text, up to 40 characters.</p>
              </div>
            </div>
          );
        })}
      </StagedToggle>
      <StagedToggle
        id="att-absence-pattern"
        label="Absence pattern around weekends and holidays"
        hint="Off by default. Flags a person when most of their counted absences fall on the first or last working day of their week, or next to a holiday or approved leave. Same visibility as the score: admins, the person's manager, and the person only if they may see their own score."
        checked={values.absencePatternEnabled}
        disabled={disabled}
        changed={changed("absencePatternEnabled")}
        onChange={(v) => stage({ absencePatternEnabled: v })}
      >
        <StagedNumber
          id="att-absence-pattern-window"
          label="Look back (days)"
          hint={`Between ${ABSENCE_PATTERN_WINDOW_DAYS.min} and ${ABSENCE_PATTERN_WINDOW_DAYS.max}.`}
          value={values.absencePatternWindowDays}
          min={ABSENCE_PATTERN_WINDOW_DAYS.min}
          max={ABSENCE_PATTERN_WINDOW_DAYS.max}
          disabled={disabled}
          onChange={(v) => stage({ absencePatternWindowDays: v })}
        />
        <StagedNumber
          id="att-absence-pattern-share"
          label="Share of absences around weekends or holidays (%)"
          hint={`Between ${ABSENCE_PATTERN_SHARE.min} and ${ABSENCE_PATTERN_SHARE.max}.`}
          value={values.absencePatternSharePercent}
          min={ABSENCE_PATTERN_SHARE.min}
          max={ABSENCE_PATTERN_SHARE.max}
          disabled={disabled}
          onChange={(v) => stage({ absencePatternSharePercent: v })}
        />
        <StagedNumber
          id="att-absence-pattern-min"
          label="At least this many such days"
          hint={`Between ${ABSENCE_PATTERN_MIN_DAYS.min} and ${ABSENCE_PATTERN_MIN_DAYS.max}. Fewer is never flagged, whatever the share.`}
          value={values.absencePatternMinDays}
          min={ABSENCE_PATTERN_MIN_DAYS.min}
          max={ABSENCE_PATTERN_MIN_DAYS.max}
          disabled={disabled}
          onChange={(v) => stage({ absencePatternMinDays: v })}
        />
      </StagedToggle>
      <StagedToggle
        id="att-coverage"
        label="Coverage warning for leave requests"
        hint="Off by default. Warns when a request would leave too many of a department or team off on the same day. Approvers see the names of people in their own team; the person applying only sees counts. A warning only: nothing is blocked."
        checked={values.coverageWarningEnabled}
        disabled={disabled}
        changed={changed("coverageWarningEnabled")}
        onChange={(v) => stage({ coverageWarningEnabled: v })}
      >
        <StagedSelect
          id="att-coverage-group"
          label="Group people by"
          value={values.coverageGroupBy}
          options={[
            ["DEPARTMENT", "Department"],
            ["MANAGER", "Manager's team"]
          ]}
          disabled={disabled}
          onChange={(v) => stage({ coverageGroupBy: v as AttendanceSettings["coverageGroupBy"] })}
        />
        <StagedToggle
          id="att-coverage-percent-on"
          label="Warn above a share of the group"
          hint="More than this share of the group off on one day."
          checked={values.coverageThresholdPercent != null}
          disabled={disabled}
          changed={changed("coverageThresholdPercent")}
          onChange={(v) => stage({ coverageThresholdPercent: v ? (saved.coverageThresholdPercent ?? 30) : null })}
        >
          <StagedNumber
            id="att-coverage-percent"
            label="Share of the group (%)"
            hint={`Between ${COVERAGE_PERCENT.min} and ${COVERAGE_PERCENT.max}.`}
            value={values.coverageThresholdPercent ?? 30}
            min={COVERAGE_PERCENT.min}
            max={COVERAGE_PERCENT.max}
            disabled={disabled}
            onChange={(v) => stage({ coverageThresholdPercent: v })}
          />
        </StagedToggle>
        <StagedToggle
          id="att-coverage-people-on"
          label="Warn above a number of people"
          hint="More than this many people of the group off on one day."
          checked={values.coverageThresholdPeople != null}
          disabled={disabled}
          changed={changed("coverageThresholdPeople")}
          onChange={(v) => stage({ coverageThresholdPeople: v ? (saved.coverageThresholdPeople ?? 3) : null })}
        >
          <StagedNumber
            id="att-coverage-people"
            label="People off"
            hint={`Between ${COVERAGE_PEOPLE.min} and ${COVERAGE_PEOPLE.max}.`}
            value={values.coverageThresholdPeople ?? 3}
            min={COVERAGE_PEOPLE.min}
            max={COVERAGE_PEOPLE.max}
            disabled={disabled}
            onChange={(v) => stage({ coverageThresholdPeople: v })}
          />
        </StagedToggle>
        <StagedNumber
          id="att-coverage-min-group"
          label="Smallest group to warn about"
          hint={`Between ${COVERAGE_MIN_GROUP.min} and ${COVERAGE_MIN_GROUP.max}. Smaller groups get no warning, so a count never points at one person.`}
          value={values.coverageMinGroupSize}
          min={COVERAGE_MIN_GROUP.min}
          max={COVERAGE_MIN_GROUP.max}
          disabled={disabled}
          onChange={(v) => stage({ coverageMinGroupSize: v })}
        />
      </StagedToggle>
      <StagedToggle
        id="att-ai-weekly-summary"
        label="Weekly team summary for managers"
        hint="Off by default. Every Monday at 08:00 in their own timezone, each manager gets a short summary of last week for their direct reports, at the top of Team insights. With workspace AI on and budget left, AI writes it from the team's figures (people are sent as P1, P2, never by name); otherwise a fixed template does. Admins get their own team's summary only."
        checked={values.aiAttendanceSummaryEnabled}
        disabled={disabled}
        changed={changed("aiAttendanceSummaryEnabled")}
        onChange={(v) => stage({ aiAttendanceSummaryEnabled: v })}
      />
      <StagedToggle
        id="att-anomaly-alerts"
        label="Anomaly alerts"
        hint="Off by default. Tells a person's manager and the admins when something changes against that person's own recent history: a punch far from their usual place (only while location capture is on), punch-in time moving a lot, several unexplained days after none, or punching in a new way. At most once per person and kind every 14 days, never to the person. When switched on, what already looks different is recorded silently; only later changes are announced."
        checked={values.attendanceAnomalyAlertsEnabled}
        disabled={disabled}
        changed={changed("attendanceAnomalyAlertsEnabled")}
        onChange={(v) => stage({ attendanceAnomalyAlertsEnabled: v })}
      >
        <StagedNumber
          id="att-anomaly-km"
          label="Distance from the usual place (km)"
          hint={`Between ${ANOMALY_LOCATION_KM.min} and ${ANOMALY_LOCATION_KM.max}. Compared with the middle of the person's own punches over 30 days.`}
          value={values.anomalyLocationKm}
          min={ANOMALY_LOCATION_KM.min}
          max={ANOMALY_LOCATION_KM.max}
          disabled={disabled}
          onChange={(v) => stage({ anomalyLocationKm: v })}
        />
        <StagedNumber
          id="att-anomaly-shift"
          label="Punch-in time change (minutes)"
          hint={`Between ${ANOMALY_PUNCH_SHIFT_MINUTES.min} and ${ANOMALY_PUNCH_SHIFT_MINUTES.max}. Last week's average against the 4 weeks before.`}
          value={values.anomalyPunchShiftMinutes}
          min={ANOMALY_PUNCH_SHIFT_MINUTES.min}
          max={ANOMALY_PUNCH_SHIFT_MINUTES.max}
          disabled={disabled}
          onChange={(v) => stage({ anomalyPunchShiftMinutes: v })}
        />
      </StagedToggle>
      {problem && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}

function StreetMapFields({
  values,
  disabled,
  changed,
  stage
}: Readonly<{ values: AttendanceSettings; disabled: boolean; changed: (k: keyof AttendanceSettings) => boolean; stage: (d: Partial<AttendanceSettings>) => void }>) {
  const urlProblem = values.streetMapTileUrl ? tileUrlProblem(values.streetMapTileUrl) : null;
  return (
    <div className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
      <StagedToggle
        id="att-street-map"
        label="Show punch locations on a street map (loads map images from OpenStreetMap)"
        hint="Off by default: Attendance → Team → Map is then a drawing made in the browser, with no request to any map server. On, super admins (the only people who see exact punch positions) can switch to a street map; each view asks the tile server for images of the area around your sites. Your web server must also allow the tile host (CSP_IMG_SRC)."
        checked={values.streetMapEnabled}
        disabled={disabled}
        changed={changed("streetMapEnabled")}
        onChange={(v) => stage({ streetMapEnabled: v })}
      />
      {values.streetMapEnabled && (
        <>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="att-tile-url">Tile URL (optional)</Label>
            <Input
              id="att-tile-url"
              maxLength={300}
              disabled={disabled}
              value={values.streetMapTileUrl ?? ""}
              placeholder={DEFAULT_TILE_URL}
              aria-invalid={Boolean(urlProblem)}
              aria-describedby="att-tile-url-hint"
              onChange={(e) => stage({ streetMapTileUrl: e.target.value.trim() === "" ? null : e.target.value.trim() })}
            />
            <p id="att-tile-url-hint" className={cn("text-xs", urlProblem ? "text-destructive" : "text-muted-foreground")}>
              {urlProblem ?? "Empty uses OpenStreetMap. https only, with {z}, {x} and {y}; no user name, password, key or token in the URL."}
            </p>
          </div>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="att-tile-attr">Map attribution (optional)</Label>
            <Input
              id="att-tile-attr"
              maxLength={200}
              disabled={disabled}
              value={values.streetMapAttribution ?? ""}
              placeholder={DEFAULT_ATTRIBUTION}
              onChange={(e) => stage({ streetMapAttribution: e.target.value.trim() === "" ? null : e.target.value })}
            />
            <p className="text-xs text-muted-foreground">Plain text shown in the map corner. Tile providers require it; empty uses the OpenStreetMap credit.</p>
          </div>
        </>
      )}
    </div>
  );
}
