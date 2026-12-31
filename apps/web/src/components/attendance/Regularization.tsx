/**
 * 7.0.0 regularisation: ask to add or correct the punch for a past day, decided by the manager.
 *
 * - RegularizationDayAction (My attendance → the day sheet): "Request correction" for a past day in
 *   the allowed window, or the pending request for it with Cancel.
 * - RegularizationInbox (Team → approvals): what is waiting on you, approve / reject with a note.
 * Both render nothing while corrections are off (GET /attendance/me/today has no `regularization`).
 * The reason is shown only here: to the person who asked and to whoever decides.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Inbox, PencilLine } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { runInBackground } from "../../lib/run-in-background";
import { decidesAsLine } from "../../lib/decides-as";
import { addDayKeys } from "../../lib/attendance-calendar";
import { clockText } from "../../lib/attendance-status";
import { ownClock, ownDate, ownInstant } from "../../lib/own-clock";
import { MY_TODAY_QUERY_KEY, regularizationApi, type RegularizationRow } from "../../services/attendance-api";
import { useMyToday } from "../PunchIn";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { CardError, SectionCard, todayKey } from "./attendance-ui";
import { useModuleAllowed } from "../../lib/module-access";
import { usePhoneFrame } from "../../lib/phone-look";
import { CorrectPunch } from "../phone/time/CorrectPunch";

const serverMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

export const REGULARIZATION_KEY = ["attendance", "regularizations"] as const;

/** The corrections switch as the signed-in person sees it: null while off. */
export function useRegularization(): { maxDaysBack: number } | null {
  const today = useMyToday();
  const allowed = useModuleAllowed("attendance.corrections");
  const r = today.data?.regularization;
  return allowed && r?.enabled ? { maxDaysBack: r.maxDaysBack } : null;
}

/** Whether to ask for corrections to decide. Without punch-in there is no switch to read, so the list is asked and says "off" itself. */
export function useCorrectionsToDecide(): boolean {
  const reg = useRegularization();
  const punch = useModuleAllowed("attendance.punch");
  const allowed = useModuleAllowed("attendance.corrections");
  return allowed && (!punch || Boolean(reg));
}

/** "HH:mm" of the person's own punch in their profile's zone, or as another `clock` shows it. */
export function timeOf(iso: string | null | undefined, clock = ownDate): string {
  if (!iso) return "";
  const d = clock(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * The instants a person means by "in at 09:00, out at 17:30" on `date`, in their profile's zone. An
 * out time at or before the in time is the next morning (a night shift). Pure apart from the zone.
 */
export function punchInstants(date: string, inTime: string, outTime: string): { punchInAt: string; punchOutAt: string | null } {
  const inAt = ownInstant(date, inTime);
  if (!outTime) return { punchInAt: inAt.toISOString(), punchOutAt: null };
  const outDay = outTime <= inTime ? addDayKeys(date, 1) : date;
  return { punchInAt: inAt.toISOString(), punchOutAt: ownInstant(outDay, outTime).toISOString() };
}

/** May this day be corrected now? Pure. */
export function canRequestCorrection(date: string, today: string, maxDaysBack: number): boolean {
  return date < today && date >= addDayKeys(today, -maxDaysBack);
}

function pair(inAt: string | null, outAt: string | null, clock = clockText): string {
  if (!inAt) return "no punch";
  const out = outAt ? " · out " + clock(outAt) : " · no punch-out";
  return "in " + clock(inAt) + out;
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    runInBackground(qc.invalidateQueries({ queryKey: REGULARIZATION_KEY }));
    runInBackground(qc.invalidateQueries({ queryKey: ["attendance", "me"] }));
    runInBackground(qc.invalidateQueries({ queryKey: ["attendance", "day-grid"] }));
    runInBackground(qc.invalidateQueries({ queryKey: MY_TODAY_QUERY_KEY }));
  };
}

type Draft = { inTime: string; outTime: string; reason: string };

/**
 * Half-typed corrections, held by the page above its wide and its phone layout, so that turning the screen keeps them.
 * A draft that exists is a form that is open. `place` says which button opened it: the day sheet or the guards card.
 */
export function useCorrectionDrafts() {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const set = useCallback((key: string, draft: Draft | null) => {
    setDrafts((all) => {
      const next = { ...all };
      if (draft) next[key] = draft;
      else delete next[key];
      return next;
    });
  }, []);
  const clear = useCallback((place: string) => {
    setDrafts((all) => Object.fromEntries(Object.entries(all).filter(([key]) => !key.startsWith(`${place}:`))));
  }, []);
  return useMemo(() => ({ drafts, set, clear }), [drafts, set, clear]);
}

export const CorrectionDrafts = createContext<ReturnType<typeof useCorrectionDrafts> | null>(null);

function RequestForm({ date, draft, onChange, onDone }: Readonly<{ date: string; draft: Draft; onChange: (draft: Draft) => void; onDone: () => void }>) {
  const invalidate = useInvalidate();
  const { inTime, outTime, reason } = draft;
  const setIn = (value: string) => onChange({ ...draft, inTime: value });
  const setOut = (value: string) => onChange({ ...draft, outTime: value });
  const setReason = (value: string) => onChange({ ...draft, reason: value });
  const send = useMutation({
    mutationFn: () => regularizationApi.request({ workDate: date, ...punchInstants(date, inTime, outTime), reason: reason.trim() }),
    onSuccess: () => {
      toast.success("Correction requested", { description: "Your manager has been told." });
      invalidate();
      onDone();
    },
    onError: (err) => toast.error("Could not request the correction", { description: serverMessage(err, "Try again.") })
  });
  const phone = usePhoneFrame();
  const today = useMyToday();
  const ready = Boolean(inTime) && reason.trim().length >= 3 && !send.isPending;
  if (phone) {
    return (
      <CorrectPunch
        date={date}
        shift={today.data?.shift}
        inTime={inTime}
        outTime={outTime}
        reason={reason}
        setIn={setIn}
        setOut={setOut}
        setReason={setReason}
        ready={ready}
        sending={send.isPending}
        onSend={() => send.mutate()}
        onClose={onDone}
      />
    );
  }
  return (
    <div className="grid gap-3 rounded-lg border border-border p-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`reg-in-${date}`}>Punch-in</Label>
          <Input id={`reg-in-${date}`} type="time" required value={inTime} onChange={(e) => setIn(e.target.value)} className="min-h-[44px]" />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`reg-out-${date}`}>Punch-out (optional)</Label>
          <Input id={`reg-out-${date}`} type="time" value={outTime} onChange={(e) => setOut(e.target.value)} className="min-h-[44px]" />
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`reg-reason-${date}`}>Reason</Label>
        <Textarea id={`reg-reason-${date}`} rows={2} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: forgot to punch out before leaving" />
        <p className="text-xs text-muted-foreground">Only you and the person who decides see this.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-[44px]" disabled={!ready} onClick={() => send.mutate()}>
          Send request
        </Button>
        <Button variant="ghost" className="min-h-[44px]" onClick={onDone}>
          Back
        </Button>
      </div>
    </div>
  );
}

export function RegularizationDayAction({
  date,
  punchInAt,
  punchOutAt,
  label = "Request correction",
  place = "day"
}: Readonly<{ date: string; punchInAt: string | null; punchOutAt: string | null; label?: string; place?: "day" | "guard" }>) {
  const phone = usePhoneFrame();
  const reg = useRegularization();
  const invalidate = useInvalidate();
  const held = useContext(CorrectionDrafts);
  const [own, setOwn] = useState<Draft | null>(null);
  const key = `${place}:${date}`;
  const draft = held ? (held.drafts[key] ?? null) : own;
  const setDraft = (next: Draft | null) => (held ? held.set(key, next) : setOwn(next));
  const mine = useQuery({ queryKey: [...REGULARIZATION_KEY, "mine"], queryFn: regularizationApi.mine, enabled: Boolean(reg) });
  const cancel = useMutation({
    mutationFn: (id: string) => regularizationApi.cancel(id),
    onSuccess: () => {
      toast.success("Correction request cancelled");
      invalidate();
    },
    onError: (err) => toast.error("Could not cancel", { description: serverMessage(err, "Try again.") })
  });
  if (!reg || !canRequestCorrection(date, todayKey(), reg.maxDaysBack)) return null;
  const pending = (mine.data ?? []).find((r) => r.workDate === date && r.status === "PENDING");
  if (pending) {
    return (
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm" aria-live="polite">
        <p className="min-w-0">
          Correction waiting for approval: {pair(pending.punchInAt, pending.punchOutAt, ownClock)}
        </p>
        <Button variant="ghost" size="sm" className="min-h-[44px] sm:min-h-8" disabled={cancel.isPending} onClick={() => cancel.mutate(pending.id)}>
          Cancel
        </Button>
      </div>
    );
  }
  const ask = (
    <Button variant="outline" className="min-h-[44px]" onClick={() => setDraft({ inTime: timeOf(punchInAt) || "09:00", outTime: timeOf(punchOutAt), reason: "" })}>
      <PencilLine className="mr-2 h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
  const form = draft ? <RequestForm date={date} draft={draft} onChange={setDraft} onDone={() => setDraft(null)} /> : null;
  // On a phone the form is a sheet, so the button it was opened from stays.
  if (phone) {
    return (
      <>
        {ask}
        {form}
      </>
    );
  }
  return form ?? ask;
}

/** For the nav badge: corrections waiting on me (0 while off). */
export function useRegularizationPending(enabled: boolean): number {
  const reg = useCorrectionsToDecide();
  const q = useQuery({
    queryKey: [...REGULARIZATION_KEY, "inbox"],
    queryFn: regularizationApi.inbox,
    enabled: enabled && reg,
    staleTime: 60_000,
    refetchInterval: 120_000,
    refetchIntervalInBackground: false,
    retry: false
  });
  return enabled && reg ? (q.data?.total ?? 0) : 0;
}

function InboxItem({ r, busy, onDecide }: Readonly<{ r: RegularizationRow; busy: boolean; onDecide: (decision: "APPROVE" | "REJECT", note?: string) => void }>) {
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  return (
    <li className="grid min-w-0 gap-2 rounded-lg border border-border p-3 text-sm">
      <div className="min-w-0">
        <p className="truncate font-medium">{r.user?.name ?? "Someone"}</p>
        <p className="text-xs text-muted-foreground">
          {r.workDate} · asks for {pair(r.punchInAt, r.punchOutAt)}
        </p>
        <p className="text-xs text-muted-foreground">Recorded now: {pair(r.originalPunchInAt, r.originalPunchOutAt)}</p>
        {decidesAsLine(r) && <p className="text-xs text-muted-foreground">{decidesAsLine(r)}</p>}
        {r.reason && <p className="mt-1 break-words text-xs">“{r.reason}”</p>}
      </div>
      {rejecting ? (
        <div className="grid gap-2">
          <Label htmlFor={`reg-reject-${r.id}`} className="text-xs">
            Why (required)
          </Label>
          <Textarea id={`reg-reject-${r.id}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
          <div className="flex flex-wrap gap-2">
            <Button variant="destructive" className="min-h-[44px]" disabled={!note.trim() || busy} onClick={() => onDecide("REJECT", note.trim())}>
              Reject
            </Button>
            <Button variant="ghost" className="min-h-[44px]" onClick={() => setRejecting(false)}>
              Back
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button className="min-h-[44px] sm:min-h-8" size="sm" disabled={busy} onClick={() => onDecide("APPROVE")}>
            Approve
          </Button>
          <Button variant="outline" size="sm" className="min-h-[44px] sm:min-h-8" onClick={() => setRejecting(true)}>
            Reject…
          </Button>
        </div>
      )}
    </li>
  );
}

export function RegularizationInbox() {
  const reg = useCorrectionsToDecide();
  const invalidate = useInvalidate();
  const inbox = useQuery({ queryKey: [...REGULARIZATION_KEY, "inbox"], queryFn: regularizationApi.inbox, enabled: reg });
  const decide = useMutation({
    mutationFn: ({ id, decision, note }: { id: string; decision: "APPROVE" | "REJECT"; note?: string }) => regularizationApi.decide(id, decision, note),
    onSuccess: (_r, v) => {
      toast.success(v.decision === "APPROVE" ? "Correction approved" : "Correction rejected");
      invalidate();
    },
    onError: (err) => {
      toast.error("Could not record that decision", { description: serverMessage(err, "Try again.") });
      invalidate();
    }
  });
  if (!reg || inbox.data?.off) return null;
  const items = inbox.data?.items ?? [];
  return (
    <SectionCard title="Attendance corrections" description="Missed or wrong punches for a past day. Approving replaces that day's punch; the original stays in the history." headingId="att-reg-inbox">
      {inbox.isLoading && <Skeleton className="h-16 w-full" />}
      {inbox.isError && <CardError message="Correction requests could not be loaded." onRetry={() => runInBackground(inbox.refetch())} />}
      {inbox.data && items.length === 0 && <EmptyState compact icon={Inbox} title="Nothing waiting" description="Correction requests for you to decide show up here." />}
      {items.length > 0 && (
        <ul className="grid gap-2">
          {items.map((r) => (
            <InboxItem key={r.id} r={r} busy={decide.isPending} onDecide={(decision, note) => decide.mutate({ id: r.id, decision, note })} />
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
