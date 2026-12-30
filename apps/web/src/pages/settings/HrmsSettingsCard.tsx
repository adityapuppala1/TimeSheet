/**
 * The module switches and workspace policies of People (HR): three sections of the People (HR)
 * settings tab (components/people/HrSettingsSections.tsx) that share one form.
 *
 * WHY one hook over three sections: the API replaces the whole HrmsSettingsInput, so the three must
 * hold one draft and save together. Saving shows the server's own 403/422 text and opens the section
 * it is about. A module the plan lacks stays visible and disabled ("Not in your plan").
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, Lock, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { EmploymentTypeKey, HrOverBudgetRule, HrPayrollProfile, HrmsSettingsInput, HrmsSettingsView, HrmsStatusView } from "@timesheet/shared";
import { HR_COMMITTEE_MIN_MEMBERS, HR_PAYROLL_PROFILE_LABELS, hrPayrollProfiles, hrPrivateCaseKinds } from "@timesheet/shared";
import { HR_ACCESS_LOG_RETENTION_DEFAULT_YEARS, HR_ACCESS_LOG_RETENTION_MAX_YEARS, HR_ACCESS_LOG_RETENTION_MESSAGE, HR_ACCESS_LOG_RETENTION_MIN_YEARS, HR_RETENTION_DEFAULT_YEARS, HR_RETENTION_MAX_YEARS, HR_RETENTION_MIN_YEARS, HR_RETENTION_YEARS_MESSAGE, SUPER_ADMIN_ONLY_TO_SWITCH_OFF, canChangeHrReachSettings, canConfigureHrms } from "@timesheet/shared";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toaster";
import { hrmsSwitchRows, parseCheckpoints, type HrmsSwitchKey } from "../../lib/hrms-settings-rows";
import { HR_KEYS_WARNING } from "../../lib/hr-approvals";
import { HR_RETENTION_SETTING_HELP } from "../../lib/hr-offboarding";
import { HR_PAYROLL_BANK_HELP, HR_PAYROLL_EXPORT_PROFILE_LABEL, HR_PAYROLL_PROFILE_HELP, HR_PAYROLL_SWITCH_HELP } from "../../lib/hr-payroll";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { HR_SETTINGS_KEY, HR_STATUS_KEY, hrApi } from "../../services/hr-api";
import { HR_COMMITTEE_KEY, hrHelpApi } from "../../services/hr-help-api";
import { HR_HIRING_SETTINGS_KEY, hrHiringApi } from "../../services/hr-hiring-api";
import { HR_HIRING_ACCESS_KEY } from "../../services/hr-positions-api";
import { useAuthStore } from "../../store/auth";

const TYPES: Array<{ key: EmploymentTypeKey; label: string }> = [
  { key: "FULL_TIME", label: "Full time" },
  { key: "PART_TIME", label: "Part time" },
  { key: "CONTRACT", label: "Contract" },
  { key: "INTERN", label: "Intern" }
];

/** The sections a problem with this form can be in; "exits" holds notice and probation review days. */
type HrmsPart = "modules" | "policies" | "periods" | "exits";

interface Draft {
  switches: Record<HrmsSwitchKey, boolean>;
  includeBankInPayrollExport: boolean;
  payrollExportProfile: HrPayrollProfile;
  checkerFallbackToSuperAdmin: boolean;
  positionRequired: boolean;
  overBudgetRule: HrOverBudgetRule;
  notice: Record<EmploymentTypeKey, string>;
  checkpoints: string;
  retentionYears: string;
  accessLogYears: string;
}

function toDraft(s: HrmsSettingsView): Draft {
  return {
    switches: { enabled: s.enabled, documentsEnabled: s.documentsEnabled, onboardingEnabled: s.onboardingEnabled, offboardingEnabled: s.offboardingEnabled, payrollEnabled: s.payrollEnabled, positionsEnabled: s.positionsEnabled, hiringEnabled: s.hiringEnabled, performanceEnabled: s.performanceEnabled, helpdeskEnabled: s.helpdeskEnabled, expensesEnabled: s.expensesEnabled, assetsEnabled: s.assetsEnabled, payEnabled: s.payEnabled, announcementsEnabled: s.announcementsEnabled, surveysEnabled: s.surveysEnabled, trainingEnabled: s.trainingEnabled, benefitsEnabled: s.benefitsEnabled, learningEnabled: s.learningEnabled, connectorsEnabled: s.connectorsEnabled, salaryEnabled: s.salaryEnabled },
    positionRequired: s.positionRequired,
    overBudgetRule: s.overBudgetRule,
    includeBankInPayrollExport: s.includeBankInPayrollExport,
    payrollExportProfile: s.payrollExportProfile,
    checkerFallbackToSuperAdmin: s.checkerFallbackToSuperAdmin,
    notice: Object.fromEntries(TYPES.map((t) => [t.key, s.noticeDaysByType[t.key] === undefined ? "" : String(s.noticeDaysByType[t.key])])) as Draft["notice"],
    checkpoints: s.probationReviewCheckpoints.join(", "),
    retentionYears: String(s.hrRecordRetentionYears ?? HR_RETENTION_DEFAULT_YEARS),
    accessLogYears: String(s.accessLogRetentionYears ?? HR_ACCESS_LOG_RETENTION_DEFAULT_YEARS)
  };
}

/** The whole input, or the first thing wrong with the draft. */
function toInput(d: Draft): { ok: true; input: HrmsSettingsInput } | { ok: false; message: string; section: HrmsPart } {
  const noticeDaysByType: HrmsSettingsInput["noticeDaysByType"] = {};
  for (const t of TYPES) {
    const raw = d.notice[t.key].trim();
    if (raw === "") continue;
    if (!/^\d+$/.test(raw) || Number(raw) > 365) return { ok: false, message: `${t.label} notice must be a whole number of days from 0 to 365.`, section: "exits" };
    noticeDaysByType[t.key] = Number(raw);
  }
  const cp = parseCheckpoints(d.checkpoints);
  if (!cp.ok) return { ok: false, message: cp.message, section: "exits" };
  const years = d.retentionYears.trim();
  const yearsNumber = Number(years);
  if (!/^\d+$/.test(years) || yearsNumber < HR_RETENTION_MIN_YEARS || yearsNumber > HR_RETENTION_MAX_YEARS) return { ok: false, message: HR_RETENTION_YEARS_MESSAGE, section: "periods" };
  const logYears = d.accessLogYears.trim();
  const logYearsNumber = Number(logYears);
  if (!/^\d+$/.test(logYears) || logYearsNumber < HR_ACCESS_LOG_RETENTION_MIN_YEARS || logYearsNumber > HR_ACCESS_LOG_RETENTION_MAX_YEARS) return { ok: false, message: HR_ACCESS_LOG_RETENTION_MESSAGE, section: "periods" };
  return {
    ok: true,
    input: { ...d.switches, noticeDaysByType, probationReviewCheckpoints: cp.days, includeBankInPayrollExport: d.includeBankInPayrollExport, payrollExportProfile: d.payrollExportProfile, checkerFallbackToSuperAdmin: d.checkerFallbackToSuperAdmin, positionRequired: d.positionRequired, overBudgetRule: d.overBudgetRule, hrRecordRetentionYears: yearsNumber, accessLogRetentionYears: logYearsNumber }
  };
}

/** How many individual settings differ between two drafts (a switch, a notice field and a text field each count once). */
export function changedCount(a: Draft, b: Draft): number {
  let n = 0;
  for (const k of Object.keys(a.switches) as HrmsSwitchKey[]) if (a.switches[k] !== b.switches[k]) n++;
  for (const t of TYPES) if (a.notice[t.key] !== b.notice[t.key]) n++;
  const plain = ["includeBankInPayrollExport", "payrollExportProfile", "checkerFallbackToSuperAdmin", "positionRequired", "overBudgetRule", "checkpoints", "retentionYears", "accessLogYears"] as const;
  for (const k of plain) if (a[k] !== b[k]) n++;
  return n;
}

/** Which section holds the first edited value, so a refused save opens it. */
function firstChangedPart(d: Draft, saved: Draft): HrmsPart {
  if (JSON.stringify(d.switches) !== JSON.stringify(saved.switches)) return "modules";
  return d.retentionYears === saved.retentionYears && d.accessLogYears === saved.accessLogYears ? "policies" : "periods";
}

interface ReadinessItem {
  id: string;
  ok: boolean;
  text: string;
}

/** What is still unset, from the saved settings the page already loaded. Display only. */
function readinessItems(saved: HrmsSettingsView, d: Draft, privacyNotice: string | undefined, openReports: number | undefined): ReadinessItem[] {
  const noticeSet = TYPES.filter((t) => d.notice[t.key].trim() !== "").length;
  const items = [
    { id: "core", ok: d.switches.enabled, text: d.switches.enabled ? "People (HR) is switched on" : "People (HR) is off" },
    { id: "keys", ok: saved.encryptionKeysConfigured !== false, text: saved.encryptionKeysConfigured === false ? "Encryption keys are not set up" : "Encryption keys are set up" },
    { id: "notice", ok: noticeSet > 0, text: noticeSet > 0 ? `Notice rules set for ${noticeSet} of ${TYPES.length} employment types` : "No notice rules set yet" },
    { id: "probation", ok: parseCheckpoints(d.checkpoints).ok && d.checkpoints.trim() !== "", text: d.checkpoints.trim() !== "" ? "Probation reviews are scheduled" : "No probation review days set" },
    { id: "approver", ok: d.checkerFallbackToSuperAdmin, text: d.checkerFallbackToSuperAdmin ? "A super admin can approve when no other checker exists" : "Changes wait for a second HR approver (no super admin fallback)" }
  ];
  if (openReports !== undefined) {
    const all = openReports === hrPrivateCaseKinds.length;
    items.push({ id: "committee", ok: all, text: all ? "Committee members are chosen" : `Choose committee members in Private reports: ${HR_COMMITTEE_MIN_MEMBERS} for each kind of report` });
  }
  // Only known where hiring is on and this person may read its settings.
  if (privacyNotice === undefined) return items;
  const written = privacyNotice.trim() !== "";
  return [...items, { id: "candidate-notice", ok: written, text: written ? "Candidate privacy notice is written" : "Write the candidate privacy notice in Hiring, before the careers page opens" }];
}

/** The saved candidate privacy notice; undefined while unknown. */
function useCandidateNotice(mayRead: boolean, status: HrmsStatusView | undefined): string | undefined {
  const settings = useQuery({ queryKey: HR_HIRING_SETTINGS_KEY, queryFn: hrHiringApi.settings, enabled: mayRead && Boolean(status?.enabled.hiring), refetchOnWindowFocus: false, retry: false });
  return settings.data?.careers.privacyNotice;
}

/** How many kinds of private report can be raised now; undefined while unknown, or with HR help off. */
function useOpenReportKinds(mayRead: boolean, status: HrmsStatusView | undefined): number | undefined {
  const committee = useQuery({ queryKey: HR_COMMITTEE_KEY, queryFn: hrHelpApi.committee, enabled: mayRead && Boolean(status?.enabled.helpdesk), refetchOnWindowFocus: false, retry: false });
  return committee.data?.open.length;
}

function ReadinessTile({ items }: Readonly<{ items: ReadinessItem[] }>) {
  const done = items.filter((i) => i.ok).length;
  return (
    <section aria-label="Setup readiness" className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Setup readiness</h3>
        <span className="text-xs tabular-nums text-muted-foreground">{`${done} of ${items.length} ready`}</span>
      </div>
      <div role="progressbar" aria-label="Setup readiness" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done} className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary motion-safe:transition-[width] motion-safe:duration-500" style={{ width: `${(done / items.length) * 100}%` }} />
      </div>
      <ul className="grid gap-1.5 sm:grid-cols-2">
        {items.map((i) => (
          <li key={i.id} className="flex min-w-0 items-start gap-2 text-sm">
            {i.ok ? <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" /> : <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />}
            <span className={i.ok ? "min-w-0 break-words" : "min-w-0 break-words font-medium"}>
              {i.text}
              <span className="sr-only">{i.ok ? " (ready)" : " (needs attention)"}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The switch inside a 44px target, so a thumb finds it on a phone. */
function Toggle({ id, describedBy, checked, disabled, onChange }: { id: string; describedBy?: string; checked: boolean; disabled: boolean; onChange: (v: boolean) => void }) {
  return (
    <span className="flex h-11 w-11 shrink-0 items-center justify-center">
      <Switch id={id} aria-describedby={describedBy} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </span>
  );
}

function withStored(edited: Draft | null, saved: HrmsSettingsView | undefined): Draft | null {
  if (!edited || !saved) return edited;
  const { notice, checkpoints } = toDraft(saved);
  return { ...edited, notice, checkpoints };
}

export function useHrmsSettingsForm(readOnly: boolean, onRefused: (section: HrmsPart) => void) {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  // The prop wins when it is stricter; a user without hr:config can never edit, whatever is passed.
  const locked = readOnly || !canConfigureHrms(user);
  // A few fields decide what HR itself can see or do: a super admin's (SUPER_ADMIN_ONLY_SETTINGS.hrms), refused by the server too.
  const reachLocked = locked || !canChangeHrReachSettings(user);
  // No refetch on focus: a background refetch must not race unsaved edits.
  const settings = useQuery({ queryKey: HR_SETTINGS_KEY, queryFn: hrApi.settings, refetchOnWindowFocus: false });
  const status = useQuery({ queryKey: HR_STATUS_KEY, queryFn: hrApi.status });
  const privacyNotice = useCandidateNotice(canConfigureHrms(user), status.data);
  const openReports = useOpenReportKinds(canConfigureHrms(user), status.data);
  const [edited, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Seed the draft on first load only. Later refetches never overwrite edits in progress; this
  // form's own successful save re-seeds it (below) from the view the server returned.
  useEffect(() => {
    if (settings.data) setDraft((current) => current ?? toDraft(settings.data));
  }, [settings.data]);

  // Notice and probation days are changed under "Exits and probation": always send what is stored now.
  const draft = withStored(edited, settings.data);

  const save = useMutation({
    mutationFn: (input: HrmsSettingsInput) => hrApi.saveSettings(input),
    onSuccess: (result) => {
      setDraft(toDraft(result));
      queryClient.setQueryData(HR_SETTINGS_KEY, result);
      setProblem(null);
      toast.success("Saved");
      runInBackground(queryClient.invalidateQueries({ queryKey: HR_SETTINGS_KEY }));
      runInBackground(queryClient.invalidateQueries({ queryKey: HR_STATUS_KEY }));
      runInBackground(queryClient.invalidateQueries({ queryKey: HR_HIRING_ACCESS_KEY }));
    },
    onError: (err: unknown) => {
      const message = serverMessage(err, "Try again.");
      setProblem(message);
      if (draft && settings.data) onRefused(firstChangedPart(draft, toDraft(settings.data)));
      toast.error("Could not save", { description: message });
    }
  });

  const loading = settings.isLoading || status.isLoading;
  const data = !loading && !settings.isError && !status.isError && settings.data && status.data && draft ? { saved: settings.data, status: status.data, draft } : null;
  const rows = data ? hrmsSwitchRows(data.status, { ...data.saved, ...data.draft.switches }) : [];
  const changes = data ? changedCount(data.draft, toDraft(data.saved)) : 0;

  const submit = () => {
    if (!data) return;
    const parsed = toInput(data.draft);
    if (!parsed.ok) {
      setProblem(parsed.message);
      onRefused(parsed.section);
      return;
    }
    setProblem(null);
    save.mutate(parsed.input);
  };

  return {
    locked,
    reachLocked,
    loading,
    data,
    rows,
    changes,
    dirty: data ? JSON.stringify(data.draft) !== JSON.stringify(toDraft(data.saved)) : false,
    problem,
    saving: save.isPending,
    submit,
    set: (patch: Partial<Draft>) => data && setDraft({ ...data.draft, ...patch }),
    privacyNotice,
    openReports,
    errorText: serverMessage(settings.error ?? status.error, "People (HR) settings could not be loaded."),
    retry: () => {
      runInBackground(settings.refetch());
      runInBackground(status.refetch());
    }
  };
}

export type HrmsForm = ReturnType<typeof useHrmsSettingsForm>;

export function HrmsReadiness({ form }: Readonly<{ form: HrmsForm }>) {
  if (!form.data) return null;
  return <ReadinessTile items={readinessItems(form.data.saved, form.data.draft, form.privacyNotice, form.openReports)} />;
}

/** One section's fields: "modules", "policies" (approval and payroll) or "periods" (retention). */
export function HrmsFields({ form, part }: Readonly<{ form: HrmsForm; part: "modules" | "policies" | "periods" }>) {
  if (form.loading) return <Skeleton className="h-64 w-full" />;
  if (!form.data) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 p-3">
        <p role="alert" className="text-sm text-destructive">{form.errorText}</p>
        <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" onClick={form.retry}>Try again</Button>
      </div>
    );
  }
  const { saved, status, draft } = form.data;
  const { rows, locked, reachLocked, set } = form;
  const why = (text: string) => reachLocked && !locked && <p className="mt-1 text-xs font-medium text-muted-foreground">{text}</p>;
  // On: only a super admin switches these off, because that would open locked months or stop private reports.
  const staysOn = (key: HrmsSwitchKey) => reachLocked && saved[key] === true && (SUPER_ADMIN_ONLY_TO_SWITCH_OFF.hrms as readonly string[]).includes(key);
  const setSwitch = (key: HrmsSwitchKey, v: boolean) => set({ switches: { ...draft.switches, [key]: v } });

  if (part === "modules") {
    return (
    <div className="grid gap-3 sm:grid-cols-2">
      {saved.encryptionKeysConfigured === false && (
        <p role="alert" className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-ink sm:col-span-2">{HR_KEYS_WARNING}</p>
      )}
      {rows.map((row, idx) => {
        const id = `hrms-switch-${row.key}`;
        return (
          <div key={row.key} className={`flex min-w-0 items-start gap-3 rounded-xl border bg-card p-3 shadow-xs transition-colors hover:border-primary/35 sm:p-4 ${idx === 0 ? "border-primary/40 sm:col-span-2" : "border-border"} ${row.checked ? "" : "opacity-90"}`}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Label htmlFor={id}>{row.label}</Label>
                {row.disabledReason === "Not in your plan" && (
                  <Badge id={`${id}-reason`} variant="secondary" className="gap-1">
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    Not in your plan
                  </Badge>
                )}
              </div>
              <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{row.description}</p>
              {row.key === "payrollEnabled" && <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{HR_PAYROLL_SWITCH_HELP}</p>}
              {row.disabledReason === "Switch on People (HR) first" && <p id={`${id}-reason`} className="mt-1 text-xs font-medium text-warning-ink">Switch on People (HR) first.</p>}
              {staysOn(row.key) && why("Only a super admin can switch this off.")}
            </div>
            <Toggle id={id} describedBy={row.disabledReason ? `${id}-reason` : undefined} checked={row.checked} disabled={locked || row.disabledReason !== null || staysOn(row.key)} onChange={(v) => setSwitch(row.key, v)} />
          </div>
        );
      })}
    </div>
    );
  }
  if (part === "policies") {
    return (
    <div className="grid gap-3">
      {(status.entitled.hiring || draft.switches.hiringEnabled) && (
        <>
          <div className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4">
            <div className="min-w-0 flex-1">
              <Label htmlFor="hrms-position-required">A hiring request must name a position</Label>
              <p id="hrms-position-required-help" className="mt-0.5 text-xs leading-5 text-muted-foreground">Has no effect while Positions is off.</p>
            </div>
            <Toggle id="hrms-position-required" describedBy="hrms-position-required-help" checked={draft.positionRequired} disabled={locked} onChange={(v) => set({ positionRequired: v })} />
          </div>
          <div className="grid min-w-0 gap-1.5 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4">
            <Label htmlFor="hrms-over-budget">Who may submit a request that is not in budget</Label>
            <select
              id="hrms-over-budget"
              className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm sm:max-w-xs"
              disabled={locked}
              value={draft.overBudgetRule}
              aria-describedby="hrms-over-budget-help"
              onChange={(e) => set({ overBudgetRule: e.target.value as HrOverBudgetRule })}
            >
              <option value="ANYONE">Anyone who can raise one</option>
              <option value="HR_ADMIN_ONLY">HR admin only</option>
            </select>
            <p id="hrms-over-budget-help" className="text-xs leading-5 text-muted-foreground">Its approval chain applies either way.</p>
          </div>
        </>
      )}
      <div className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:border-primary/35 sm:p-4">
        <div className="min-w-0 flex-1">
          <Label htmlFor="hrms-bank">Include bank details in the payroll export</Label>
          <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{HR_PAYROLL_BANK_HELP}</p>
          {why("Only a super admin can add bank details to an export.")}
        </div>
        <Toggle id="hrms-bank" checked={draft.includeBankInPayrollExport} disabled={reachLocked} onChange={(v) => set({ includeBankInPayrollExport: v })} />
      </div>
      <div className="grid min-w-0 gap-1.5 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:border-primary/35 sm:p-4">
        <Label htmlFor="hrms-payroll-profile">{HR_PAYROLL_EXPORT_PROFILE_LABEL}</Label>
        <select
          id="hrms-payroll-profile"
          className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm sm:min-h-9 sm:max-w-xs"
          disabled={locked}
          value={draft.payrollExportProfile}
          aria-describedby="hrms-payroll-profile-hint"
          onChange={(e) => set({ payrollExportProfile: e.target.value as HrPayrollProfile })}
        >
          {hrPayrollProfiles.map((p) => (
            <option key={p} value={p}>
              {HR_PAYROLL_PROFILE_LABELS[p]}
            </option>
          ))}
        </select>
        <p id="hrms-payroll-profile-hint" className="text-xs leading-5 text-muted-foreground">{`Pre-selected when someone exports a month. ${HR_PAYROLL_PROFILE_HELP}`}</p>
      </div>
      <div className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:border-primary/35 sm:p-4">
        <div className="min-w-0 flex-1">
          <Label htmlFor="hrms-fallback">Let a super admin approve when no other HR checker exists</Label>
          <p className="mt-0.5 text-xs leading-5 text-muted-foreground">Sensitive HR changes need a second person. Off means a change waits until another HR approver exists. On lets a super admin step in, and the approval is recorded as a fallback.</p>
          {why("Only a super admin can change this, because it decides who approves HR's own changes.")}
        </div>
        <Toggle id="hrms-fallback" checked={draft.checkerFallbackToSuperAdmin} disabled={reachLocked} onChange={(v) => set({ checkerFallbackToSuperAdmin: v })} />
      </div>
    </div>
    );
  }
  return (
    <div className="grid gap-4">
      <p className="rounded-xl border border-border bg-card p-3 text-sm shadow-xs sm:p-4">
        Notice period and probation review days are in{" "}
        <Link to="/app/settings?tab=people&section=exits" className="focus-ring inline-flex min-h-11 items-center font-medium text-primary underline">
          Exits and probation
        </Link>
        .
      </p>
      <div className="grid gap-1.5 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4">
        <Label htmlFor="hrms-retention">Keep HR records for this many years after someone leaves</Label>
        <Input id="hrms-retention" className="min-h-11 sm:min-h-9 sm:max-w-40" inputMode="numeric" disabled={locked} value={draft.retentionYears} onChange={(e) => set({ retentionYears: e.target.value })} aria-describedby="hrms-retention-hint" />
        <p id="hrms-retention-hint" className="text-xs text-muted-foreground">{`${HR_RETENTION_SETTING_HELP} Whole years from ${HR_RETENTION_MIN_YEARS} to ${HR_RETENTION_MAX_YEARS}.`}</p>
      </div>
      <div className="grid gap-1.5 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4">
        <Label htmlFor="hrms-access-log-retention">Keep data access log rows for this many years</Label>
        <Input id="hrms-access-log-retention" className="min-h-11 sm:min-h-9 sm:max-w-40" inputMode="numeric" disabled={reachLocked} value={draft.accessLogYears} onChange={(e) => set({ accessLogYears: e.target.value })} aria-describedby="hrms-access-log-retention-hint" />
        <p id="hrms-access-log-retention-hint" className="text-xs text-muted-foreground">{`Older rows in People > Data access log are deleted each night. Other audit records are not affected. Whole years from ${HR_ACCESS_LOG_RETENTION_MIN_YEARS} to ${HR_ACCESS_LOG_RETENTION_MAX_YEARS}. The default is ${HR_ACCESS_LOG_RETENTION_DEFAULT_YEARS}.`}</p>
        {why("Only a super admin can change this, because the log shows who in HR opened which record.")}
      </div>
    </div>
  );
}

/** Shown only while there is something to save or a refusal to read. */
export function HrmsSaveBar({ form }: Readonly<{ form: HrmsForm }>) {
  if (form.locked || (!form.dirty && !form.problem)) return null;
  const plural = form.changes === 1 ? "setting" : "settings";
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/40 bg-card p-3 pr-16 shadow-lg" role="region" aria-label="Unsaved module and policy changes" data-testid="hrms-save-bar">
      <Button className="min-h-11" onClick={form.submit} disabled={!form.dirty || form.saving}>
        <Save className="mr-2 h-4 w-4" aria-hidden="true" />
        {form.saving ? "Saving..." : "Save changes"}
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {form.dirty ? `You have unsaved changes (${form.changes} ${plural}).` : "All changes saved."}
      </span>
      {form.problem && <p role="alert" className="w-full text-sm text-destructive">{form.problem}</p>}
    </div>
  );
}
