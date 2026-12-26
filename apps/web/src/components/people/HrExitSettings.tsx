/** HR settings, Exits and probation (hr:config; hr:view may read): notice, probation review days, clearance and the settlement date. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Save, Scale } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import {
  canConfigureHrms,
  canViewHrms,
  type HrmsSettingsInput,
  type HrmsSettingsView,
  HR_CLEARANCE_AREA_LABELS,
  HR_CLEARANCE_CHECK_LABELS,
  HR_SETTLEMENT_DAY_KIND_LABELS,
  HR_SETTLEMENT_LEGAL_NOTE,
  hrClearanceChecks,
  hrExitSettingsInputSchema,
  hrSettlementDayKinds,
  type HrExitSettingsInput,
  type HrExitSettingsView,
  type HrSettlementDayKind
} from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { hrSettingsHref } from "../../lib/hr-settings-section";
import { errorCode } from "../../lib/hr-support";
import { serverMessage } from "../../lib/payroll";
import { useHrmsStatus } from "../../lib/use-hrms";
import { hrApi, HR_SETTINGS_KEY } from "../../services/hr-api";
import { HR_EXIT_SETTINGS_KEY, hrExitWorkApi } from "../../services/hr-exit-work-api";
import { useAuthStore } from "../../store/auth";
import { NoteBox } from "../exit-work/exit-ui";
import { SupportProblem } from "../support/support-ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS, HR_SELECT_CLASS } from "./hr-org-ui";
import { PeopleList, Toggle } from "./HrSupportSettingsShared";
import { revealProps } from "./ui";

export function HrExitSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const may = canConfigureHrms(user) || canViewHrms(user);
  const locked = readOnly || !canConfigureHrms(user);
  if (!may) return <HrReadOnlyNote>Exit settings need the HR configuration permission.</HrReadOnlyNote>;
  return (
    <div className="grid min-w-0 gap-4">
      {locked && <HrReadOnlyNote>You can see these settings but not change them.</HrReadOnlyNote>}
      <NoticeCard locked={locked} />
      <ExitRules locked={locked} />
    </div>
  );
}

const TYPES = [
  { key: "FULL_TIME", label: "Full time" },
  { key: "PART_TIME", label: "Part time" },
  { key: "CONTRACT", label: "Contract" },
  { key: "INTERN", label: "Intern" }
] as const;
type Notice = { notice: Record<string, string>; checkpoints: string };

const noticeOf = (s: HrmsSettingsView): Notice => ({
  notice: Object.fromEntries(TYPES.map((t) => [t.key, s.noticeDaysByType[t.key] === undefined ? "" : String(s.noticeDaysByType[t.key])])),
  checkpoints: s.probationReviewCheckpoints.join(", ")
});

/** The same rules as the old place on the Modules page had. */
function parseNotice(d: Notice): { ok: true; noticeDaysByType: HrmsSettingsInput["noticeDaysByType"]; days: number[] } | { ok: false; message: string } {
  const noticeDaysByType: HrmsSettingsInput["noticeDaysByType"] = {};
  for (const t of TYPES) {
    const raw = d.notice[t.key].trim();
    if (raw === "") continue;
    if (!/^\d+$/.test(raw) || Number(raw) > 365) return { ok: false, message: `${t.label} notice must be a whole number of days from 0 to 365.` };
    noticeDaysByType[t.key] = Number(raw);
  }
  const parts = d.checkpoints.split(",").map((p) => p.trim()).filter(Boolean);
  const days = parts.map(Number);
  const bad = parts.length > 6 || days.some((n, i) => !Number.isInteger(n) || n < 1 || n > 730 || (i > 0 && n <= days[i - 1]));
  if (bad) return { ok: false, message: "Enter up to 6 review days between 1 and 730, each later than the last." };
  return { ok: true, noticeDaysByType, days };
}

/** Everything else on the HR settings goes back as it was read. */
function withNotice(s: HrmsSettingsView, noticeDaysByType: HrmsSettingsInput["noticeDaysByType"], probationReviewCheckpoints: number[]): HrmsSettingsInput {
  const input: HrmsSettingsInput & Partial<Pick<HrmsSettingsView, "updatedAt" | "encryptionKeysConfigured">> = { ...s, noticeDaysByType, probationReviewCheckpoints };
  delete input.updatedAt;
  delete input.encryptionKeysConfigured;
  return input;
}

function NoticeCard({ locked }: Readonly<{ locked: boolean }>) {
  const settings = useQuery({ queryKey: HR_SETTINGS_KEY, queryFn: hrApi.settings, refetchOnWindowFocus: false, retry: false });
  if (settings.isLoading) return <Skeleton className="h-40 w-full" />;
  if (!settings.data) return <HrLoadError error={settings.error} fallback="The notice settings could not be loaded." onRetry={() => settings.refetch()} />;
  return <NoticeEditor view={settings.data} locked={locked} />;
}

function NoticeEditor({ view, locked }: Readonly<{ view: HrmsSettingsView; locked: boolean }>) {
  const qc = useQueryClient();
  const saved = noticeOf(view);
  // Null until something is typed. The Modules and Retention forms save the same row, which must not drop what was typed here.
  const [typed, setD] = useState<Notice | null>(null);
  const d = typed ?? saved;
  const [problem, setProblem] = useState<string | null>(null);
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const save = useMutation({
    mutationFn: (input: HrmsSettingsInput) => hrApi.saveSettings(input),
    onSuccess: (next) => {
      toast.success("Saved");
      qc.setQueryData(HR_SETTINGS_KEY, next);
      setD(null);
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again."))
  });
  const submit = () => {
    const parsed = parseNotice(d);
    if (!parsed.ok) return setProblem(parsed.message);
    setProblem(null);
    save.mutate(withNotice(view, parsed.noticeDaysByType, parsed.days));
  };
  return (
    <section aria-label="Notice and probation" {...revealProps(0, HR_CARD_CLASS)}>
      <h3 className="text-sm font-semibold">Notice and probation</h3>
      <fieldset disabled={locked} className="grid min-w-0 gap-3">
        <legend className="mb-2 text-sm font-medium">Notice period in days</legend>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {TYPES.map((t) => (
            <HrField key={t.key} label={t.label}>
              {(p) => <Input {...p} inputMode="numeric" className="min-h-[44px]" placeholder="No rule" value={d.notice[t.key]} onChange={(e) => setD({ ...d, notice: { ...d.notice, [t.key]: e.target.value } })} />}
            </HrField>
          ))}
        </div>
        <HrField label="Probation review days" help="Days after joining, separated by commas, for example 30, 60, 90.">
          {(p) => <Input {...p} inputMode="numeric" className="min-h-[44px]" value={d.checkpoints} onChange={(e) => setD({ ...d, checkpoints: e.target.value })} />}
        </HrField>
      </fieldset>
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      {!locked && (
        <Button className="min-h-[44px] justify-self-start" disabled={!dirty || save.isPending} onClick={submit}>
          <Save className="h-4 w-4" aria-hidden="true" />
          {save.isPending ? "Saving..." : "Save notice and probation"}
        </Button>
      )}
    </section>
  );
}

function ExitRules({ locked }: Readonly<{ locked: boolean }>) {
  const status = useHrmsStatus();
  const q = useQuery({ queryKey: HR_EXIT_SETTINGS_KEY, queryFn: hrExitWorkApi.settings, refetchOnWindowFocus: false, retry: false });
  if (q.isLoading) return <Skeleton className="h-64 w-full" />;
  if (!q.data) return <HrLoadError error={q.error} fallback="The exit settings could not be loaded." onRetry={() => q.refetch()} />;
  const off = status !== undefined && !status.enabled.offboarding;
  return (
    <>
      <Probation probation={q.data.probation} />
      {off && <NoteBox tone="warn"><span className="font-semibold">The exits module is switched off.</span> What was saved can still be read. To change it, switch the module on under Modules.</NoteBox>}
      <Editor key={q.data.version} view={q.data} locked={locked || off} reload={() => q.refetch()} />
    </>
  );
}

function probationText({ on, months }: HrExitSettingsView["probation"]): string {
  if (!on) return "Probation is off";
  const unit = months === 1 ? "month" : "months";
  return `${months} ${unit}`;
}

function Probation({ probation }: Readonly<{ probation: HrExitSettingsView["probation"] }>) {
  return (
    <section aria-label="Probation length" {...revealProps(1, HR_CARD_CLASS)}>
      <h3 className="text-sm font-semibold">Probation length</h3>
      <p className="text-sm">{probationText(probation)}</p>
      {probation.canEdit ? (
        <Link to={hrSettingsHref("probation")} className="focus-ring inline-flex min-h-[44px] items-center text-sm font-medium text-primary underline">
          Change in Probation tracking
        </Link>
      ) : (
        <p className="text-xs text-muted-foreground">Changed in Probation tracking</p>
      )}
    </section>
  );
}

const toInput = (v: HrExitSettingsView): HrExitSettingsInput => ({
  version: v.version,
  clearanceOn: v.clearanceOn,
  areas: v.areas,
  askDaysBefore: v.askDaysBefore,
  settlementDays: v.settlementDays,
  settlementDayKind: v.settlementDayKind,
  settlementWarnDays: v.settlementWarnDays
});

type Area = HrExitSettingsInput["areas"][number];
function toggled<T>(all: T[], one: T, on: boolean): T[] {
  return on ? [...all, one] : all.filter((x) => x !== one);
}
const num = (raw: string) => (raw === "" ? Number.NaN : Number(raw));
const shown = (n: number) => (Number.isNaN(n) ? "" : n);

function Editor({ view, locked, reload }: Readonly<{ view: HrExitSettingsView; locked: boolean; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const [saved] = useState(() => toInput(view));
  const [d, setD] = useState(saved);
  const [names, setNames] = useState<Record<string, string>>(() => Object.fromEntries(view.owners.map((p) => [p.id, p.name])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const patch = (area: Area["area"], p: Partial<Area>) => setD((now) => ({ ...now, areas: now.areas.map((a) => (a.area === area ? { ...a, ...p } : a)) }));
  const save = useMutation({
    mutationFn: (input: HrExitSettingsInput) => hrExitWorkApi.saveSettings(input),
    onSuccess: (next) => {
      toast.success("Saved. Running exits keep their old rules.");
      qc.setQueryData(HR_EXIT_SETTINGS_KEY, next);
    },
    onError: (err: unknown) => {
      setProblem(serverMessage(err, "Could not save. Try again."));
      setConflict(errorCode(err) === "HR_EXIT_SETTINGS_CHANGED");
    }
  });
  const submit = () => {
    setProblem(null);
    setConflict(false);
    const parsed = hrExitSettingsInputSchema.safeParse(d);
    if (parsed.success) {
      setErrors({});
      return save.mutate(parsed.data);
    }
    const found = fieldErrors(parsed.error.issues);
    setErrors(found);
    setProblem(Object.values(found)[0] ?? "Check the fields.");
  };
  // Shown as the boxes are ticked, not only on Save.
  const live = hrExitSettingsInputSchema.safeParse(d);
  const areaProblem = live.success ? undefined : live.error.issues.find((i) => i.path[0] === "areas" && i.path.length === 1)?.message;
  return (
    <>
      <fieldset disabled={locked} className="grid min-w-0 gap-4">
        <section aria-label="Clearance" {...revealProps(2, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Clearance</h3>
          <Toggle checked={d.clearanceOn} onChange={(clearanceOn) => setD({ ...d, clearanceOn })}>
            Ask departments to clear a leaver
            <span className="block text-xs font-normal text-muted-foreground">Starts asking people in IT, Finance and Admin. Off at first.</span>
          </Toggle>
          {d.clearanceOn && (
            <>
              <ul className="grid min-w-0 gap-3">
                {d.areas.map((a) => (
                  <li key={a.area} className="grid min-w-0 gap-2 rounded-lg border border-border p-3 lg:grid-cols-3">
                    <Check label={HR_CLEARANCE_AREA_LABELS[a.area]} bold checked={a.on} onChange={(on) => patch(a.area, { on })} />
                    <div className="min-w-0">
                      {a.area === "MANAGER" ? (
                        <p className="text-xs text-muted-foreground">Always the person's own manager</p>
                      ) : (
                        <PeopleList
                          label={`${HR_CLEARANCE_AREA_LABELS[a.area]} people`}
                          ids={a.ownerIds}
                          names={names}
                          disabled={locked || !a.on}
                          onChange={(ownerIds, added) => {
                            if (added) setNames((all) => ({ ...all, [added.id]: added.name }));
                            patch(a.area, { ownerIds });
                          }}
                        />
                      )}
                    </div>
                    <div className="min-w-0">
                      {hrClearanceChecks.map((c) => (
                        <Check
                          key={c}
                          label={HR_CLEARANCE_CHECK_LABELS[c]}
                          context={HR_CLEARANCE_AREA_LABELS[a.area]}
                          checked={a.checks.includes(c)}
                          onChange={(on) => patch(a.area, { checks: toggled(a.checks, c, on) })}
                        />
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
              {areaProblem && <p role="alert" className="text-sm text-destructive">{areaProblem}</p>}
              <HrField label="Ask the areas this many days before the last day" error={errors.askDaysBefore} help="0 to 90. A later change does not touch running exits.">
                {(p) => <Input {...p} type="number" min={0} max={90} className="min-h-[44px]" value={shown(d.askDaysBefore)} onChange={(e) => setD({ ...d, askDaysBefore: num(e.target.value) })} />}
              </HrField>
            </>
          )}
        </section>
        <section aria-label="Final settlement" {...revealProps(3, HR_CARD_CLASS)}>
          <h3 className="text-sm font-semibold">Final settlement</h3>
          <div className="grid min-w-0 gap-3 sm:grid-cols-3">
            <HrField label="Due after the last working day" required error={errors.settlementDays}>
              {(p) => <Input {...p} type="number" min={1} max={90} className="min-h-[44px]" value={shown(d.settlementDays)} onChange={(e) => setD({ ...d, settlementDays: num(e.target.value) })} />}
            </HrField>
            <HrField label="Counted as">
              {(p) => (
                <select {...p} className={HR_SELECT_CLASS} value={d.settlementDayKind} onChange={(e) => setD({ ...d, settlementDayKind: e.target.value as HrSettlementDayKind })}>
                  {hrSettlementDayKinds.map((k) => <option key={k} value={k}>{HR_SETTLEMENT_DAY_KIND_LABELS[k]}</option>)}
                </select>
              )}
            </HrField>
            <HrField label="Warn this many days before" error={errors.settlementWarnDays}>
              {(p) => <Input {...p} type="number" min={0} max={30} className="min-h-[44px]" value={shown(d.settlementWarnDays)} onChange={(e) => setD({ ...d, settlementWarnDays: num(e.target.value) })} />}
            </HrField>
          </div>
          <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
            <Scale className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {HR_SETTLEMENT_LEGAL_NOTE}
          </p>
        </section>
      </fieldset>
      <SupportProblem message={problem} conflict={conflict} onReload={reload} />
      {!locked && (
        <div className="flex flex-wrap items-center gap-3">
          <Button className="min-h-[44px]" disabled={!dirty || save.isPending} onClick={submit}>
            <Save className="h-4 w-4" aria-hidden="true" />
            {save.isPending ? "Saving..." : "Save"}
          </Button>
          <span role="status" className="text-xs text-muted-foreground">{dirty ? "You have unsaved changes." : ""}</span>
        </div>
      )}
    </>
  );
}

function Check({ label, context, bold, checked, onChange }: Readonly<{ label: string; context?: string; bold?: boolean; checked: boolean; onChange: (on: boolean) => void }>) {
  return (
    <label className={`flex min-h-[44px] items-center gap-2 text-sm ${bold ? "font-semibold" : ""}`}>
      <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" aria-label={context ? `${label}, ${context}` : label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}
