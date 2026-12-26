/** The job description: typed, or drafted by AI when allowed. A draft never replaces text without asking. */
import { useMutation } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useId, useRef, useState } from "react";
import { hrWordingFlags, type HrJobDraftInput } from "@timesheet/shared";
import { serverMessage } from "../../lib/payroll";
import { hrRequisitionsApi } from "../../services/hr-positions-api";
import { HrConfirmDialog } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";

export function HrJobDescription({ value, onChange, aiDraft, draftInput, error, help = "Optional for now. It is needed when the job is opened." }: Readonly<{ value: string; onChange: (next: string) => void; aiDraft: boolean; draftInput: HrJobDraftInput | null; error?: string; help?: string }>) {
  const id = useId();
  const [offered, setOffered] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Read when the draft arrives: the person may have typed while waiting.
  const latest = useRef(value);
  latest.current = value;
  const draft = useMutation({
    mutationFn: (input: HrJobDraftInput) => hrRequisitionsApi.draftDescription(input),
    onSuccess: ({ text }) => {
      if (latest.current.trim()) setOffered(text);
      else onChange(text);
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not draft the description. Try again."))
  });
  const ask = () => {
    setProblem(null);
    if (!draftInput) {
      setProblem("Enter the title, department, experience and at least one skill first.");
      return;
    }
    draft.mutate(draftInput);
  };
  const flags = hrWordingFlags(value);
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>Job description</Label>
      <Textarea id={id} rows={8} maxLength={10_000} aria-invalid={error ? true : undefined} aria-describedby={[`${id}-help`, error ? `${id}-error` : ""].filter(Boolean).join(" ")} value={value} onChange={(e) => onChange(e.target.value)} />
      <p id={`${id}-help`} className="text-xs text-muted-foreground">{help}</p>
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
      {aiDraft && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={draft.isPending} onClick={ask}>
            <Sparkles className="mr-1.5 h-4 w-4 text-primary" aria-hidden="true" />
            {draft.isPending ? "Drafting..." : "Draft with AI"}
          </Button>
          <span className="text-xs text-muted-foreground">Uses the role and skills, not your reason or any person.</span>
        </div>
      )}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <div aria-live="polite">
        {flags.length > 0 && (
          <ul aria-label="Wording to check" className="grid gap-1 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
            {flags.map((f) => <li key={f.phrase} className="break-words"><b>{`“${f.phrase}”`}</b>{` ${f.advice}`}</li>)}
          </ul>
        )}
      </div>
      <HrConfirmDialog
        open={offered !== null}
        title="Replace your text with the draft?"
        body="The description you have now will be lost."
        action="Replace"
        onClose={() => setOffered(null)}
        onConfirm={() => {
          if (offered !== null) onChange(offered);
          setOffered(null);
        }}
      />
    </div>
  );
}
