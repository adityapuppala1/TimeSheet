/** Arrange or change an interview, cancel one, and record that it did not take place. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  HR_INTERVIEW_MINUTES,
  HR_INTERVIEW_MODE_LABELS,
  HR_NO_SHOW_LABELS,
  hrInterviewModes,
  hrNoShowParties,
  type HrApplicationInterviews,
  type HrInterviewMode,
  type HrInterviewView,
  type HrNoShowParty
} from "@timesheet/shared";
import { browserTimeZone, meetingFrom, parseMeeting, refusalCode, timeZoneChoices, type MeetingDraft } from "../../lib/hr-interviews";
import { serverMessage } from "../../lib/payroll";
import { refreshRecruiting } from "../../services/hr-hiring-api";
import { hrOffersApi } from "../../services/hr-offers-api";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { HrProblem } from "./HrConflict";
import { HrInterviewerPicker } from "./HrInterviewerPicker";

type Rounds = HrApplicationInterviews["rounds"];

/** A round without a live interview can be arranged. */
export const openRounds = (rounds: Rounds) => rounds.filter((r) => !r.interview || r.interview.state === "CANCELLED");

const blank = (round: Rounds[number] | undefined): MeetingDraft => ({
  roundId: round?.round.id ?? "",
  interviewers: [],
  startsAt: "",
  timeZone: browserTimeZone(),
  minutes: String(round?.minutes ?? HR_INTERVIEW_MINUTES.default),
  mode: round?.mode ?? "VIDEO",
  link: "",
  place: "",
  note: "",
  tellCandidate: true
});

interface ArrangeProps {
  applicationId: string;
  candidateName: string;
  rounds: Rounds;
  /** Set to change this one (or to arrange it again after it did not take place). */
  interview?: HrInterviewView;
  roundId?: string;
  onClose: () => void;
  /** Loads the newest copy of what is being changed. */
  onReload?: () => void;
}

export function HrInterviewSheet({ applicationId, candidateName, rounds, interview, roundId, onClose, onReload }: Readonly<ArrangeProps>) {
  const qc = useQueryClient();
  const choices = openRounds(rounds);
  const [d, setD] = useState<MeetingDraft>(() => (interview ? meetingFrom(interview) : blank(choices.find((r) => r.round.id === roundId) ?? choices[0])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [clash, setClash] = useState(false);
  const [stale, setStale] = useState(false);
  const set = (patch: Partial<MeetingDraft>) => {
    setClash(false);
    setD((now) => ({ ...now, ...patch }));
  };
  const save = useMutation({
    mutationFn: (input: NonNullable<ReturnType<typeof parseMeeting>["input"]>) => {
      if (!interview) return hrOffersApi.arrange(applicationId, input);
      // A change keeps its round.
      const rest: Omit<typeof input, "roundId"> & { roundId?: string } = { ...input };
      delete rest.roundId;
      return hrOffersApi.change(interview.id, { ...rest, seen: interview.seen });
    },
    onSuccess: (next) => {
      toast.success(next.candidateTold === false ? "Saved. The email to the candidate could not be sent." : "Interview saved");
      refreshRecruiting(qc);
      onClose();
    },
    onError: (err: unknown) => {
      const code = refusalCode(err);
      setClash(code === "HR_INTERVIEW_CLASH");
      setStale(code === "HR_INTERVIEW_CHANGED");
      setProblem(serverMessage(err, "Could not save the interview. Try again."));
    }
  });
  const submit = () => {
    setProblem(null);
    setStale(false);
    const parsed = parseMeeting(d, clash);
    setErrors(parsed.errors);
    if (parsed.input) save.mutate(parsed.input);
  };
  const chooseRound = (next: string) => {
    const round = choices.find((r) => r.round.id === next);
    set(round ? { roundId: next, minutes: String(round.minutes), mode: round.mode } : { roundId: next });
  };
  const action = interview ? "Save changes" : "Schedule interview";
  return (
    <HrSheetForm title={interview ? `Change ${interview.round.name}` : "Schedule interview"} description={candidateName} onClose={onClose} onSubmit={submit} saving={save.isPending} problem={null} action={clash ? "Arrange anyway" : action}>
      {!interview && (
        <HrField label="Round" required error={errors.roundId}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={d.roundId} onChange={(e) => chooseRound(e.target.value)}>
              <option value="">Choose a round</option>
              {choices.map((r) => <option key={r.round.id} value={r.round.id}>{r.round.name}</option>)}
            </select>
          )}
        </HrField>
      )}
      <HrInterviewerPicker value={d.interviewers} onChange={(interviewers) => set({ interviewers })} error={errors.interviewerIds} />
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <HrField label="Date and time" required error={errors.startsAt}>{(p) => <Input {...p} className="min-h-[44px]" type="datetime-local" value={d.startsAt} onChange={(e) => set({ startsAt: e.target.value })} />}</HrField>
        <HrField label="Time zone" required error={errors.timeZone}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={d.timeZone} onChange={(e) => set({ timeZone: e.target.value })}>
              {timeZoneChoices(d.timeZone).map((z) => <option key={z} value={z}>{z}</option>)}
            </select>
          )}
        </HrField>
        <HrField label="Minutes" required error={errors.minutes}>{(p) => <Input {...p} className="min-h-[44px]" type="number" inputMode="numeric" min={HR_INTERVIEW_MINUTES.min} max={HR_INTERVIEW_MINUTES.max} value={d.minutes} onChange={(e) => set({ minutes: e.target.value })} />}</HrField>
        <HrField label="How" required error={errors.mode}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={d.mode} onChange={(e) => set({ mode: e.target.value as HrInterviewMode })}>
              {hrInterviewModes.map((m) => <option key={m} value={m}>{HR_INTERVIEW_MODE_LABELS[m]}</option>)}
            </select>
          )}
        </HrField>
      </div>
      {d.mode === "VIDEO" && <HrField label="Video call link" required error={errors.link}>{(p) => <Input {...p} className="min-h-[44px]" type="url" maxLength={500} placeholder="https://" value={d.link} onChange={(e) => set({ link: e.target.value })} />}</HrField>}
      {d.mode === "ONSITE" && <HrField label="Place" required error={errors.place}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={300} value={d.place} onChange={(e) => set({ place: e.target.value })} />}</HrField>}
      <HrField label="Note" error={errors.note} help="Goes to the candidate and the interviewers.">{(p) => <Textarea {...p} rows={3} maxLength={1000} value={d.note} onChange={(e) => set({ note: e.target.value })} />}</HrField>
      <div className="flex min-h-[44px] items-start gap-3">
        <Checkbox id="hr-tell-candidate" className="mt-0.5" checked={d.tellCandidate} onCheckedChange={(v) => set({ tellCandidate: v === true })} />
        <Label htmlFor="hr-tell-candidate">Email the candidate the invitation. Interviewers always get theirs. No email is sent for a past time.</Label>
      </div>
      <HrProblem text={problem} onReload={stale ? onReload : undefined} />
    </HrSheetForm>
  );
}

/** Cancel, or record that it did not take place. Both write against the version the person saw. */
export function HrInterviewEndSheet({ interview, kind, onClose, onReload }: Readonly<{ interview: HrInterviewView; kind: "cancel" | "noShow"; onClose: () => void; onReload?: () => void }>) {
  const qc = useQueryClient();
  const [tell, setTell] = useState(true);
  const [note, setNote] = useState("");
  const [who, setWho] = useState<HrNoShowParty | "">("");
  const [error, setError] = useState<string>();
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const cancelling = kind === "cancel";
  const save = useMutation({
    mutationFn: () => (cancelling ? hrOffersApi.cancel(interview.id, { seen: interview.seen, tellCandidate: tell, note }) : hrOffersApi.noShow(interview.id, { seen: interview.seen, who: who as HrNoShowParty })),
    onSuccess: () => {
      toast.success(cancelling ? "Interview cancelled" : "Recorded");
      refreshRecruiting(qc);
      onClose();
    },
    onError: (err: unknown) => {
      setStale(refusalCode(err) === "HR_INTERVIEW_CHANGED");
      setProblem(serverMessage(err, "Could not save. Try again."));
    }
  });
  const submit = () => {
    setProblem(null);
    setStale(false);
    if (!cancelling && !who) {
      setError("Say who did not come.");
      return;
    }
    setError(undefined);
    save.mutate();
  };
  return (
    <HrSheetForm title={cancelling ? `Cancel ${interview.round.name}?` : "Did not take place"} description={interview.candidateName} onClose={onClose} onSubmit={submit} saving={save.isPending} problem={null} action={cancelling ? "Cancel interview" : "Record"}>
      {cancelling && (
        <>
          <HrField label="Note" help="For the hiring team only.">{(p) => <Textarea {...p} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
          <div className="flex min-h-[44px] items-start gap-3">
            <Checkbox id="hr-cancel-tell" className="mt-0.5" checked={tell} onCheckedChange={(v) => setTell(v === true)} />
            <Label htmlFor="hr-cancel-tell">Email the candidate that it is cancelled.</Label>
          </div>
        </>
      )}
      {!cancelling && (
        <HrField label="Who did not come?" required error={error}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={who} onChange={(e) => setWho(e.target.value as HrNoShowParty | "")}>
              <option value="">Choose</option>
              {hrNoShowParties.map((x) => <option key={x} value={x}>{HR_NO_SHOW_LABELS[x]}</option>)}
            </select>
          )}
        </HrField>
      )}
      <HrProblem text={problem} onReload={stale ? onReload : undefined} />
    </HrSheetForm>
  );
}

/** Reminds one interviewer. The server allows it once a day. */
export function HrRemindButton({ interviewId, person, onProblem }: Readonly<{ interviewId: string; person: { id: string; name: string }; onProblem: (text: string | null) => void }>) {
  const qc = useQueryClient();
  const remind = useMutation({
    mutationFn: () => hrOffersApi.remind(interviewId, person.id),
    onMutate: () => onProblem(null),
    onSuccess: () => toast.success(`Reminded ${person.name}`),
    onError: (err: unknown) => onProblem(serverMessage(err, "Could not send the reminder. Try again.")),
    onSettled: () => refreshRecruiting(qc)
  });
  return <Button variant="outline" className="min-h-[44px]" aria-label={`Remind ${person.name}`} disabled={remind.isPending} onClick={() => remind.mutate()}>Remind</Button>;
}
