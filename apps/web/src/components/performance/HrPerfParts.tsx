/** Small pieces shared by the performance screens: errors, the steps line, rating buttons, AI drafts and save status. */
import "../phone/self/tap.css";
import { useMutation } from "@tanstack/react-query";
import { RotateCcw, Sparkles } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { HrPerfScale } from "@timesheet/shared";
import { isStale, serverProblems, type PerfStepItem } from "../../lib/hr-perf";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import type { SaveState } from "../../lib/use-perf";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { revealProps } from "../people/ui";
import { HR_CARD_CLASS } from "../people/hr-org-ui";

export function PerfCard({ title, aside, index = 0, children, className }: Readonly<{ title: string; aside?: ReactNode; index?: number; children: ReactNode; className?: string }>) {
  return (
    <section aria-label={title} {...revealProps(index, className ? `${HR_CARD_CLASS} ${className}` : HR_CARD_CLASS)}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 break-words text-sm font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function PerfLink({ to, children, label }: Readonly<{ to: string; children: ReactNode; label?: string }>) {
  return (
    <Link to={to} aria-label={label} className="focus-ring phone-tap inline-flex min-h-[44px] items-center justify-self-start rounded-sm text-sm font-medium text-primary underline underline-offset-4">
      {children}
    </Link>
  );
}

export function PerfNotFound() {
  return (
    <div className="grid min-w-0 justify-items-start gap-1">
      <p role="alert" className="text-sm">This page was not found.</p>
      <PerfLink to="/app/my-reviews">Go to my reviews</PerfLink>
    </div>
  );
}

/** The page is still the last one read. */
export function PerfRefreshFailed({ onRetry }: Readonly<{ onRetry: () => Promise<unknown> }>) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2">
      <p role="alert" className="min-w-0 break-words text-sm">This could not be refreshed. What you see may be out of date.</p>
      <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(onRetry())}>Try again</Button>
    </div>
  );
}

/** A refused action. A lost race offers to read the page again. */
export function PerfProblem({ problem, stale, onReload }: Readonly<{ problem: string | null; stale?: boolean; onReload?: () => unknown }>) {
  if (!problem) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 p-3">
      <p role="alert" className="min-w-0 break-words text-sm text-destructive">{problem}</p>
      {stale && onReload && <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => onReload()}>Load the latest</Button>}
    </div>
  );
}

/** One action at a time, its refusal and whether it lost a race. An earlier refusal is cleared before a new try. */
export function useAction() {
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const clear = () => {
    setProblem(null);
    setStale(false);
    setFields({});
  };
  const fail = (error: unknown) => {
    setProblem(serverMessage(error, "Could not save. Try again."));
    setStale(isStale(error));
    setFields(serverProblems(error));
  };
  const mutation = useMutation({ mutationFn: (job: () => Promise<unknown>) => job(), onError: fail });
  return {
    problem,
    stale,
    fields,
    busy: mutation.isPending,
    clear,
    run<R>(job: () => Promise<R>, done?: (result: R) => void) {
      clear();
      mutation.mutate(job, { onSuccess: (result) => done?.(result as R) });
    }
  };
}

const STEP_EDGE = { done: "border-success", now: "border-primary", later: "border-border" } as const;
const STEP_WORD = { done: " (done)", now: " (now)", later: " (not yet)" } as const;

export function PerfSteps({ steps }: Readonly<{ steps: PerfStepItem[] }>) {
  return (
    <ol aria-label="Steps" className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-flow-col lg:auto-cols-fr lg:grid-cols-none">
      {steps.map((s, i) => (
        <li key={s.id} aria-current={s.mark === "now" ? "step" : undefined} {...revealProps(i, `min-w-0 border-t-[3px] pt-1.5 text-xs text-muted-foreground ${STEP_EDGE[s.mark]}`)}>
          <b className="block break-words text-sm font-semibold text-foreground">
            {s.label}
            <span className="sr-only">{STEP_WORD[s.mark]}</span>
          </b>
          {s.mark === "now" && <span className="mr-1 font-semibold text-primary">Now ·</span>}
          {s.hint}
        </li>
      ))}
    </ol>
  );
}

/** 1 to the number of levels, as pressed buttons. The name of the chosen level is written underneath. */
export function RatingButtons({ scale, value, onChange, label, error, disabled }: Readonly<{ scale: HrPerfScale; value: number | null; onChange: (next: number) => void; label: string; error?: string; disabled?: boolean }>) {
  return (
    <div className="grid min-w-0 justify-items-start gap-1">
      <div role="group" aria-label={label} className="flex min-w-0 flex-wrap gap-1.5">
        {scale.levels.map((level, i) => (
          <button
            key={level.label}
            type="button"
            disabled={disabled}
            aria-pressed={value === i + 1}
            aria-label={`${i + 1} of ${scale.levels.length}, ${level.label}`}
            title={level.description || level.label}
            onClick={() => onChange(i + 1)}
            className={`focus-ring phone-tap h-11 w-11 rounded-lg border text-sm font-semibold transition-colors ${value === i + 1 ? "border-transparent bg-primary text-primary-foreground" : "border-border bg-card hover:bg-muted"}`}
          >
            {i + 1}
          </button>
        ))}
      </div>
      {value !== null && <span className="text-xs text-muted-foreground">{scale.levels[value - 1]?.label}</span>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

const SAVE_WORDS: Record<SaveState, string> = { idle: "", dirty: "Not saved yet", saving: "Saving...", saved: "Draft saved", conflict: "Not saved", failed: "Not saved" };

export function SaveStatus({ state }: Readonly<{ state: SaveState }>) {
  return <span role="status" className="text-xs text-muted-foreground">{SAVE_WORDS[state]}</span>;
}

/** What went wrong with an autosave. After a lost race the text stays on screen until the person asks for the latest. */
export function SaveProblem({ state, problem, onReload, onTryAgain }: Readonly<{ state: SaveState; problem: string | null; onReload: () => unknown; onTryAgain: () => Promise<unknown> }>) {
  if (state !== "conflict" && state !== "failed") return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 p-3">
      <p role="alert" className="min-w-0 break-words text-sm text-destructive">
        {problem}
        {state === "conflict" && " Your text is still here: copy what you need before you load the latest."}
      </p>
      {state === "conflict" ? (
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => onReload()}>Load the latest</Button>
      ) : (
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(onTryAgain().catch(() => undefined))}>Try again</Button>
      )}
    </div>
  );
}

/** Anything a model wrote: named as a draft, never applied by itself. */
export function AiDraftCard({ title, children, source, actions, onAgain, busy }: Readonly<{ title: string; children: ReactNode; source?: string; actions?: ReactNode; onAgain?: () => void; busy?: boolean }>) {
  return (
    <section aria-label={`AI: ${title}`} aria-busy={busy || undefined} className="grid min-w-0 gap-2.5 rounded-xl border border-primary/40 bg-card p-3 shadow-xs sm:p-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-semibold">
        <Sparkles className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        {title}
        <Badge variant="secondary">AI draft</Badge>
      </div>
      <div className="grid min-w-0 gap-2 text-sm" aria-live="polite">{children}</div>
      {source && <p className="text-xs text-muted-foreground">{source}</p>}
      {(actions || onAgain) && (
        <div className="flex flex-wrap gap-2">
          {actions}
          {onAgain && (
            <Button type="button" variant="ghost" className="min-h-[44px]" disabled={busy} onClick={onAgain}>
              <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Try again
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
