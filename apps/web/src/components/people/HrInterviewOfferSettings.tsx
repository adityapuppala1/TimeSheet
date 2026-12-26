/**
 * HR settings, "Interviews and offers" (hr:config): the rounds a job starts with, when feedback is overdue, how offers
 * are approved and checked, and the letter templates. One versioned row, saved as a whole.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Save, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  HR_DEFAULT_OFFER_LETTER,
  HR_DEFAULT_ROUNDS,
  HR_LETTER_MAX,
  canChangeHrReachSettings,
  canConfigureHrms,
  hrInterviewOfferSettingsInputSchema,
  hrLetterPlaceholders,
  hrPayCurrencies,
  type HrInterviewOfferSettingsInput,
  type HrInterviewOfferSettingsView,
  type HrPayCurrency
} from "@timesheet/shared";
import { newItemId } from "../../lib/hr-hiring";
import { fieldErrors } from "../../lib/hr-organisation";
import { refusalCode } from "../../lib/hr-interviews";
import { serverMessage } from "../../lib/payroll";
import { useHrmsStatus } from "../../lib/use-hrms";
import { refreshRecruiting } from "../../services/hr-hiring-api";
import { HR_INTERVIEW_SETTINGS_KEY, hrOffersApi } from "../../services/hr-offers-api";
import { Wording } from "../../pages/HiringOfferForm";
import { HrRoundsEditor } from "../hiring/HrRoundsEditor";
import { HrProblem } from "../hiring/HrConflict";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { useAuthStore } from "../../store/auth";
import { HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS, HR_SELECT_CLASS } from "./hr-org-ui";
import { revealProps } from "./ui";
import { HrToggleRow } from "./HrSupportSettingsShared";

const PLACEHOLDERS = hrLetterPlaceholders.map((x) => `{{${x}}}`).join(" ");
const PLACEHOLDER_HELP = `Placeholders: ${PLACEHOLDERS}`;

type Errors = Record<string, string>;
const toInput = ({ pipelines: _p, payReady: _r, approvalChainSet: _a, aiWording: _w, ...input }: HrInterviewOfferSettingsView): HrInterviewOfferSettingsInput => input;
/** The errors under one prefix, with the prefix taken off. */
const under = (errors: Errors, prefix: string): Errors =>
  Object.fromEntries(Object.entries(errors).filter(([k]) => k === prefix || k.startsWith(`${prefix}.`)).map(([k, v]) => [k === prefix ? "" : k.slice(prefix.length + 1), v]));

export function HrInterviewOfferSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const settings = useQuery({ queryKey: HR_INTERVIEW_SETTINGS_KEY, queryFn: hrOffersApi.settings, enabled: canConfigureHrms(user), retry: false, refetchOnWindowFocus: false });
  if (!canConfigureHrms(user)) return <HrReadOnlyNote>Interview and offer settings need the HR configuration permission.</HrReadOnlyNote>;
  if (settings.isLoading) return <Skeleton className="h-96 w-full" />;
  if (settings.isError || !settings.data) return <HrLoadError error={settings.error} fallback="The interview and offer settings could not be loaded." onRetry={() => settings.refetch()} />;
  return <Editor key={settings.data.version} view={settings.data} readOnly={readOnly} reload={() => settings.refetch()} />;
}

function Editor({ view, readOnly, reload }: Readonly<{ view: HrInterviewOfferSettingsView; readOnly: boolean; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const status = useHrmsStatus();
  // The API takes these settings only while Hiring is on.
  const off = status ? !(status.enabled.hiring && status.entitled.hiring) : false;
  const locked = readOnly || off;
  const reachLocked = useAuthStore((s) => !canChangeHrReachSettings(s.user)) || locked;
  const saved = toInput(view);
  const [d, setD] = useState(saved);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const set = (patch: Partial<HrInterviewOfferSettingsInput>) => setD((now) => ({ ...now, ...patch }));
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);

  const save = useMutation({
    mutationFn: (input: HrInterviewOfferSettingsInput) => hrOffersApi.saveSettings(input),
    onSuccess: (next) => {
      toast.success("Saved");
      qc.setQueryData(HR_INTERVIEW_SETTINGS_KEY, next);
      refreshRecruiting(qc);
    },
    onError: (err: unknown) => {
      setProblem(serverMessage(err, "Could not save. Try again."));
      setStale(refusalCode(err) === "HR_HIRING_SETTINGS_CHANGED");
    }
  });
  const submit = () => {
    setProblem(null);
    setStale(false);
    const parsed = hrInterviewOfferSettingsInputSchema.safeParse(d);
    if (parsed.success) {
      setErrors({});
      save.mutate(parsed.data);
      return;
    }
    const found = fieldErrors(parsed.error.issues);
    setErrors(found);
    setProblem(Object.values(found)[0] ?? "Check the fields.");
  };
  const number = (key: "feedbackDueHours" | "offerDays" | "minBasicPercent", label: string, help: string) => (
    <HrField label={label} required error={errors[key]} help={help}>
      {(p) => <Input {...p} className="min-h-[44px]" type="number" inputMode="numeric" disabled={locked} value={Number.isNaN(d[key]) ? "" : d[key]} onChange={(e) => set({ [key]: e.target.valueAsNumber })} />}
    </HrField>
  );
  const toggle = (key: "offerApproval" | "approversSeePay", label: string, help: string) => (
    <HrToggleRow id={`hr-io-${key}`} label={label} hint={help} disabled={reachLocked} checked={d[key]} onChange={(v) => set({ [key]: v })} />
  );
  const unused = view.pipelines.filter((p) => !d.pipelineRounds.some((x) => x.pipelineId === p.id));
  const template = (index: number, patch: Partial<HrInterviewOfferSettingsInput["offerTemplates"][number]>) => set({ offerTemplates: d.offerTemplates.map((t, i) => (i === index ? { ...t, ...patch } : t)) });

  return (
    <div className="grid min-w-0 gap-4 motion-safe:animate-fade-in">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
                    <p className="text-sm text-muted-foreground">What a job and a new offer start with.</p>
        </div>
        {!readOnly && (
          <Button className="min-h-[44px]" disabled={locked || !dirty || save.isPending} onClick={submit}>
            <Save className="mr-2 h-4 w-4" aria-hidden="true" />
            {save.isPending ? "Saving..." : "Save"}
          </Button>
        )}
      </div>
      {readOnly && <HrReadOnlyNote>You can read these settings but not change them.</HrReadOnlyNote>}
      {!readOnly && off && <HrReadOnlyNote>Switch Hiring on to change these settings.</HrReadOnlyNote>}
      {!view.payReady && <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">HR encryption keys are not set up, so pay cannot be stored and no offer can be made.</p>}
      {d.offerApproval && !view.approvalChainSet && <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">The Offer approval chain has no fallback person yet. Set one under Approval chains.</p>}
      <HrProblem text={problem} onReload={stale ? () => void reload() : undefined} />

      <section {...revealProps(0, HR_CARD_CLASS)} aria-label="Default interview rounds">
        <h3 className="text-sm font-semibold">Default interview rounds</h3>
        <HrRoundsEditor rounds={d.defaultRounds} onChange={(defaultRounds) => set({ defaultRounds })} errors={under(errors, "defaultRounds")} withJobSkills disabled={locked} />
      </section>

      {d.pipelineRounds.map((entry, i) => {
        const name = view.pipelines.find((p) => p.id === entry.pipelineId)?.name ?? "A removed pipeline";
        return (
          <section key={entry.pipelineId} className={HR_CARD_CLASS} aria-label={`Rounds for ${name}`}>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <h3 className="min-w-0 break-words text-sm font-semibold">{`Rounds for ${name}`}</h3>
              <Button type="button" variant="ghost" className="min-h-[44px]" disabled={locked} onClick={() => set({ pipelineRounds: d.pipelineRounds.filter((_, at) => at !== i) })}>Use the defaults</Button>
            </div>
            <HrRoundsEditor rounds={entry.rounds} onChange={(rounds) => set({ pipelineRounds: d.pipelineRounds.map((x, at) => (at === i ? { ...x, rounds } : x)) })} errors={under(errors, `pipelineRounds.${i}.rounds`)} withJobSkills disabled={locked} />
          </section>
        );
      })}
      {!locked && unused.length > 0 && (
        <select
          aria-label="Give a pipeline its own rounds"
          className={`${HR_SELECT_CLASS} sm:w-72`}
          value=""
          onChange={(e) => e.target.value && set({ pipelineRounds: [...d.pipelineRounds, { pipelineId: e.target.value, rounds: (d.defaultRounds.length > 0 ? d.defaultRounds : HR_DEFAULT_ROUNDS).map((r) => ({ ...r })) }] })}
        >
          <option value="">Give a pipeline its own rounds</option>
          {unused.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      )}

      <section {...revealProps(1, HR_CARD_CLASS)} aria-label="Feedback and offers">
        <h3 className="text-sm font-semibold">Feedback and offers</h3>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {number("feedbackDueHours", "Hours to give feedback", "After the interview ends.")}
          {number("offerDays", "Days to accept an offer", "Suggested in a new offer.")}
          <HrField label="Currency" required error={errors.currency}>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} disabled={locked} value={d.currency} onChange={(e) => set({ currency: e.target.value as HrPayCurrency })}>
                {hrPayCurrencies.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            )}
          </HrField>
          {number("minBasicPercent", "Minimum basic pay and DA (%)", "A warning only. 0 means never.")}
        </div>
        {reachLocked && !locked && <HrReadOnlyNote>Only a super admin can change these two, because they decide who checks an offer and who sees its pay.</HrReadOnlyNote>}
        {toggle("offerApproval", "Offers need approval", "Off: whoever prepares an offer may send it.")}
        {toggle("approversSeePay", "Approvers see the pay", "People asked to approve an offer, or a requisition with a budget.")}
      </section>

      <section {...revealProps(2, HR_CARD_CLASS)} aria-label="Letter templates">
        <h3 className="text-sm font-semibold">Offer letter templates</h3>
        <p className="break-words text-xs text-muted-foreground">{PLACEHOLDER_HELP}</p>
        {d.offerTemplates.map((t, i) => (
          <div key={t.id} role="group" aria-label={`Template ${i + 1}`} className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
            <div className="flex min-w-0 flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1">
                <HrField label="Template name" required error={errors[`offerTemplates.${i}.name`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={60} disabled={locked} value={t.name} onChange={(e) => template(i, { name: e.target.value })} />}</HrField>
              </div>
              <Button type="button" variant="ghost" className="h-11 w-11 p-0" aria-label={`Remove template ${i + 1}`} disabled={locked || d.offerTemplates.length === 1} onClick={() => set({ offerTemplates: d.offerTemplates.filter((_, at) => at !== i) })}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
            <HrField label="Letter" required error={errors[`offerTemplates.${i}.body`]}>{(p) => <Textarea {...p} rows={10} maxLength={HR_LETTER_MAX} disabled={locked} value={t.body} onChange={(e) => template(i, { body: e.target.value })} />}</HrField>
            {view.aiWording && !locked && <Wording body={t.body} onUse={(body) => template(i, { body })} />}
          </div>
        ))}
        <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={locked || d.offerTemplates.length >= 10} onClick={() => set({ offerTemplates: [...d.offerTemplates, { id: newItemId(), name: "", body: HR_DEFAULT_OFFER_LETTER }] })}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Add a template
        </Button>
      </section>
    </div>
  );
}
