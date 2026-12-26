/** Give a course to some people, or to a whole department or job title, where newcomers get it as well. */
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useState } from "react";
import { HR_TRAINING_ASSIGN_MAX, HR_TRAINING_TARGET_LABELS, hrTrainingAssignSchema, hrTrainingTargetKinds, type HrTrainingAssigned, type HrTrainingCourseView, type HrTrainingTargetKind } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { localToday } from "../../lib/hr-training";
import { HR_TRAINING_KEY, hrTrainingApi } from "../../services/hr-training-api";
import { useHrWrite } from "../joining/use-hr-write";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { PersonPicker, type PickedPerson } from "../people/PersonPicker";
import { Input } from "../ui/input";
import { toast } from "../ui/toaster";

function saidOf({ added, skipped }: HrTrainingAssigned): string {
  const given = added === 1 ? "1 person has it now." : `${added} people have it now.`;
  return skipped === 0 ? given : `${given} ${skipped} had it already.`;
}

export function AssignSheet({ course, onClose, onSaved }: Readonly<{ course: HrTrainingCourseView; onClose: () => void; onSaved: () => void }>) {
  const options = useQuery({ queryKey: [...HR_TRAINING_KEY, "options"], queryFn: hrTrainingApi.options, retry: false });
  const [kind, setKind] = useState<HrTrainingTargetKind>("PERSON");
  const [people, setPeople] = useState<PickedPerson[]>([]);
  const [target, setTarget] = useState("");
  const [dueOn, setDueOn] = useState("");
  const [dueDays, setDueDays] = useState("30");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrTrainingAssigned>("The course was not given. Try again.");
  const choices = (kind === "DEPARTMENT" ? options.data?.departments : options.data?.designations) ?? [];
  const submit = () => {
    const parsed = hrTrainingAssignSchema.safeParse(kind === "PERSON" ? { kind, ids: people.map((p) => p.id), dueOn: dueOn || null } : { kind, ids: target ? [target] : [], dueDays: Number(dueDays) });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(() => hrTrainingApi.assign(course.id, parsed.data), (done) => {
      toast.success(saidOf(done));
      onSaved();
    });
  };
  const label = HR_TRAINING_TARGET_LABELS[kind];
  return (
    <HrSheetForm title="Give this course" description={course.title} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem} action="Give the course">
      <HrField label="Who gets it?" required>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={kind} onChange={(e) => { setKind(e.target.value as HrTrainingTargetKind); setTarget(""); setErrors({}); }}>
            {hrTrainingTargetKinds.map((k) => <option key={k} value={k}>{HR_TRAINING_TARGET_LABELS[k]}</option>)}
          </select>
        )}
      </HrField>
      {kind === "PERSON" ? (
        <>
          <People people={people} onChange={setPeople} error={errors.ids} />
          <HrField label="Due on" error={errors.dueOn} help="Empty: no due date and no reminders.">{(p) => <Input {...p} type="date" className="min-h-[44px]" min={localToday()} value={dueOn} onChange={(e) => setDueOn(e.target.value)} />}</HrField>
        </>
      ) : (
        <>
          <HrField label={label} required error={errors.ids} help="People who join it later get the course too, until you end this.">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Choose one</option>
                {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          </HrField>
          {options.data && choices.length === 0 && <p className="text-sm text-muted-foreground">There is none yet. Add it on the Organisation page.</p>}
          <HrField label="Days to do it" required error={errors.dueDays} help="Counted from the day a person gets it.">{(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={365} className="min-h-[44px]" value={dueDays} onChange={(e) => setDueDays(e.target.value)} />}</HrField>
        </>
      )}
    </HrSheetForm>
  );
}

function People({ people, onChange, error }: Readonly<{ people: PickedPerson[]; onChange: (people: PickedPerson[]) => void; error?: string }>) {
  const add = (p: PickedPerson | null) => {
    if (p && !people.some((x) => x.id === p.id)) onChange([...people, p]);
  };
  return (
    <div className="grid min-w-0 gap-2">
      {people.length < HR_TRAINING_ASSIGN_MAX && <PersonPicker key={people.length} label="Add a person" required value={null} onChange={add} error={error} />}
      {people.length > 0 && (
        <ul aria-label="Chosen people" className="flex min-w-0 flex-wrap gap-2">
          {people.map((p) => (
            <li key={p.id} className="flex min-w-0 items-center rounded-full border border-border pl-3 text-sm">
              <span className="min-w-0 break-words">{p.name}</span>
              <button type="button" className="focus-ring grid h-[44px] w-[44px] place-items-center rounded-full" aria-label={`Remove ${p.name}`} onClick={() => onChange(people.filter((x) => x.id !== p.id))}><X className="h-4 w-4" aria-hidden="true" /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
