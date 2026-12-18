/**
 * WHAT: the People (HR) settings, mounted in two places: the "People (HR)" tab of Workspace settings
 * (super admins) and /app/people/settings (anyone holding hr:view, editing with hr:config).
 * WHY two places: Workspace settings is a super-admin-only route, so an HR_ADMIN could otherwise
 * never switch HRMS on. Both mount THIS component, so the rules cannot drift apart.
 *
 * Shape: a board over folding sections (settings-sections.tsx), one Save for the whole form. Saving
 * sends the whole HrmsSettingsInput (the API replaces it) and shows the server's own 403/422 text.
 * A module the plan lacks stays visible and disabled ("Not in your plan"); it is never hidden.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, Lock, Save, ShieldCheck, SlidersHorizontal, UserCheck } from "lucide-react";
import { useEffect, useState } from "react";
import type { EmploymentTypeKey, HrPayrollProfile, HrmsSettingsInput, HrmsSettingsView } from "@timesheet/shared";
import { HR_PAYROLL_PROFILE_LABELS, hrPayrollProfiles } from "@timesheet/shared";
import { HR_ACCESS_LOG_RETENTION_DEFAULT_YEARS, HR_ACCESS_LOG_RETENTION_MAX_YEARS, HR_ACCESS_LOG_RETENTION_MESSAGE, HR_ACCESS_LOG_RETENTION_MIN_YEARS, HR_RETENTION_DEFAULT_YEARS, HR_RETENTION_MAX_YEARS, HR_RETENTION_MIN_YEARS, HR_RETENTION_YEARS_MESSAGE, canConfigureHrms } from "@timesheet/shared";
import { SectionBoard, SettingsSection, useOpenSections, type BoardEntry } from "../../components/settings/settings-sections";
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
import { useAuthStore } from "../../store/auth";

const PREFIX = "hrms";
const OPEN_KEY = "ts.settings.hrms.open";

const TYPES: Array<{ key: EmploymentTypeKey; label: string }> = [
  { key: "FULL_TIME", label: "Full time" },
  { key: "PART_TIME", label: "Part time" },
  { key: "CONTRACT", label: "Contract" },
  { key: "INTERN", label: "Intern" }
];

interface Draft {
  switches: Record<HrmsSwitchKey, boolean>;
  includeBankInPayrollExport: boolean;
  payrollExportProfile: HrPayrollProfile;
  checkerFallbackToSuperAdmin: boolean;
  notice: Record<EmploymentTypeKey, string>;
  checkpoints: string;
  retentionYears: string;
  accessLogYears: string;
}

function toDraft(s: HrmsSettingsView): Draft {
  return {
    switches: { enabled: s.enabled, documentsEnabled: s.documentsEnabled, onboardingEnabled: s.onboardingEnabled, offboardingEnabled: s.offboardingEnabled, payrollEnabled: s.payrollEnabled },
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
function toInput(d: Draft): { ok: true; input: HrmsSettingsInput } | { ok: false; message: string } {
  const noticeDaysByType: HrmsSettingsInput["noticeDaysByType"] = {};
  for (const t of TYPES) {
    const raw = d.notice[t.key].trim();
    if (raw === "") continue;
    if (!/^\d+$/.test(raw) || Number(raw) > 365) return { ok: false, message: `${t.label} notice must be a whole number of days from 0 to 365.` };
    noticeDaysByType[t.key] = Number(raw);
  }
  const cp = parseCheckpoints(d.checkpoints);
  if (!cp.ok) return { ok: false, message: cp.message };
  const years = d.retentionYears.trim();
  const yearsNumber = Number(years);
  if (!/^\d+$/.test(years) || yearsNumber < HR_RETENTION_MIN_YEARS || yearsNumber > HR_RETENTION_MAX_YEARS) return { ok: false, message: HR_RETENTION_YEARS_MESSAGE };
  const logYears = d.accessLogYears.trim();
  const logYearsNumber = Number(logYears);
  if (!/^\d+$/.test(logYears) || logYearsNumber < HR_ACCESS_LOG_RETENTION_MIN_YEARS || logYearsNumber > HR_ACCESS_LOG_RETENTION_MAX_YEARS) return { ok: false, message: HR_ACCESS_LOG_RETENTION_MESSAGE };
  return {
    ok: true,
    input: { ...d.switches, noticeDaysByType, probationReviewCheckpoints: cp.days, includeBankInPayrollExport: d.includeBankInPayrollExport, payrollExportProfile: d.payrollExportProfile, checkerFallbackToSuperAdmin: d.checkerFallbackToSuperAdmin, hrRecordRetentionYears: yearsNumber, accessLogRetentionYears: logYearsNumber }
  };
}

/** How many individual settings differ between two drafts (a switch, a notice field and a text field each count once). */
export function changedCount(a: Draft, b: Draft): number {
  let n = 0;
  for (const k of Object.keys(a.switches) as HrmsSwitchKey[]) if (a.switches[k] !== b.switches[k]) n++;
  for (const t of TYPES) if (a.notice[t.key] !== b.notice[t.key]) n++;
  const plain = ["includeBankInPayrollExport", "payrollExportProfile", "checkerFallbackToSuperAdmin", "checkpoints", "retentionYears", "accessLogYears"] as const;
  for (const k of plain) if (a[k] !== b[k]) n++;
  return n;
}

interface ReadinessItem {
  id: string;
  ok: boolean;
  text: string;
}

/** What is still unset, from the saved settings the page already loaded. Display only. */
function readinessItems(saved: HrmsSettingsView, d: Draft): ReadinessItem[] {
  const noticeSet = TYPES.filter((t) => d.notice[t.key].trim() !== "").length;
  return [
    { id: "core", ok: d.switches.enabled, text: d.switches.enabled ? "People (HR) is switched on" : "People (HR) is off" },
    { id: "keys", ok: saved.encryptionKeysConfigured !== false, text: saved.encryptionKeysConfigured === false ? "Encryption keys are not set up" : "Encryption keys are set up" },
    { id: "notice", ok: noticeSet > 0, text: noticeSet > 0 ? `Notice rules set for ${noticeSet} of ${TYPES.length} employment types` : "No notice rules set yet" },
    { id: "probation", ok: parseCheckpoints(d.checkpoints).ok && d.checkpoints.trim() !== "", text: d.checkpoints.trim() !== "" ? "Probation reviews are scheduled" : "No probation review days set" },
    { id: "approver", ok: d.checkerFallbackToSuperAdmin, text: d.checkerFallbackToSuperAdmin ? "A super admin can approve when no other checker exists" : "Changes wait for a second HR approver (no super admin fallback)" }
  ];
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

export function HrmsSettingsCard({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  // The prop wins when it is stricter; a user without hr:config can never edit, whatever is passed.
  const locked = readOnly || !canConfigureHrms(user);
  // No refetch on focus: a background refetch must not race unsaved edits.
  const settings = useQuery({ queryKey: HR_SETTINGS_KEY, queryFn: hrApi.settings, refetchOnWindowFocus: false });
  const status = useQuery({ queryKey: HR_STATUS_KEY, queryFn: hrApi.status });
  const sections = useOpenSections(OPEN_KEY, ["modules"]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Seed the draft on first load only. Later refetches never overwrite edits in progress; this
  // card's own successful save re-seeds it (below) from the view the server returned.
  useEffect(() => {
    if (settings.data) setDraft((current) => current ?? toDraft(settings.data));
  }, [settings.data]);

  const save = useMutation({
    mutationFn: (input: HrmsSettingsInput) => hrApi.saveSettings(input),
    onSuccess: (result) => {
      setDraft(toDraft(result));
      queryClient.setQueryData(HR_SETTINGS_KEY, result);
      setProblem(null);
      toast.success("Saved");
      runInBackground(queryClient.invalidateQueries({ queryKey: HR_SETTINGS_KEY }));
      runInBackground(queryClient.invalidateQueries({ queryKey: HR_STATUS_KEY }));
    },
    onError: (err: unknown) => {
      const message = serverMessage(err, "Try again.");
      setProblem(message);
      toast.error("Could not save", { description: message });
    }
  });

  const rows = status.data && settings.data && draft ? hrmsSwitchRows(status.data, { ...settings.data, ...draft.switches }) : [];

  if (settings.isLoading || status.isLoading) return <Skeleton className="h-64 w-full" />;
  if (settings.isError || status.isError || !settings.data || !status.data || !draft) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 p-3">
        <p role="alert" className="text-sm text-destructive">{serverMessage(settings.error ?? status.error, "People (HR) settings could not be loaded.")}</p>
        <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" onClick={() => { runInBackground(settings.refetch()); runInBackground(status.refetch()); }}>Retry</Button>
      </div>
    );
  }

  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const setSwitch = (key: HrmsSwitchKey, v: boolean) => set({ switches: { ...draft.switches, [key]: v } });
  const onCount = rows.filter((r) => r.checked).length;
  const coreRow = rows[0];
  const dirty = JSON.stringify(draft) !== JSON.stringify(toDraft(settings.data));
  const changes = changedCount(draft, toDraft(settings.data));
  const plural = changes === 1 ? "setting" : "settings";

  const parsedCheckpoints = parseCheckpoints(draft.checkpoints);
  const reviewDays = parsedCheckpoints.ok && parsedCheckpoints.days.length > 0 ? parsedCheckpoints.days.length : "No";

  const notInPlan = !coreRow.entitled && !coreRow.checked;
  let modulesState: BoardEntry["state"] = "ready";
  if (notInPlan) modulesState = "off";
  else if (coreRow.checked) modulesState = "live";

  const board: BoardEntry[] = [
    {
      id: "modules",
      name: "Modules",
      blurb: "Which HR modules are switched on for this workspace.",
      Icon: ShieldCheck,
      value: `${onCount} of ${rows.length} on`,
      state: modulesState,
      stateLabel: notInPlan ? "Not in your plan" : undefined
    },
    { id: "policies", name: "Approval and payroll policy", blurb: "Bank details in the payroll export, and who may approve when no HR checker exists.", Icon: UserCheck, state: "ready", stateLabel: "Policy" },
    {
      id: "periods",
      name: "Notice, probation and retention",
      blurb: "Notice days per employment type, the days at which a probation review falls due, and how long HR records are kept.",
      Icon: SlidersHorizontal,
      value: `${reviewDays} review days`,
      state: "ready",
      stateLabel: "Policy"
    }
  ];
  const shell = (id: string) => {
    const e = board.find((b) => b.id === id)!;
    return { id, prefix: PREFIX, name: e.name, blurb: e.blurb, state: e.state, stateLabel: e.stateLabel, Icon: e.Icon, open: sections.isOpen(id), onToggle: () => sections.toggle(id) };
  };

  const submit = () => {
    const parsed = toInput(draft);
    if (!parsed.ok) {
      setProblem(parsed.message);
      return;
    }
    setProblem(null);
    save.mutate(parsed.input);
  };

  return (
    <div className="grid min-w-0 gap-4">
      <SectionBoard
        title="People (HR)"
        summary={coreRow.checked ? "HR is switched on. Pick a section to change how it behaves." : "HR is off. Switch on People (HR) in Modules to use the HR roles and pages."}
        entries={board}
        onPick={(id) => sections.reveal(id, PREFIX)}
      />
      <ReadinessTile items={readinessItems(settings.data, draft)} />
      {locked && (
        <p className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground" data-testid="hrms-readonly-note">
          <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
          You can see these settings but not change them. Changing them needs the HR configuration permission.
        </p>
      )}

      <SettingsSection {...shell("modules")}>
        <div className="grid gap-3 sm:grid-cols-2">
          {settings.data.encryptionKeysConfigured === false && (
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
                </div>
                <Toggle id={id} describedBy={row.disabledReason ? `${id}-reason` : undefined} checked={row.checked} disabled={locked || row.disabledReason !== null} onChange={(v) => setSwitch(row.key, v)} />
              </div>
            );
          })}
        </div>
      </SettingsSection>

      <SettingsSection {...shell("policies")}>
        <div className="grid gap-3">
          <div className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:border-primary/35 sm:p-4">
            <div className="min-w-0 flex-1">
              <Label htmlFor="hrms-bank">Include bank details in the payroll export</Label>
              <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{HR_PAYROLL_BANK_HELP}</p>
            </div>
            <Toggle id="hrms-bank" checked={draft.includeBankInPayrollExport} disabled={locked} onChange={(v) => set({ includeBankInPayrollExport: v })} />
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
            </div>
            <Toggle id="hrms-fallback" checked={draft.checkerFallbackToSuperAdmin} disabled={locked} onChange={(v) => set({ checkerFallbackToSuperAdmin: v })} />
          </div>
        </div>
      </SettingsSection>

      <SettingsSection {...shell("periods")}>
        <fieldset className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4" disabled={locked}>
          <legend className="text-sm font-medium">Notice period in days</legend>
          <p className="text-xs text-muted-foreground">Leave a type empty for no notice rule. Whole days from 0 to 365.</p>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {TYPES.map((t) => (
              <div key={t.key} className="grid gap-1.5">
                <Label htmlFor={`hrms-notice-${t.key}`}>{t.label}</Label>
                <Input
                  id={`hrms-notice-${t.key}`}
                  inputMode="numeric"
                  className="min-h-11 sm:min-h-9"
                  placeholder="No rule"
                  value={draft.notice[t.key]}
                  onChange={(e) => set({ notice: { ...draft.notice, [t.key]: e.target.value } })}
                />
              </div>
            ))}
          </div>
        </fieldset>
        <div className="grid gap-1.5 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4">
          <Label htmlFor="hrms-checkpoints">Probation review days</Label>
          <Input id="hrms-checkpoints" className="min-h-11 sm:min-h-9" inputMode="numeric" disabled={locked} value={draft.checkpoints} onChange={(e) => set({ checkpoints: e.target.value })} aria-describedby="hrms-checkpoints-hint" />
          <p id="hrms-checkpoints-hint" className="text-xs text-muted-foreground">Days after joining, separated by commas, for example 30, 60, 90. Up to 6 days, between 1 and 730, each later than the last.</p>
        </div>
        <div className="grid gap-1.5 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4">
          <Label htmlFor="hrms-retention">Keep HR records for this many years after someone leaves</Label>
          <Input id="hrms-retention" className="min-h-11 sm:min-h-9 sm:max-w-40" inputMode="numeric" disabled={locked} value={draft.retentionYears} onChange={(e) => set({ retentionYears: e.target.value })} aria-describedby="hrms-retention-hint" />
          <p id="hrms-retention-hint" className="text-xs text-muted-foreground">{`${HR_RETENTION_SETTING_HELP} Whole years from ${HR_RETENTION_MIN_YEARS} to ${HR_RETENTION_MAX_YEARS}.`}</p>
        </div>
        <div className="grid gap-1.5 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4">
          <Label htmlFor="hrms-access-log-retention">Keep data access log rows for this many years</Label>
          <Input id="hrms-access-log-retention" className="min-h-11 sm:min-h-9 sm:max-w-40" inputMode="numeric" disabled={locked} value={draft.accessLogYears} onChange={(e) => set({ accessLogYears: e.target.value })} aria-describedby="hrms-access-log-retention-hint" />
          <p id="hrms-access-log-retention-hint" className="text-xs text-muted-foreground">{`Older rows in People > Data access log are deleted each night. Other audit records are not affected. Whole years from ${HR_ACCESS_LOG_RETENTION_MIN_YEARS} to ${HR_ACCESS_LOG_RETENTION_MAX_YEARS}. The default is ${HR_ACCESS_LOG_RETENTION_DEFAULT_YEARS}.`}</p>
        </div>
      </SettingsSection>

      {problem && <p role="alert" className="rounded-md border border-destructive/30 px-3 py-2 text-sm text-destructive">{problem}</p>}
      {!locked && (
        <div className="sticky bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] z-10 -mx-1 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card/95 py-2 pl-3 pr-16 lg:bottom-0 lg:pr-3 shadow-md backdrop-blur" data-testid="hrms-save-bar">
          <Button className="min-h-11 sm:min-h-9" onClick={submit} disabled={!dirty || save.isPending}>
            <Save className="mr-2 h-4 w-4" aria-hidden="true" />
            {save.isPending ? "Saving..." : "Save changes"}
          </Button>
          <span role="status" className="text-xs text-muted-foreground">
            {dirty ? `You have unsaved changes (${changes} ${plural}).` : "All changes saved."}
          </span>
        </div>
      )}
    </div>
  );
}
