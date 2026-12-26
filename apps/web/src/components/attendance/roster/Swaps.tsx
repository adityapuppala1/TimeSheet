/** Swaps: asking, answering, deciding and the reader's own list. A refusal keeps what was typed. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Check, TriangleAlert, X } from "lucide-react";
import { useId, useState } from "react";
import { ROSTER_SWAP_NOTE_MAX, ROSTER_SWAP_STATUS_LABELS, rosterSwapInputSchema, type RosterSwap, type RosterSwapInput } from "@timesheet/shared";
import { ROSTER_KEY, rosterApi } from "../../../lib/roster-api";
import { refusalCode } from "../../../lib/hr-interviews";
import { serverMessage } from "../../../lib/payroll";
import { runInBackground } from "../../../lib/run-in-background";
import { useAuthStore } from "../../../store/auth";
import { HrField, HrLoadError, HrSheetForm, HR_CARD_CLASS, HR_SELECT_CLASS } from "../../people/hr-org-ui";
import { HrEmptyState } from "../../people/ui";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Skeleton } from "../../ui/skeleton";
import { Textarea } from "../../ui/textarea";
import { dayText, publishedText, warningText } from "./logic";

const STALE_TEXT = "That request has ended. The day started or the roster changed.";
const swapProblem = (err: unknown) => (refusalCode(err) === "ROSTER_SWAP_STALE" ? STALE_TEXT : serverMessage(err, "Could not do that. Try again."));

function useRefreshRoster() {
  const qc = useQueryClient();
  return () => runInBackground(qc.invalidateQueries({ queryKey: ROSTER_KEY }));
}

const firstName = (name: string) => name.split(" ")[0] ?? name;
const shiftWords = (cell: RosterSwap["days"][number]["asker"]) => {
  const { name, times } = publishedText(cell);
  return cell.kind === "OFF" ? name : `${name}, ${times}`;
};

export function SwapSheet({ date, onClose, onSent }: Readonly<{ date: string; onClose: () => void; onSent: (to: string) => void }>) {
  const refresh = useRefreshRoster();
  const group = useId();
  const options = useQuery({ queryKey: [...ROSTER_KEY, "swap-options", date], queryFn: () => rosterApi.swapOptions(date), retry: false });
  const [colleagueId, setColleagueId] = useState("");
  const [otherDate, setOtherDate] = useState("");
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const colleagues = options.data?.colleagues ?? [];
  const chosen = colleagues.find((c) => c.id === colleagueId);
  const ask = useMutation({
    mutationFn: (body: RosterSwapInput) => rosterApi.askSwap(body),
    onSuccess: () => {
      refresh();
      onSent(chosen?.name ?? "your colleague");
    },
    onError: (err: unknown) => setProblem(swapProblem(err))
  });
  const submit = () => {
    const parsed = rosterSwapInputSchema.safeParse({ colleagueId, date, otherDate: otherDate || null, note: note.trim() || null });
    if (!colleagueId) return setProblem("Choose who to swap with.");
    setProblem(parsed.success ? null : (parsed.error.issues[0]?.message ?? "Check the form."));
    if (parsed.success) ask.mutate(parsed.data);
  };
  const mine = options.data ? shiftWords(options.data.mine) : "";
  return (
    <HrSheetForm title="Ask to swap" description={[dayText(date), mine ? "your day: " + mine : ""].filter(Boolean).join(" · ")} onClose={onClose} onSubmit={submit} saving={ask.isPending} problem={problem} action="Send request">
      {options.isLoading && <Skeleton className="h-32 w-full" />}
      {options.isError && <HrLoadError error={options.error} fallback="Your colleagues could not be loaded." onRetry={() => options.refetch()} />}
      {options.data && colleagues.length === 0 && <p className="text-sm text-muted-foreground">Nobody has a different published day.</p>}
      {colleagues.length > 0 && (
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-semibold">Who has a different shift that day?</legend>
          {colleagues.map((c) => (
            <label key={c.id} className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-border p-2">
              <input
                type="radio"
                name={group}
                className="focus-ring h-4 w-4"
                checked={colleagueId === c.id}
                onChange={() => {
                  setColleagueId(c.id);
                  setOtherDate("");
                }}
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{c.name}</span>
                <span className="block text-xs text-muted-foreground">{shiftWords(c.cell)}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <HrField label="Also take back a day (optional)">
        {(a) => (
          <select {...a} className={HR_SELECT_CLASS} value={otherDate} onChange={(e) => setOtherDate(e.target.value)}>
            <option value="">No other day</option>
            {(chosen?.backOn ?? []).map((b) => (
              <option key={b.date} value={b.date}>{`${dayText(b.date)}: I am off, take ${b.shift.name}`}</option>
            ))}
          </select>
        )}
      </HrField>
      <HrField label="Note" help={`Up to ${ROSTER_SWAP_NOTE_MAX} characters.`}>
        {(a) => <Textarea {...a} rows={3} maxLength={ROSTER_SWAP_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />}
      </HrField>
      <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">Your colleague agrees first, then your manager approves. Nothing changes before that.</p>
    </HrSheetForm>
  );
}

/** A colleague is waiting for my answer. */
export function AskedOfMe({ swap, onDone }: Readonly<{ swap: RosterSwap; onDone: (agreed: boolean) => void }>) {
  const refresh = useRefreshRoster();
  const answer = useMutation({
    mutationFn: (agree: boolean) => rosterApi.answerSwap(swap.id, swap.version, agree),
    onSuccess: (_r, agree) => {
      refresh();
      onDone(agree);
    },
    onError: refresh
  });
  return (
    <section className={HR_CARD_CLASS} aria-label={`${swap.asker.name} asks to swap`}>
      <h2 className="text-sm font-semibold">{`${swap.asker.name} asks to swap`}</h2>
      {swap.days.map((d) => (
        <p key={d.date} className="text-sm">
          {`${dayText(d.date)}: you would have `}
          <strong>{shiftWords(d.asker)}</strong>
          {`, and ${firstName(swap.asker.name)} would have your `}
          <strong>{publishedText(d.colleague).name}</strong>.
        </p>
      ))}
      {swap.note && <p className="break-words text-xs text-muted-foreground">{`“${swap.note}”`}</p>}
      {answer.isError && <p role="alert" className="text-sm text-destructive">{swapProblem(answer.error)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-[44px]" disabled={answer.isPending} onClick={() => answer.mutate(true)}>
          <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Agree
        </Button>
        <Button variant="outline" className="min-h-[44px]" disabled={answer.isPending} onClick={() => answer.mutate(false)}>
          <X className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Say no
        </Button>
      </div>
    </section>
  );
}

const TONE: Record<RosterSwap["status"], "success" | "warning" | "secondary"> = { ASKED: "secondary", AGREED: "secondary", APPROVED: "success", DECLINED: "warning", REJECTED: "warning", WITHDRAWN: "secondary", EXPIRED: "warning" };

export function MySwaps({ swaps }: Readonly<{ swaps: RosterSwap[] }>) {
  const me = useAuthStore((s) => s.user?.id);
  const refresh = useRefreshRoster();
  const withdraw = useMutation({ mutationFn: (s: RosterSwap) => rosterApi.withdrawSwap(s.id, s.version), onSettled: refresh });
  return (
    <section className={HR_CARD_CLASS} aria-label="My swaps">
      <h2 className="text-sm font-semibold">My swaps</h2>
      {swaps.length === 0 && <p className="text-sm text-muted-foreground">No swaps yet.</p>}
      {withdraw.isError && <p role="alert" className="text-sm text-destructive">{swapProblem(withdraw.error)}</p>}
      <ul className="grid min-w-0">
        {swaps.map((s) => {
          const other = s.asker.id === me ? s.colleague : s.asker;
          const day = s.days[0] ? dayText(s.days[0].date) : "";
          return (
            <li key={s.id} className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border py-2 last:border-0">
              <ArrowLeftRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div className="min-w-[9rem] flex-1">
                <p className="break-words text-sm font-medium">{`${day} with ${other.name}`}</p>
                {s.status === "APPROVED" && s.decidedBy && <p className="break-words text-xs text-muted-foreground">{`Approved by ${s.decidedBy}`}</p>}
                {s.decisionNote && <p className="break-words text-xs text-muted-foreground">{`“${s.decisionNote}”`}</p>}
              </div>
              <Badge variant={TONE[s.status]}>{ROSTER_SWAP_STATUS_LABELS[s.status]}</Badge>
              {s.can.withdraw && (
                <Button variant="outline" className="min-h-[44px]" disabled={withdraw.isPending} aria-label={`Withdraw the swap of ${day} with ${other.name}`} onClick={() => withdraw.mutate(s)}>Withdraw</Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Decide({ swap }: Readonly<{ swap: RosterSwap }>) {
  const refresh = useRefreshRoster();
  const noteId = useId();
  const [note, setNote] = useState("");
  const [needNote, setNeedNote] = useState(false);
  const decide = useMutation({
    mutationFn: (approve: boolean) => rosterApi.decideSwap(swap.id, swap.version, approve, note.trim() || null),
    onSuccess: refresh
  });
  const reject = () => {
    setNeedNote(!note.trim());
    if (note.trim()) decide.mutate(false);
  };
  const title = `${swap.asker.name} and ${swap.colleague.name}`;
  return (
    <section className={HR_CARD_CLASS} aria-label={title}>
      <h2 className="text-sm font-semibold">{`${title} · ${swap.days.map((d) => dayText(d.date)).join(" and ")}`}</h2>
      {swap.days.map((d) => (
        <p key={d.date} className="text-xs text-muted-foreground">
          {`${dayText(d.date)}. ${firstName(swap.asker.name)}: ${publishedText(d.asker).name} to ${publishedText(d.colleague).name}. ${firstName(swap.colleague.name)}: ${publishedText(d.colleague).name} to ${publishedText(d.asker).name}.`}
        </p>
      ))}
      {swap.note && <p className="break-words text-xs text-muted-foreground">{`“${swap.note}”`}</p>}
      {swap.warnings.map((w) => (
        <p key={`${w.code}-${w.date}-${w.personId}`} className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          {warningText(w, { people: [{ ...swap.asker, days: [] }, { ...swap.colleague, days: [] }], shifts: [] } as never)}
        </p>
      ))}
      {swap.can.decide && (
        <>
          <div className="grid gap-1.5">
            <label htmlFor={noteId} className="text-sm font-medium">Note (needed to say no)</label>
            <Input id={noteId} className="min-h-[44px]" maxLength={ROSTER_SWAP_NOTE_MAX} value={note} aria-invalid={needNote || undefined} aria-describedby={needNote ? `${noteId}-error` : undefined} onChange={(e) => setNote(e.target.value)} />
            {needNote && <p id={`${noteId}-error`} role="alert" className="text-sm text-destructive">Say why not.</p>}
          </div>
          {decide.isError && <p role="alert" className="text-sm text-destructive">{swapProblem(decide.error)}</p>}
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-[44px]" disabled={decide.isPending} onClick={() => decide.mutate(true)}>
              <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Approve
            </Button>
            <Button variant="outline" className="min-h-[44px] text-destructive" disabled={decide.isPending} onClick={reject}>
              <X className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Not approved
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

export function SwapRequests() {
  const swaps = useQuery({ queryKey: [...ROSTER_KEY, "swaps", "decide"], queryFn: () => rosterApi.swaps("decide"), retry: false });
  if (swaps.isLoading) return <Skeleton className="h-40 w-full" />;
  if (swaps.isError) return <HrLoadError error={swaps.error} fallback="The swap requests could not be loaded." onRetry={() => swaps.refetch()} />;
  const items = swaps.data?.items ?? [];
  if (items.length === 0) return <HrEmptyState icon={ArrowLeftRight} title="No swap requests" description="Swaps that both people agreed to wait here." />;
  return <div className="grid min-w-0 gap-3">{items.map((s) => <Decide key={s.id} swap={s} />)}</div>;
}
