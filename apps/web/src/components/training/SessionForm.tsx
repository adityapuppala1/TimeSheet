/** One date of a course, with a place and seats. */
import { useState } from "react";
import { hrTrainingSessionSchema, type HrTrainingCourseView, type HrTrainingSessionInput, type HrTrainingSessionView } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { fromLocalMoment, toLocalMoment } from "../../lib/local-moment";
import { hrTrainingApi } from "../../services/hr-training-api";
import { useHrWrite } from "../joining/use-hr-write";
import { HrField, HrSheetForm } from "../people/hr-org-ui";
import { Input } from "../ui/input";

type Draft = { startsAt: string | null; endsAt: string | null; place: string; seats: number | null };
const draftOf = (s: HrTrainingSessionView | null): Draft => (s ? { startsAt: s.startsAt, endsAt: s.endsAt, place: s.place, seats: s.seats } : { startsAt: null, endsAt: null, place: "", seats: null });
/** An end is usually on the same day, so a new start proposes one an hour later. */
const hourLater = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 3_600_000).toISOString() : null);

export function SessionForm({ courseId, item, onClose, onSaved }: Readonly<{ courseId: string; item: HrTrainingSessionView | null; onClose: () => void; onSaved: (c: HrTrainingCourseView) => void }>) {
  const [d, setD] = useState(() => draftOf(item));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrTrainingCourseView>("Could not save. Try again.");
  const set = (patch: Partial<Draft>) => setD((now) => ({ ...now, ...patch }));
  const start = (value: string) => {
    const startsAt = fromLocalMoment(value);
    set({ startsAt, ...(startsAt && (!d.endsAt || d.endsAt <= startsAt) ? { endsAt: hourLater(startsAt) } : {}) });
  };
  const submit = () => {
    const parsed = hrTrainingSessionSchema.safeParse({ ...d, startsAt: d.startsAt ?? "", endsAt: d.endsAt ?? "" });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    const input: HrTrainingSessionInput = parsed.data;
    write.run(() => (item ? hrTrainingApi.saveSession(item.id, input) : hrTrainingApi.addSession(courseId, input)), onSaved);
  };
  return (
    <HrSheetForm title={item ? "Edit session" : "New session"} description={item && item.taken > 0 ? "People who have a seat are told about a new time or place." : undefined} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem}>
      <HrField label="Starts" required error={errors.startsAt}>{(p) => <Input {...p} type="datetime-local" className="min-h-[44px]" value={toLocalMoment(d.startsAt)} onChange={(e) => start(e.target.value)} />}</HrField>
      <HrField label="Ends" required error={errors.endsAt}>{(p) => <Input {...p} type="datetime-local" className="min-h-[44px]" value={toLocalMoment(d.endsAt)} onChange={(e) => set({ endsAt: fromLocalMoment(e.target.value) })} />}</HrField>
      <HrField label="Place" error={errors.place} help="A room, or the address of an online meeting.">{(p) => <Input {...p} className="min-h-[44px]" maxLength={200} value={d.place} onChange={(e) => set({ place: e.target.value })} />}</HrField>
      <HrField label="Seats" error={errors.seats} help="Empty: no limit.">{(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={1000} className="min-h-[44px]" value={d.seats ?? ""} onChange={(e) => set({ seats: e.target.value === "" ? null : Number(e.target.value) })} />}</HrField>
    </HrSheetForm>
  );
}
