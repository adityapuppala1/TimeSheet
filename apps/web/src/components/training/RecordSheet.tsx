/** One person's course for HR: check the certificate, mark it done, book a seat, or take it back. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { HrTrainingRecordView } from "@timesheet/shared";
import { longDay } from "../../lib/hr-requisitions";
import { seatsLeft, sessionText } from "../../lib/hr-training";
import { runInBackground } from "../../lib/run-in-background";
import { HR_TRAINING_KEY, hrTrainingApi } from "../../services/hr-training-api";
import { HrProblem } from "../hiring/HrConflict";
import { Facts } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { FinishDialog } from "./FinishDialog";
import { Certificate, TrainingStateBadge } from "./TrainingParts";

const day = (value: string | null, none: string) => (value ? longDay(value) : none);

export function RecordSheet({ r, onClose }: Readonly<{ r: HrTrainingRecordView; onClose: () => void }>) {
  const qc = useQueryClient();
  const [asked, setAsked] = useState<"finish" | "takeBack" | null>(null);
  const write = useHrWrite<void>();
  const reload = () => runInBackground(qc.invalidateQueries({ queryKey: HR_TRAINING_KEY }));
  /** Every change ends here: the list behind is read again, so the sheet closes with it. */
  const go = (run: () => Promise<void>, said: string) => {
    setAsked(null);
    write.run(run, () => {
      toast.success(said);
      reload();
      onClose();
    });
  };
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title={r.course.title} description={r.person.name} className="sm:w-[min(36rem,100vw)]">
      <div className="grid min-w-0 gap-4">
        <div><TrainingStateBadge state={r.state} /></div>
        <Facts rows={[["Department", r.department ?? "None"], ["Due", day(r.dueOn, "No due date")], ["Done on", day(r.completedOn, "Not done yet")], ["Valid until", day(r.expiresOn, r.completedOn ? "It never ends" : "Not done yet")], ["Session", r.session ? sessionText({ ...r.session, seats: null }) : "None"], ["Goal", r.goal?.title ?? "None"]]} />
        <Certificate r={r} />
        {r.returnNote && <p className="text-sm"><span className="text-muted-foreground">Sent back: </span>{r.returnNote}</p>}
        {r.can.check && <Check r={r} pending={write.pending} onGo={go} />}
        {r.can.chooseSession && <Seat r={r} pending={write.pending} onChoose={(id) => go(() => hrTrainingApi.choose(r.id, r.version, id), id ? "The seat is booked." : "The seat is free again.")} />}
        <HrProblem text={write.problem} onReload={write.conflict ? () => { reload(); onClose(); } : undefined} />
        <div className="flex min-w-0 flex-wrap gap-2">
          {r.can.finish && <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked("finish")}>Mark as done</Button>}
          {r.can.takeBack && <Button variant="ghost" className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked("takeBack")}>Take it back</Button>}
        </div>
      </div>
      {asked === "finish" && <FinishDialog title={`${r.course.title}, ${r.person.name}`} onClose={() => setAsked(null)} onSave={(at) => go(() => hrTrainingApi.finish(r.id, r.version, at), "Marked as done.")} />}
      <HrConfirmDialog open={asked === "takeBack"} title="Take this course back?" body={`${r.person.name} does not have to do it any more. A rule for their department or job title will not give it again.`} action="Take it back" onConfirm={() => go(() => hrTrainingApi.takeBack(r.id, r.version), "Taken back.")} onClose={() => setAsked(null)} />
    </HrSheet>
  );
}

function Check({ r, pending, onGo }: Readonly<{ r: HrTrainingRecordView; pending: boolean; onGo: (run: () => Promise<void>, said: string) => void }>) {
  const [note, setNote] = useState("");
  const [returning, setReturning] = useState(false);
  return (
    <section aria-label="Check the certificate" className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
      <h3 className="text-sm font-semibold">Check the certificate</h3>
      <p className="text-sm text-muted-foreground">Open the file first. Look at the name, the course and the dates.</p>
      {returning && <HrField label="What is wrong with it?" required help={`${r.person.name} reads this.`}>{(p) => <Textarea {...p} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>}
      <div className="flex min-w-0 flex-wrap gap-2">
        {!returning && <Button className="min-h-[44px]" disabled={pending} onClick={() => onGo(() => hrTrainingApi.check(r.id, { decision: "ACCEPT", version: r.version }), "Accepted.")}>Accept</Button>}
        {returning ? (
          <>
            <Button className="min-h-[44px]" disabled={pending || note.trim() === ""} onClick={() => onGo(() => hrTrainingApi.check(r.id, { decision: "SEND_BACK", version: r.version, note: note.trim() }), "Sent back.")}>Send back</Button>
            <Button variant="ghost" className="min-h-[44px]" onClick={() => setReturning(false)}>Cancel</Button>
          </>
        ) : (
          <Button variant="outline" className="min-h-[44px]" disabled={pending} onClick={() => setReturning(true)}>Send back</Button>
        )}
      </div>
    </section>
  );
}

function Seat({ r, pending, onChoose }: Readonly<{ r: HrTrainingRecordView; pending: boolean; onChoose: (sessionId: string | null) => void }>) {
  const course = useQuery({ queryKey: [...HR_TRAINING_KEY, "course", r.course.id], queryFn: () => hrTrainingApi.course(r.course.id), retry: false });
  const now = new Date().toISOString();
  const open = (course.data?.sessions ?? []).filter((s) => s.id === r.session?.id || (!s.cancelled && s.startsAt > now));
  if (open.length === 0) return null;
  return (
    <HrField label="Session">
      {(p) => (
        <select {...p} className={HR_SELECT_CLASS} disabled={pending} value={r.session?.id ?? ""} onChange={(e) => onChoose(e.target.value || null)}>
          <option value="">No session</option>
          {open.map((s) => <option key={s.id} value={s.id} disabled={seatsLeft(s) === 0 && s.id !== r.session?.id}>{sessionText(s)}</option>)}
        </select>
      )}
    </HrField>
  );
}
