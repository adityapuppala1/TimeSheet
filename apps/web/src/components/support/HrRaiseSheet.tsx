/** Raise a request, in a side panel (mock S.help, "Raise a request"). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { HR_CASE_PRIORITY_LABELS, canViewHrms, hrCasePriorities, hrCaseRaiseSchema, hrSoundsPrivate, type HrCasePriority } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { HR_HELP_ACCESS_KEY, HR_HELP_KEY, hrHelpApi } from "../../services/hr-help-api";
import { useAuthStore } from "../../store/auth";
import { HrField, HrLoadError, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { PersonPicker, type PickedPerson } from "../people/PersonPicker";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { FileField } from "./support-ui";

export function HrRaiseSheet({ suggest, category: chosen = "", onClose }: Readonly<{ suggest: boolean; category?: string; onClose: () => void }>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const options = useQuery({ queryKey: [...HR_HELP_KEY, "options"], queryFn: hrHelpApi.options, retry: false });
  const [categoryId, setCategoryId] = useState(chosen);
  const [subject, setSubject] = useState("");
  const [details, setDetails] = useState("");
  const [priority, setPriority] = useState<HrCasePriority>("NORMAL");
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const category = options.data?.categories.find((c) => c.id === categoryId);
  const forOthers = Boolean(category?.desk) && canViewHrms(user);

  const raise = useMutation({
    mutationFn: (data: Parameters<typeof hrHelpApi.raise>[0]) => hrHelpApi.raise(data, files),
    onSuccess: async (made) => {
      toast.success("Request sent");
      runInBackground(qc.invalidateQueries({ queryKey: HR_HELP_KEY }));
      runInBackground(qc.invalidateQueries({ queryKey: HR_HELP_ACCESS_KEY }));
      onClose();
      await navigate(`/app/hr-help/cases/${encodeURIComponent(made.id)}`);
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not send. Try again."))
  });
  const pick = useMutation({
    mutationFn: () => hrHelpApi.suggestCategory(subject.trim(), details.trim()),
    onMutate: () => setNote(""),
    onSuccess: (s) => {
      const found = options.data?.categories.find((c) => c.id === s.categoryId);
      if (!found) return setNote("No suggestion. Choose the category yourself.");
      setCategoryId(found.id);
      setNote(`AI suggests ${found.name}. Change it if it is wrong.`);
    },
    onError: (err: unknown) => setNote(serverMessage(err, "Could not suggest a category. Choose one yourself."))
  });

  const submit = () => {
    setProblem(null);
    const parsed = hrCaseRaiseSchema.safeParse({ categoryId, subject, details, priority, forPersonId: forOthers ? (person?.id ?? null) : null });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error.issues));
    setErrors({});
    raise.mutate(parsed.data);
  };

  return (
    <HrSheetForm title="Raise a request" description="HR sees it as a case with a target time." onClose={onClose} onSubmit={submit} saving={raise.isPending} problem={problem} action="Send request">
      {options.isError && <HrLoadError error={options.error} fallback="The categories could not be loaded." onRetry={() => options.refetch()} />}
      <HrField label="Category" required error={errors.categoryId} help={note || undefined}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Choose a category</option>
            {options.data?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Subject" required error={errors.subject} help="Lists and search show the subject. Keep private details out of it.">
        {(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={subject} onChange={(e) => setSubject(e.target.value)} />}
      </HrField>
      <HrField label="What do you need?" required error={errors.details}>{(p) => <Textarea {...p} rows={6} maxLength={5000} value={details} onChange={(e) => setDetails(e.target.value)} />}</HrField>
      {suggest && (
        <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={pick.isPending || !details.trim()} onClick={() => pick.mutate()}>
          <Sparkles className="mr-1.5 h-4 w-4" aria-hidden="true" />
          {pick.isPending ? "Thinking..." : "Suggest a category"}
        </Button>
      )}
      {hrSoundsPrivate(`${subject} ${details}`) && (
        <div role="status" className="grid gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
          <p>This sounds like something you may want to report privately. A request here is read by HR. A private report is read only by the committee.</p>
          <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
            <Link to="/app/hr-help/private/new">Report it privately instead</Link>
          </Button>
        </div>
      )}
      <HrField label="How urgent" error={errors.priority}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={priority} onChange={(e) => setPriority(e.target.value as HrCasePriority)}>
            {hrCasePriorities.map((x) => <option key={x} value={x}>{HR_CASE_PRIORITY_LABELS[x]}</option>)}
          </select>
        )}
      </HrField>
      {forOthers && <PersonPicker label="For someone else (leave empty if it is for you)" value={person} onChange={setPerson} />}
      <FileField files={files} onChange={setFiles} />
    </HrSheetForm>
  );
}
