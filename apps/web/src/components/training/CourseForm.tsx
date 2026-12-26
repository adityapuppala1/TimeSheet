/** A course in the register: a title, a link and rules. The content stays with whoever gives it. */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { hrTrainingCourseSchema, type HrTrainingCourseInput, type HrTrainingCourseView } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { runInBackground } from "../../lib/run-in-background";
import { HR_TRAINING_KEY, hrTrainingApi } from "../../services/hr-training-api";
import { useHrWrite } from "../joining/use-hr-write";
import { HrToggleRow } from "../people/HrSupportSettingsShared";
import { HrField, HrSheetForm } from "../people/hr-org-ui";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

const BLANK: HrTrainingCourseInput = { title: "", summary: "", provider: "", link: "", needsCertificate: false, validMonths: null, selfComplete: true };
const inputOf = (c: HrTrainingCourseView): HrTrainingCourseInput => ({ title: c.title, summary: c.summary, provider: c.provider, link: c.link, needsCertificate: c.needsCertificate, validMonths: c.validMonths, selfComplete: c.selfComplete });

export function CourseForm({ item, onClose, onSaved }: Readonly<{ item: HrTrainingCourseView | null; onClose: () => void; onSaved: (c: HrTrainingCourseView) => void }>) {
  const qc = useQueryClient();
  const [d, setD] = useState(() => (item ? inputOf(item) : BLANK));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrTrainingCourseView>("Could not save. Try again.");
  const ids = { certificate: useId(), self: useId() };
  const set = (patch: Partial<HrTrainingCourseInput>) => setD((now) => ({ ...now, ...patch }));
  const submit = () => {
    const parsed = hrTrainingCourseSchema.safeParse(d);
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(
      () => (item ? hrTrainingApi.save(item.id, item.version, parsed.data) : hrTrainingApi.create(parsed.data)),
      (saved) => {
        runInBackground(qc.invalidateQueries({ queryKey: HR_TRAINING_KEY }));
        onSaved(saved);
      }
    );
  };
  return (
    <HrSheetForm title={item ? "Edit course" : "New course"} description={item ? undefined : "You give it to people in the next step."} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem}>
      <HrField label="Title" required error={errors.title}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={150} value={d.title} onChange={(e) => set({ title: e.target.value })} />}</HrField>
      <HrField label="What it is about" error={errors.summary}>{(p) => <Textarea {...p} rows={4} maxLength={2000} value={d.summary} onChange={(e) => set({ summary: e.target.value })} />}</HrField>
      <HrField label="Provider" error={errors.provider} help="Empty: you give it yourselves.">{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={d.provider} onChange={(e) => set({ provider: e.target.value })} />}</HrField>
      <HrField label="Web address" error={errors.link} help="Where people take it or read more.">{(p) => <Input {...p} type="url" inputMode="url" placeholder="https://" className="min-h-[44px]" maxLength={500} value={d.link} onChange={(e) => set({ link: e.target.value })} />}</HrField>
      <HrToggleRow id={ids.certificate} label="Needs a certificate" hint="People upload it, and HR checks it before the course is done." checked={d.needsCertificate} onChange={(needsCertificate) => set({ needsCertificate })} />
      {!d.needsCertificate && <HrToggleRow id={ids.self} label="People mark it as done themselves" hint="Off: HR does it for them." checked={d.selfComplete} onChange={(selfComplete) => set({ selfComplete })} />}
      <HrField label="Valid for, in months" error={errors.validMonths} help="People get it again before it ends. Empty: it never ends.">
        {(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={120} className="min-h-[44px]" value={d.validMonths ?? ""} onChange={(e) => set({ validMonths: e.target.value === "" ? null : Number(e.target.value) })} />}
      </HrField>
    </HrSheetForm>
  );
}
