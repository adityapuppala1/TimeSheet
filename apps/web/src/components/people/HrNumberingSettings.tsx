/**
 * HR settings, Numbering: how new employees get their code. A default series plus optional ones per employment type;
 * each has its own switch and is saved on its own. Existing codes never change.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Save } from "lucide-react";
import { useId, useState } from "react";
import { canConfigureHrms, hrCodeSeparators, hrCodeYearModes, hrSeriesScopes, type HrNumberSeriesInput, type HrNumberSeriesView, type HrSeriesScope } from "@timesheet/shared";
import { HR_SERIES_LABELS, parseSeriesDraft, previewYear, type SeriesDraft, seriesPreview, toSeriesDraft } from "../../lib/hr-numbering";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { HR_NUMBER_SERIES_KEY, hrNumberSeriesApi } from "../../services/hr-org-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HR_CARD_CLASS, HR_SELECT_CLASS, HrLoadError, HrReadOnlyNote } from "./hr-org-ui";
import { HrSheet } from "./ui";
import { HrToggleRow } from "./HrSupportSettingsShared";

const SEPARATOR_LABELS: Record<string, string> = { "-": "Hyphen (-)", "/": "Slash (/)", "": "None" };
const YEAR_LABELS = { NONE: "Not included", YY: "Two digits", YYYY: "Four digits" } as const;

function useSaveSeries(scope: HrSeriesScope, onSaved: () => void) {
  const qc = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: (input: HrNumberSeriesInput) => hrNumberSeriesApi.save(scope, input),
    onSuccess: (view) => {
      qc.setQueryData<HrNumberSeriesView[]>(HR_NUMBER_SERIES_KEY, (all) => all?.map((s) => (s.scope === view.scope ? view : s)));
      setProblem(null);
      toast.success("Saved");
      onSaved();
      runInBackground(qc.invalidateQueries({ queryKey: HR_NUMBER_SERIES_KEY }));
      runInBackground(qc.invalidateQueries({ queryKey: ["hr", "next-code"] }));
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again."))
  });
  const submit = (draft: SeriesDraft) => {
    const parsed = parseSeriesDraft(draft);
    setErrors(parsed.errors);
    setProblem(null);
    if (parsed.input) save.mutate(parsed.input);
  };
  return { save, submit, errors, problem };
}

function SeriesFields({ draft, errors, locked, onChange, switchLabel }: Readonly<{ draft: SeriesDraft; errors: Record<string, string>; locked: boolean; onChange: (d: SeriesDraft) => void; switchLabel: string }>) {
  const id = useId();
  const joinYear = previewYear(draft, new Date().getFullYear());
  const preview = seriesPreview(draft, joinYear);
  const set = (patch: Partial<SeriesDraft>) => onChange({ ...draft, ...patch });
  const described = (k: string, help?: boolean) => [errors[k] ? `${id}-${k}-error` : "", help ? `${id}-${k}-help` : ""].filter(Boolean).join(" ") || undefined;
  const error = (k: string) => (errors[k] ? <p id={`${id}-${k}-error`} role="alert" className="text-sm text-destructive">{errors[k]}</p> : null);
  const select = (k: string, label: string, value: string, options: ReadonlyArray<[string, string]>, pick: (v: string) => void) => (
    <div className="grid min-w-0 content-start gap-1.5">
      <Label htmlFor={`${id}-${k}`}>{label}</Label>
      <select id={`${id}-${k}`} className={HR_SELECT_CLASS} disabled={locked} value={value} onChange={(e) => pick(e.target.value)}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
      {error(k)}
    </div>
  );
  return (
    <div className="grid min-w-0 gap-3">
      <HrToggleRow id={`${id}-on`} hintId={`${id}-on-help`} label={switchLabel} hint="When off, HR types the code when converting a joiner." checked={draft.enabled} disabled={locked} onChange={(enabled) => set({ enabled })} />
      <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <div className="grid min-w-0 content-start gap-1.5">
          <Label htmlFor={`${id}-prefix`}>Prefix</Label>
          <Input id={`${id}-prefix`} className="min-h-[44px]" maxLength={8} disabled={locked} value={draft.prefix} aria-invalid={errors.prefix ? true : undefined} aria-describedby={described("prefix", true)} onChange={(e) => set({ prefix: e.target.value.toUpperCase() })} />
          <p id={`${id}-prefix-help`} className="text-xs text-muted-foreground">Up to 8 letters or numbers.</p>
          {error("prefix")}
        </div>
        {select("separator", "Separator", draft.separator, hrCodeSeparators.map((s) => [s, SEPARATOR_LABELS[s]]), (v) => set({ separator: v as SeriesDraft["separator"] }))}
        {select("yearMode", "Joining year", draft.yearMode, hrCodeYearModes.map((m) => [m, YEAR_LABELS[m]]), (v) => set({ yearMode: v as SeriesDraft["yearMode"], resetYearly: v === "NONE" ? false : draft.resetYearly }))}
        {select("includeDepartment", "Department code", draft.includeDepartment ? "yes" : "no", [["no", "Not included"], ["yes", "Include"]], (v) => set({ includeDepartment: v === "yes" }))}
        {select("digits", "Number of digits", draft.digits, ["3", "4", "5", "6", "7", "8"].map((n) => [n, n]), (v) => set({ digits: v }))}
        <div className="grid min-w-0 content-start gap-1.5">
          <Label htmlFor={`${id}-nextNumber`}>Next number</Label>
          <Input id={`${id}-nextNumber`} className="min-h-[44px]" inputMode="numeric" maxLength={8} disabled={locked} value={draft.nextNumber} aria-invalid={errors.nextNumber ? true : undefined} aria-describedby={described("nextNumber")} onChange={(e) => set({ nextNumber: e.target.value })} />
          {error("nextNumber")}
        </div>
      </div>
      <div className="grid min-w-0 gap-1 rounded-lg border border-border bg-muted/30 p-3">
        <p className="text-xs text-muted-foreground">{`Next code for someone joining in ${joinYear}`}</p>
        <p className="break-all font-mono text-lg font-semibold" aria-live="polite" data-testid="hr-code-preview">{preview ?? "-"}</p>
        <p className="break-all text-xs text-muted-foreground">
          {preview ? `Then ${seriesPreview(draft, joinYear, 1)}` : "Enter a next number."}
          {draft.includeDepartment ? ". DEPT stands for the joiner's department code." : ""}
        </p>
      </div>
      <label className="flex min-h-[44px] items-start gap-3 text-sm">
        <input type="checkbox" className="mt-1 h-4 w-4 accent-primary" disabled={locked || draft.yearMode === "NONE"} checked={draft.resetYearly} onChange={(e) => set({ resetYearly: e.target.checked })} />
        <span className="min-w-0">
          <span className="font-medium">Restart numbering each year</span>
          <span className="block text-xs text-muted-foreground">Needs the joining year in the code, so codes stay unique.</span>
        </span>
      </label>
      {error("resetYearly")}
    </div>
  );
}

function DefaultSeries({ view, locked }: Readonly<{ view: HrNumberSeriesView; locked: boolean }>) {
  const [edited, setEdited] = useState<SeriesDraft | null>(null);
  const { save, submit, errors, problem } = useSaveSeries("DEFAULT", () => setEdited(null));
  const draft = edited ?? toSeriesDraft(view);
  const dirty = edited !== null && JSON.stringify(edited) !== JSON.stringify(toSeriesDraft(view));
  return (
    <section aria-labelledby="hr-series-default" className={HR_CARD_CLASS}>
      <h3 id="hr-series-default" className="text-sm font-semibold">Default series</h3>
      <SeriesFields draft={draft} errors={errors} locked={locked} onChange={setEdited} switchLabel="Create codes automatically" />
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      {!locked && (
        <div className="flex flex-wrap items-center gap-3">
          <Button className="min-h-[44px]" disabled={!dirty || save.isPending} onClick={() => submit(draft)}>
            <Save className="mr-2 h-4 w-4" aria-hidden="true" />
            {save.isPending ? "Saving..." : "Save"}
          </Button>
          <span role="status" className="text-xs text-muted-foreground">{dirty ? "You have unsaved changes." : ""}</span>
        </div>
      )}
    </section>
  );
}

function TypeSeriesSheet({ view, onClose }: Readonly<{ view: HrNumberSeriesView; onClose: () => void }>) {
  const [draft, setDraft] = useState<SeriesDraft>(() => toSeriesDraft(view));
  const { save, submit, errors, problem } = useSaveSeries(view.scope, onClose);
  return (
    <HrSheet
      open
      onOpenChange={(o) => !o && !save.isPending && onClose()}
      title={`${HR_SERIES_LABELS[view.scope]} series`}
      description="When this is on, it is used instead of the default series for this employment type."
      footer={
        <>
          <Button variant="outline" className="min-h-[44px]" disabled={save.isPending} onClick={onClose}>Cancel</Button>
          <Button className="min-h-[44px]" disabled={save.isPending} onClick={() => submit(draft)}>{save.isPending ? "Saving..." : "Save"}</Button>
        </>
      }
    >
      <div className="grid min-w-0 gap-3">
        <SeriesFields draft={draft} errors={errors} locked={false} onChange={setDraft} switchLabel="Use this series" />
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      </div>
    </HrSheet>
  );
}

export function HrNumberingSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const locked = readOnly || !canConfigureHrms(user);
  const series = useQuery({ queryKey: HR_NUMBER_SERIES_KEY, queryFn: hrNumberSeriesApi.list, refetchOnWindowFocus: false });
  const [editing, setEditing] = useState<HrSeriesScope | null>(null);
  if (series.isLoading) return <Skeleton className="h-64 w-full" />;
  if (series.isError) return <HrLoadError error={series.error} fallback="Numbering could not be loaded." onRetry={() => series.refetch()} />;
  const byScope = new Map((series.data ?? []).map((s) => [s.scope, s]));
  const fallback = byScope.get("DEFAULT");
  const joinYear = new Date().getFullYear();
  const edited = editing ? byScope.get(editing) : undefined;
  return (
    <div className="grid min-w-0 gap-4 motion-safe:animate-fade-in">
      <div className="min-w-0">
                <p className="text-sm text-muted-foreground">How new employees get their code. Existing codes never change.</p>
      </div>
      {locked && <HrReadOnlyNote>You can see these settings but not change them. Changing them needs the HR configuration permission.</HrReadOnlyNote>}
      {fallback && <DefaultSeries view={fallback} locked={locked} />}
      <section aria-labelledby="hr-series-types" className={HR_CARD_CLASS}>
        <div>
          <h3 id="hr-series-types" className="text-sm font-semibold">By employment type</h3>
          <p className="text-xs text-muted-foreground">Optional. A type with its series switched off uses the default series.</p>
        </div>
        <ul className="grid min-w-0 gap-2">
          {hrSeriesScopes.filter((s) => s !== "DEFAULT").map((scope) => {
            const s = byScope.get(scope);
            if (!s) return null;
            return (
              <li key={scope} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{HR_SERIES_LABELS[scope]}</p>
                  <p className="break-all text-xs text-muted-foreground">{s.enabled ? `Next: ${seriesPreview(toSeriesDraft(s), previewYear(s, joinYear))}` : "Uses the default series"}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={s.enabled ? "success" : "secondary"}>{s.enabled ? "On" : "Off"}</Badge>
                  {!locked && (
                    <Button variant="outline" className="min-h-[44px]" aria-label={`Edit ${HR_SERIES_LABELS[scope]} series`} onClick={() => setEditing(scope)}>
                      <Pencil className="mr-1.5 h-4 w-4" aria-hidden="true" />
                      Edit
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
      {edited && <TypeSeriesSheet view={edited} onClose={() => setEditing(null)} />}
    </div>
  );
}
