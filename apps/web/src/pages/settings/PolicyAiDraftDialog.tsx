/**
 * Settings → Attendance & Leave → Import & export → Policy: "Draft from a document (AI)". Super admin only
 * (the whole section is). Three steps: Upload (file + Quick/Careful), Review (the draft as tables, edits,
 * conflicts, not found), Confirm (the existing policy check, then apply).
 *
 * Nothing is written until Apply, and Apply is the existing /policy/apply with the same text the check ran on.
 * Pure logic lives in lib/policy-ai-draft.ts.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, FileUp, HelpCircle, Loader2, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { toast } from "../../components/ui/toaster";
import { exportStamp, saveBlob } from "../../lib/download";
import { holidayDateLabel, groupHolidaysByMonth } from "../../lib/holiday-groups";
import {
  DRAFT_ACCEPT,
  DRAFT_MAX_BYTES,
  applyConflictChoice,
  conflictLabel,
  conflictPaths,
  conflictValueText,
  fieldSource,
  flaggedFirst,
  holidayIsFlagged,
  holidaySource,
  indexSources,
  outgoingDocument,
  removeHoliday,
  removeLeaveType,
  sectionOfPath,
  settingSource,
  sourceStatus,
  summarise,
  summaryLine,
  typeIsFlagged,
  updateHoliday,
  updateLeaveType,
  withClientIds,
  type DraftSection,
  type DraftSource,
  type PolicyAiDraftResponse,
  type PolicyDraft,
  type SourceIndex
} from "../../lib/policy-ai-draft";
import { settingLabel, parsePolicyPreview, settingValueText } from "../../lib/policy-preview";
import { dataTransferApi, type TransferResult } from "../../services/attendance-api";
import { ResultSummary, ResultTable, serverMessage } from "./TransferResultView";

type Step = "upload" | "review" | "confirm";
type Mode = "quick" | "careful";
type Section = DraftSection;
type Stage = "upload" | "reading" | "review" | "confirm" | "done";

const STAGE_TITLE: Record<Stage, string> = {
  upload: "Upload your policy",
  reading: "Reading the document",
  review: "Check the draft",
  confirm: "Check the changes",
  done: "Import done"
};
const WRAP = "break-words [overflow-wrap:anywhere]";

const NUM = "h-[44px] w-20 sm:h-9";
const TH = "px-2 py-1.5 font-medium";
const TD = "px-2 py-1.5 align-top";

function Quote({ source, careful }: Readonly<{ source: DraftSource | undefined; careful: boolean }>) {
  if (!careful) return null;
  if (!source?.quote) return <p className="mt-0.5 text-xs text-warning-ink">No source sentence</p>;
  return <p className={`mt-0.5 min-w-0 text-xs italic text-muted-foreground ${WRAP}`}>“{source.quote}”</p>;
}

/** Icon plus text for the three states. Quick mode hides "matches"; inferred and unconfirmed show in both modes. */
function SourceStatus({ source, careful }: Readonly<{ source: DraftSource | undefined; careful: boolean }>) {
  if (!source) return null;
  const status = sourceStatus(source);
  if (status === "confirmed") {
    return careful ? <Badge variant="success"><CheckCircle2 className="mr-1 h-3 w-3" aria-hidden="true" />Matches the document</Badge> : null;
  }
  return status === "inferred" ? (
    <Badge variant="info"><HelpCircle className="mr-1 h-3 w-3" aria-hidden="true" />Read from context, check it</Badge>
  ) : (
    <Badge variant="warning"><AlertTriangle className="mr-1 h-3 w-3" aria-hidden="true" />Not found in the document, check it</Badge>
  );
}

export function PolicyAiDraftDialog({ trigger }: Readonly<{ trigger: ReactNode }>) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>("upload");
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<Mode>("quick");
  const [error, setError] = useState("");
  const [response, setResponse] = useState<PolicyAiDraftResponse | null>(null);
  const [draft, setDraft] = useState<PolicyDraft | null>(null);
  const [choices, setChoices] = useState<Record<string, number>>({});
  const [kept, setKept] = useState<Record<string, boolean>>({});
  const [elapsed, setElapsed] = useState(0);
  const [ticks, setTicks] = useState<Record<Section, boolean>>({ types: false, calendars: false, settings: false });
  const [checked, setChecked] = useState(false);
  const [content, setContent] = useState("");
  const [result, setResult] = useState<TransferResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const prevStage = useRef<Stage>("upload");

  function reset() {
    abortRef.current?.abort();
    drafting.reset();
    setStep("upload");
    setFile(null);
    setError("");
    setResponse(null);
    setDraft(null);
    setChoices({});
    setKept({});
    setTicks({ types: false, calendars: false, settings: false });
    setChecked(false);
    setContent("");
    setResult(null);
  }

  const drafting = useMutation({
    mutationFn: async () => {
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      return dataTransferApi.aiDraft(file!, mode, ctrl.signal);
    },
    onSuccess: (r) => {
      setResponse(r);
      setDraft(withClientIds(r.draft));
      setChoices({});
      setKept({});
      setTicks({ types: false, calendars: false, settings: false });
      setStep("review");
    },
    onError: (err) => {
      if ((err as { code?: string; name?: string })?.code === "ERR_CANCELED" || (err as { name?: string })?.name === "CanceledError") return;
      setError(serverMessage(err, "The assistant could not draft the policy. Try again."));
    }
  });
  const check = useMutation({
    mutationFn: (text: string) => dataTransferApi.preview("policy", text),
    onSuccess: setResult,
    onError: (err) => toast.error("Could not check the policy", { description: serverMessage(err, "Go back, check the draft and try again.") })
  });
  const apply = useMutation({
    mutationFn: () => dataTransferApi.apply("policy", content),
    onSuccess: (r) => {
      setResult(r);
      // Same set UploadFlow refreshes: an import can change settings, leave types, holidays and balances.
      for (const key of ["attendance", "attendance-admin", "leave", "leave-admin", "settings", "users"]) queryClient.invalidateQueries({ queryKey: [key] }).catch(() => undefined);
      toast.success("Import done", { description: `${r.counts.applied} applied, ${r.counts.skipped} skipped.` });
    },
    onError: (err) => toast.error("Could not apply the import", { description: serverMessage(err, "Nothing was changed. Try again.") })
  });

  const applied = result !== null && !result.dryRun;
  const stage = stageFor(drafting.isPending, step, applied);
  // Move focus to the new step's heading so keyboard and screen reader users land on the new content.
  useEffect(() => {
    if (prevStage.current !== stage) headingRef.current?.focus();
    prevStage.current = stage;
  }, [stage]);
  useEffect(() => {
    if (!drafting.isPending) return setElapsed(0);
    const t = setInterval(() => setElapsed((e) => e + 15), 15_000);
    return () => clearInterval(t);
  }, [drafting.isPending]);

  const careful = response?.mode === "careful";
  const index = useMemo(() => indexSources(response?.sources ?? []), [response]);
  const conflictSet = useMemo(() => conflictPaths(response?.conflicts ?? []), [response]);
  const summary = response && draft ? summarise({ draft, sources: response.sources, notFound: response.notFound, conflicts: response.conflicts }) : null;
  const sectionsPresent = sectionsPresentOf(draft);
  const allTicked = !careful || sectionsPresent.every((s) => ticks[s]);
  const conflictResolved = (path: string) => choices[path] !== undefined || kept[path] === true;
  const conflictsDone = !careful || (response?.conflicts ?? []).every((c) => conflictResolved(c.path));
  const canContinue = allTicked && conflictsDone;

  const onOpenChange = (next: boolean) => {
    if (!next && (apply.isPending || check.isPending)) return;
    setOpen(next);
    if (!next) {
      reset();
      drafting.reset();
      check.reset();
      apply.reset();
    }
  };

  const choose = (f: File | undefined) => {
    setError("");
    if (!f) return setFile(null);
    if (f.size > DRAFT_MAX_BYTES) {
      setError("That file is larger than 15 MB. Use a smaller document.");
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    setFile(f);
  };

  /** An edit clears that section's tick, and any conflict pick in it (the value may no longer match the pick). */
  const edit = (next: PolicyDraft, section: Section | null, keepChoices = false) => {
    if (section) {
      setTicks((t) => ({ ...t, [section]: false }));
      if (!keepChoices) {
        const drop = (p: Record<string, unknown>) => Object.fromEntries(Object.entries(p).filter(([path]) => sectionOfPath(path) !== section));
        setChoices((c) => drop(c) as Record<string, number>);
        setKept((k) => drop(k) as Record<string, boolean>);
      }
    }
    setDraft(next);
    setResult(null);
    setChecked(false);
  };

  const downloadDraft = () => {
    if (draft) saveBlob(new Blob([JSON.stringify(outgoingDocument(draft), null, 2)], { type: "application/json" }), `policy-draft-${exportStamp()}.json`);
  };

  const runCheck = () => {
    if (!draft) return;
    const text = JSON.stringify(outgoingDocument(draft));
    setContent(text);
    check.mutate(text);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="w-[min(96vw,64rem)] max-w-none" data-testid="policy-ai-draft">
        <DialogHeader>
          <DialogTitle>Draft policy from a document</DialogTitle>
          <DialogDescription>{stageDescription(stage, step, drafting.isPending)}</DialogDescription>
        </DialogHeader>
        <h3 ref={headingRef} tabIndex={-1} className="text-sm font-semibold outline-none">{STAGE_TITLE[stage]}</h3>

        {stage === "reading" && <ReadingStage elapsed={elapsed} fileName={file?.name} onCancel={() => { abortRef.current?.abort(); drafting.reset(); }} />}

        {stage === "upload" && (
          <UploadStage
            file={file}
            mode={mode}
            onMode={setMode}
            error={error}
            pending={drafting.isPending}
            fileRef={fileRef}
            onChoose={choose}
            onDraft={() => { setError(""); drafting.mutate(); }}
          />
        )}

        {stage === "review" && response && draft && summary && (
          <div className="grid min-w-0 gap-4">
            <p className="text-sm font-medium" data-testid="ai-draft-summary">{summaryLine(summary)}</p>

            <NotFoundSection items={response.notFound} />
            <ConflictsSection
              conflicts={response.conflicts}
              draft={draft}
              careful={careful}
              choices={choices}
              kept={kept}
              onPick={(c, vi, value) => {
                setChoices((p) => ({ ...p, [c.path]: vi }));
                edit(applyConflictChoice(draft, c.path, value), sectionOfPath(c.path), true);
              }}
              onKeep={(path, v) => setKept((k) => ({ ...k, [path]: v }))}
            />
            <WarningsList items={response.warnings} />

            <LeaveTypesSection draft={draft} index={index} conflicts={conflictSet} careful={careful} onChange={(d) => edit(d, "types")} tick={ticks.types} onTick={(v) => setTicks((t) => ({ ...t, types: v }))} />
            <CalendarsSection draft={draft} index={index} conflicts={conflictSet} careful={careful} onChange={(d) => edit(d, "calendars")} tick={ticks.calendars} onTick={(v) => setTicks((t) => ({ ...t, calendars: v }))} />
            <SettingsSection draft={draft} index={index} careful={careful} tick={ticks.settings} onTick={(v) => setTicks((t) => ({ ...t, settings: v }))} />

            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" className="min-h-[44px]" onClick={downloadDraft}>
                Download draft (JSON)
              </Button>
              <Button className="min-h-[44px]" disabled={!canContinue} onClick={() => setStep("confirm")}>
                Continue
              </Button>
              <Button variant="ghost" className="min-h-[44px]" onClick={reset}>
                Start over
              </Button>
              {!canContinue && <p className="text-xs text-muted-foreground">{allTicked ? "Settle each conflict above." : "Tick each section when it looks right."}</p>}
            </div>
          </div>
        )}

        {(stage === "confirm" || stage === "done") && draft && (
          <ConfirmStage
            applied={applied}
            checked={checked}
            result={result}
            checking={check.isPending}
            applying={apply.isPending}
            onChecked={(v) => { setChecked(v); setResult(null); }}
            onBack={() => { setResult(null); setStep("review"); }}
            onCheck={runCheck}
            onApply={() => apply.mutate()}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function stageFor(pending: boolean, step: Step, applied: boolean): Stage {
  if (pending) return "reading";
  if (step !== "confirm") return step;
  return applied ? "done" : "confirm";
}

function stageDescription(stage: Stage, step: Step, pending: boolean): string {
  if (stage === "reading") return "The workspace AI is reading your document. Nothing changes.";
  if (step === "upload" && !pending) return "Upload your HR policy. The workspace AI drafts the policy file for you to check.";
  if (step === "review") return "Check the draft. Fix what is wrong, then continue.";
  if (step === "confirm") return "Check the changes the server would make, then apply.";
  return "";
}

function sectionsPresentOf(draft: PolicyDraft | null): Section[] {
  if (!draft) return [];
  const out: Section[] = [];
  if (draft.leaveTypes.length) out.push("types");
  if (draft.holidayCalendars.length) out.push("calendars");
  if (Object.keys(draft.attendanceSettings).length + Object.keys(draft.leaveSettings).length) out.push("settings");
  return out;
}

function ReadingStage({ elapsed, fileName, onCancel }: Readonly<{ elapsed: number; fileName: string | undefined; onCancel: () => void }>) {
  return (
    <div className="grid gap-3" data-testid="ai-draft-reading">
      <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {elapsed === 0 ? "Reading the document. This can take a minute or two." : `Still reading, ${elapsed} seconds so far.`}
      </p>
      <p className={`text-xs text-muted-foreground ${WRAP}`}>{fileName}</p>
      <div>
        <Button variant="ghost" className="min-h-[44px]" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

const MODE_OPTIONS = [
  ["quick", "Quick", "check the draft as tables, then apply"],
  ["careful", "Careful", "see the sentence each value came from and confirm each section"]
] as const;

interface UploadStageProps {
  file: File | null;
  mode: Mode;
  onMode: (m: Mode) => void;
  error: string;
  pending: boolean;
  fileRef: React.RefObject<HTMLInputElement | null>;
  onChoose: (f: File | undefined) => void;
  onDraft: () => void;
}

function UploadStage({ file, mode, onMode, error, pending, fileRef, onChoose, onDraft }: Readonly<UploadStageProps>) {
  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5 sm:max-w-sm">
        <Label htmlFor="ai-draft-file" className={WRAP}>Policy document (PDF, DOCX, TXT or MD, up to 15 MB)</Label>
        <Input ref={fileRef} id="ai-draft-file" type="file" accept={DRAFT_ACCEPT} disabled={pending} className="h-[44px] sm:h-9" onChange={(e) => onChoose(e.target.files?.[0])} />
      </div>
      <fieldset className="grid gap-2" disabled={pending}>
        <legend className="mb-1 text-sm font-medium">How do you want to review it?</legend>
        {MODE_OPTIONS.map(([id, label, text]) => (
          <label key={id} className="flex min-h-[44px] cursor-pointer items-start gap-2 rounded-md border border-border px-3 py-2 text-sm has-[:checked]:border-primary sm:min-h-0">
            <input type="radio" name="ai-draft-mode" value={id} checked={mode === id} onChange={() => onMode(id)} className="mt-1" />
            <span>
              <span className="font-medium">{label}</span> — {text}
            </span>
          </label>
        ))}
      </fieldset>
      <p className="text-xs text-muted-foreground">The document's text is sent to your workspace's AI provider. Nothing changes until you confirm.</p>
      {error && (
        <div className="flex flex-wrap items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm" role="alert">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
          <p className={`min-w-0 flex-1 ${WRAP}`}>{error}</p>
          {file && !pending && (
            <Button size="sm" variant="outline" className="min-h-[44px] sm:min-h-8" onClick={onDraft}>
              Try again
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button className="min-h-[44px]" disabled={!file || pending} onClick={onDraft}>
          <Sparkles className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Draft policy
        </Button>
      </div>
    </div>
  );
}

function NotFoundSection({ items }: Readonly<{ items: readonly string[] }>) {
  if (items.length === 0) return null;
  return (
    <section className="rounded-md border border-warning/40 bg-warning/10 p-3" aria-label="Not found in the document">
      <h4 className="text-sm font-semibold">Not found in the document ({items.length})</h4>
      <p className="text-xs text-muted-foreground">These stay as they are now in the workspace. Set them after applying if needed.</p>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-sm">
        {items.map((n) => (
          <li key={n} className={`min-w-0 ${WRAP}`}>{n}</li>
        ))}
      </ul>
    </section>
  );
}

function WarningsList({ items }: Readonly<{ items: readonly string[] }>) {
  if (items.length === 0) return null;
  return (
    <ul className="list-disc space-y-0.5 rounded-md border border-border bg-muted/20 py-2 pl-7 pr-3 text-xs text-muted-foreground" aria-label="Warnings">
      {items.map((w) => (
        <li key={w} className={`min-w-0 ${WRAP}`}>{w}</li>
      ))}
    </ul>
  );
}

type DraftConflict = PolicyAiDraftResponse["conflicts"][number];

interface ConflictsSectionProps {
  conflicts: readonly DraftConflict[];
  draft: PolicyDraft;
  careful: boolean;
  choices: Record<string, number>;
  kept: Record<string, boolean>;
  onPick: (c: DraftConflict, valueIndex: number, value: unknown) => void;
  onKeep: (path: string, keep: boolean) => void;
}

function ConflictFieldset({ c, ci, draft, careful, choice, kept, onPick, onKeep }: Readonly<{ c: DraftConflict; ci: number; draft: PolicyDraft; careful: boolean; choice: number | undefined; kept: boolean; onPick: ConflictsSectionProps["onPick"]; onKeep: ConflictsSectionProps["onKeep"] }>) {
  return (
    <fieldset className="grid min-w-0 gap-1">
      <legend className={`text-xs font-medium ${WRAP}`}>{conflictLabel(c.path, draft)}</legend>
      {c.values.map((v, vi) => (
        <label key={vi} className="flex min-h-[44px] cursor-pointer items-start gap-2 text-sm sm:min-h-0">
          <input type="radio" name={`conflict-${ci}`} checked={choice === vi} className="mt-1 shrink-0" onChange={() => onPick(c, vi, v.value)} />
          <span className={`min-w-0 ${WRAP}`}>
            {conflictValueText(v.value)}
            {v.quote && <span className={`block text-xs italic text-muted-foreground ${WRAP}`}>“{v.quote}”</span>}
          </span>
        </label>
      ))}
      {careful && choice === undefined && (
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-xs sm:min-h-0">
          <Checkbox checked={kept} onCheckedChange={(v) => onKeep(c.path, v === true)} />
          Keep the value now in the draft
        </label>
      )}
    </fieldset>
  );
}

function ConflictsSection({ conflicts, draft, careful, choices, kept, onPick, onKeep }: Readonly<ConflictsSectionProps>) {
  if (conflicts.length === 0) return null;
  return (
    <section className="grid gap-3 rounded-md border border-warning/40 p-3" aria-label="Conflicts">
      <h4 className="text-sm font-semibold">Conflicts ({conflicts.length})</h4>
      <p className="-mt-2 text-xs text-muted-foreground">Different parts of the document gave different values. Pick the one to use.{careful ? " Each one must be settled before you continue." : ""}</p>
      {conflicts.map((c, ci) => (
        <ConflictFieldset key={c.path} c={c} ci={ci} draft={draft} careful={careful} choice={choices[c.path]} kept={kept[c.path] === true} onPick={onPick} onKeep={onKeep} />
      ))}
    </section>
  );
}

interface ConfirmStageProps {
  applied: boolean;
  checked: boolean;
  result: TransferResult | null;
  checking: boolean;
  applying: boolean;
  onChecked: (v: boolean) => void;
  onBack: () => void;
  onCheck: () => void;
  onApply: () => void;
  onClose: () => void;
}

function busyText(checking: boolean, applying: boolean): string {
  if (checking) return "Checking…";
  return applying ? "Applying…" : "";
}

function ConfirmResult({ result, applied }: Readonly<{ result: TransferResult; applied: boolean }>) {
  return (
    <div className="grid min-w-0 gap-3" data-testid="ai-draft-result">
      <ResultSummary result={result} />
      <ResultTable rows={result.rows} />
      {result.notes.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
          {result.notes.map((n) => (
            <li key={n} className={`min-w-0 ${WRAP}`}>{n}</li>
          ))}
        </ul>
      )}
      {!applied && result.counts.errors > 0 && <p className="text-xs text-destructive" role="alert">The check found errors. Go back to the draft and fix them before applying.</p>}
    </div>
  );
}

function ConfirmStage({ applied, checked, result, checking, applying, onChecked, onBack, onCheck, onApply, onClose }: Readonly<ConfirmStageProps>) {
  const busy = checking || applying;
  return (
    <div className="grid min-w-0 gap-3">
      {!applied && (
        <label className="flex min-h-[44px] cursor-pointer items-start gap-2 text-sm sm:min-h-0">
          <Checkbox checked={checked} disabled={busy} onCheckedChange={(v) => onChecked(v === true)} className="mt-0.5" />
          I have checked this draft against the document
        </label>
      )}
      <p className="sr-only" role="status">{busyText(checking, applying)}</p>
      {result && <ConfirmResult result={result} applied={applied} />}
      <div className="flex flex-wrap items-center gap-2">
        {!applied && (
          <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={onBack}>
            Back to the draft
          </Button>
        )}
        {!applied && !result && (
          <Button className="min-h-[44px]" disabled={!checked || checking} onClick={onCheck}>
            {checking ? "Checking…" : "Check changes"}
          </Button>
        )}
        {!applied && result && (
          <Button className="min-h-[44px]" disabled={result.counts.total === 0 || result.counts.errors > 0 || applying} onClick={onApply}>
            <FileUp className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {applying ? "Applying…" : "Apply"}
          </Button>
        )}
        <Button variant={applied ? "default" : "ghost"} className="min-h-[44px]" disabled={applying} onClick={onClose}>
          {applied ? "Done" : "Cancel"}
        </Button>
      </div>
    </div>
  );
}

interface SectionProps {
  draft: PolicyDraft;
  index: SourceIndex;
  careful: boolean;
  tick: boolean;
  onTick: (v: boolean) => void;
}

function SectionTick({ careful, tick, onTick, id }: Readonly<{ careful: boolean; tick: boolean; onTick: (v: boolean) => void; id: string }>) {
  if (!careful) return null;
  return (
    <label htmlFor={id} className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm sm:min-h-8">
      <Checkbox id={id} checked={tick} onCheckedChange={(v) => onTick(v === true)} />
      This section looks right
    </label>
  );
}

const numberValue = (v: unknown) => (typeof v === "number" ? String(v) : "");

function LeaveTypesSection({ draft, index, conflicts, careful, onChange, tick, onTick }: Readonly<SectionProps & { conflicts: ReadonlySet<string>; onChange: (d: PolicyDraft) => void }>) {
  const display = useMemo(() => {
    const p = parsePolicyPreview(JSON.stringify(draft));
    return p.ok ? p.preview.leaveTypes : [];
  }, [draft]);
  if (draft.leaveTypes.length === 0) return null;
  const rows = draft.leaveTypes.map((t, i) => ({ t, i, view: display[i] }));
  const ordered = careful ? flaggedFirst(rows, (r) => typeIsFlagged(index, conflicts, r.t.code)) : rows;
  const setNumber = (i: number, field: string, raw: string) => onChange(updateLeaveType(draft, i, { [field]: raw === "" ? undefined : Number(raw) }));
  return (
    <section className="grid min-w-0 gap-1.5" aria-label="Leave types">
      <h4 className="text-sm font-semibold">Leave types ({draft.leaveTypes.length})</h4>
      <div className="max-h-96 min-w-0 overflow-auto rounded-md border border-border">
        <table className="w-full min-w-[56rem] text-left text-xs">
          <thead className="sticky top-0 bg-muted text-muted-foreground">
            <tr>
              {["Code", "Name", "Yearly quota", "Accrual", "Carry forward", "Who can take it", "Granted per event", "Paid", ""].map((h, i) => (
                <th key={i} scope="col" className={TH}>{h || <span className="sr-only">Remove</span>}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ordered.map(({ t, i, view }) => {
              const quota = fieldSource(index, t.code, "annualQuota");
              const carry = fieldSource(index, t.code, "carryForwardMax");
              const name = fieldSource(index, t.code, "name");
              return (
                <tr key={`${t.code}-${i}`} className="border-t border-border">
                  <td className={`${TD} min-w-0 font-medium ${WRAP}`}>{t.code}</td>
                  <td className={TD}>
                    <Input aria-label={`Name of ${t.code}`} className="h-[44px] min-w-32 sm:h-9" value={typeof t.name === "string" ? t.name : ""} onChange={(e) => onChange(updateLeaveType(draft, i, { name: e.target.value }))} />
                    <SourceStatus source={name} careful={careful} />
                    <Quote source={name} careful={careful} />
                  </td>
                  <td className={TD}>
                    <Input aria-label={`Yearly quota of ${t.code}`} type="number" inputMode="decimal" min={0} className={NUM} value={numberValue(t.annualQuota)} onChange={(e) => setNumber(i, "annualQuota", e.target.value)} />
                    <SourceStatus source={quota} careful={careful} />
                    <Quote source={quota} careful={careful} />
                  </td>
                  <td className={TD}>{view?.accrual}</td>
                  <td className={TD}>
                    <Input aria-label={`Carry forward of ${t.code}`} type="number" inputMode="decimal" min={0} className={NUM} value={numberValue(t.carryForwardMax)} onChange={(e) => setNumber(i, "carryForwardMax", e.target.value)} />
                    <SourceStatus source={carry} careful={careful} />
                    <Quote source={carry} careful={careful} />
                  </td>
                  <td className={TD}>{view?.who}</td>
                  <td className={TD}>{view?.perEvent}</td>
                  <td className={TD}>{view?.paid}</td>
                  <td className={TD}>
                    <Button variant="ghost" size="sm" className="min-h-[44px] min-w-[44px] sm:min-h-8 sm:min-w-8" aria-label={`Remove ${t.code}`} onClick={() => onChange(removeLeaveType(draft, i))}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <SectionTick careful={careful} tick={tick} onTick={onTick} id="ai-tick-types" />
    </section>
  );
}

interface HolidayItem {
  uid: string;
  origDate: string;
  date: string;
  name: string;
  isOptional: boolean;
  index: number;
}

function holidayCountText(c: { holidays: readonly unknown[]; maxOptionalPerYear?: number | null }): string {
  const count = `${c.holidays.length} ${c.holidays.length === 1 ? "holiday" : "holidays"}`;
  return c.maxOptionalPerYear == null ? count : `${count} · any ${c.maxOptionalPerYear} optional a year`;
}

interface CalendarCardProps {
  calendar: PolicyDraft["holidayCalendars"][number];
  draft: PolicyDraft;
  index: SourceIndex;
  conflicts: ReadonlySet<string>;
  careful: boolean;
  onChange: (d: PolicyDraft) => void;
}

function HolidayRow({ h, calendar, draft, index, careful, onChange }: Readonly<{ h: HolidayItem; calendar: string; draft: PolicyDraft; index: SourceIndex; careful: boolean; onChange: (d: PolicyDraft) => void }>) {
  const src = holidaySource(index, calendar, h.origDate);
  return (
    <div className="grid min-w-0 gap-0.5">
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label={`Date of ${h.name}`} type="date" className="h-[44px] w-40 sm:h-9" value={h.date} onChange={(e) => onChange(updateHoliday(draft, calendar, h.index, { date: e.target.value }))} />
        <Input aria-label={`Name of holiday on ${holidayDateLabel(h.date)}`} className="h-[44px] min-w-0 flex-1 basis-40 sm:h-9" value={h.name} onChange={(e) => onChange(updateHoliday(draft, calendar, h.index, { name: e.target.value }))} />
        {h.isOptional && <Badge variant="info">Optional</Badge>}
        <SourceStatus source={src} careful={careful} />
        <Button variant="ghost" size="sm" className="min-h-[44px] min-w-[44px] sm:min-h-8 sm:min-w-8" aria-label={`Remove ${h.name}`} onClick={() => onChange(removeHoliday(draft, calendar, h.index))}>
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
      <Quote source={src} careful={careful} />
    </div>
  );
}

function CalendarCard({ calendar: c, draft, index, conflicts, careful, onChange }: Readonly<CalendarCardProps>) {
  const items: HolidayItem[] = c.holidays.map((h, i) => ({ ...h, uid: h.uid ?? `${c.name}-${i}`, origDate: h.origDate ?? h.date, index: i }));
  const flagged = careful ? items.filter((h) => holidayIsFlagged(index, conflicts, c.name, h.origDate)) : [];
  const rest = careful ? items.filter((h) => !flagged.includes(h)) : items;
  const groups = [...(flagged.length ? [{ key: "flagged", label: "Check these first", items: flagged }] : []), ...groupHolidaysByMonth(rest)];
  return (
    <div className="grid min-w-0 gap-2 rounded-md border border-border p-3">
      <p className={`text-sm font-medium ${WRAP}`}>
        {c.name} <span className="font-normal text-muted-foreground">· {holidayCountText(c)}</span>
      </p>
      {groups.length === 0 && <p className="text-xs text-muted-foreground">No holidays in this calendar.</p>}
      {groups.map((g) => (
        <div key={g.key} className="grid gap-1">
          <p className="text-xs font-medium">{g.label}</p>
          {g.items.map((h) => (
            <HolidayRow key={h.uid} h={h} calendar={c.name} draft={draft} index={index} careful={careful} onChange={onChange} />
          ))}
        </div>
      ))}
    </div>
  );
}

function CalendarsSection({ draft, index, conflicts, careful, onChange, tick, onTick }: Readonly<SectionProps & { conflicts: ReadonlySet<string>; onChange: (d: PolicyDraft) => void }>) {
  if (draft.holidayCalendars.length === 0) return null;
  return (
    <section className="grid min-w-0 gap-3" aria-label="Holiday calendars">
      <h4 className="text-sm font-semibold">Holiday calendars ({draft.holidayCalendars.length})</h4>
      {draft.holidayCalendars.map((c) => (
        <CalendarCard key={c.name} calendar={c} draft={draft} index={index} conflicts={conflicts} careful={careful} onChange={onChange} />
      ))}
      <SectionTick careful={careful} tick={tick} onTick={onTick} id="ai-tick-calendars" />
    </section>
  );
}

function SettingRow({ settingKey, value, src, careful }: Readonly<{ settingKey: string; value: unknown; src: DraftSource | undefined; careful: boolean }>) {
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 justify-between gap-2">
        <dt className={`min-w-0 text-muted-foreground ${WRAP}`}>{settingLabel(settingKey)}</dt>
        <dd className={`min-w-0 text-right font-medium ${WRAP}`}>
          {settingValueText(value)} <SourceStatus source={src} careful={careful} />
        </dd>
      </div>
      <Quote source={src} careful={careful} />
    </div>
  );
}

function SettingsGroup({ title, section, values, index, careful }: Readonly<{ title: string; section: "attendanceSettings" | "leaveSettings"; values: Record<string, unknown>; index: SourceIndex; careful: boolean }>) {
  const entries = flaggedFirst(Object.entries(values), ([key]) => careful && !settingSource(index, section, key)?.confirmed);
  return (
    <div className="grid gap-1.5">
      <p className="text-xs font-medium">{title}</p>
      <dl className="grid min-w-0 gap-x-4 gap-y-2 rounded-md border border-border p-2 text-xs sm:grid-cols-2">
        {entries.map(([key, value]) => (
          <SettingRow key={key} settingKey={key} value={value} src={settingSource(index, section, key)} careful={careful} />
        ))}
      </dl>
    </div>
  );
}

function SettingsSection({ draft, index, careful, tick, onTick }: Readonly<SectionProps>) {
  const groups = [
    { title: "Attendance settings", section: "attendanceSettings" as const, values: draft.attendanceSettings },
    { title: "Leave settings", section: "leaveSettings" as const, values: draft.leaveSettings }
  ].filter((g) => Object.keys(g.values).length > 0);
  if (groups.length === 0) return null;
  return (
    <section className="grid min-w-0 gap-2" aria-label="Settings">
      <h4 className="text-sm font-semibold">Settings</h4>
      <p className="-mt-1 text-xs text-muted-foreground">Edit after applying, in the sections above.</p>
      {groups.map((g) => (
        <SettingsGroup key={g.section} title={g.title} section={g.section} values={g.values} index={index} careful={careful} />
      ))}
      <SectionTick careful={careful} tick={tick} onTick={onTick} id="ai-tick-settings" />
    </section>
  );
}
