/**
 * Add or edit a department, designation or grade, in an HrSheet. Each form is mounted only while open, so it always
 * starts from the record it was opened for. Validation comes from the shared schemas.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  hrDepartmentInputSchema,
  hrDesignationInputSchema,
  hrGradeInputSchema,
  type HrDepartmentView,
  type HrDesignationView,
  type HrGradeView
} from "@timesheet/shared";
import { fieldErrors, parentOptions } from "../../lib/hr-organisation";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { HR_ORG_KEY, hrOrgApi } from "../../services/hr-org-api";
import { Input } from "../ui/input";
import { toast } from "../ui/toaster";
import { HrField as Field, HrSheetForm as SheetForm, HR_SELECT_CLASS } from "./hr-org-ui";
import { PersonPicker, type PickedPerson } from "./PersonPicker";

function useOrgSave<T>(save: (input: T) => Promise<unknown>, onClose: () => void) {
  const qc = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: save,
    onSuccess: () => {
      toast.success("Saved");
      runInBackground(qc.invalidateQueries({ queryKey: HR_ORG_KEY }));
      onClose();
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again."))
  });
  return { mutation, problem, setProblem };
}

export function HrDepartmentSheet({ department, departments, initialName = "", onClose }: Readonly<{ department: HrDepartmentView | null; departments: readonly HrDepartmentView[]; initialName?: string; onClose: () => void }>) {
  const [name, setName] = useState(department?.name ?? initialName);
  const [code, setCode] = useState(department?.code ?? "");
  const [parentId, setParentId] = useState(department?.parentId ?? "");
  const [head, setHead] = useState<PickedPerson | null>(department?.head ? { id: department.head.id, name: department.head.name } : null);
  const [costCentre, setCostCentre] = useState(department?.costCentre ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { mutation, problem, setProblem } = useOrgSave((input: Parameters<typeof hrOrgApi.departments.save>[0]) => hrOrgApi.departments.save(input, department?.id), onClose);
  const submit = () => {
    const parsed = hrDepartmentInputSchema.safeParse({ name, code, parentId: parentId || null, headId: head?.id ?? null, costCentre: costCentre.trim() || null });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    setProblem(null);
    if (parsed.success) mutation.mutate(parsed.data);
  };
  return (
    <SheetForm title={department ? `Edit ${department.name}` : "Add department"} description={department ? "A new name keeps the old one as another spelling." : undefined} onClose={onClose} onSubmit={submit} saving={mutation.isPending} problem={problem}>
      <Field label="Department name" required error={errors.name}>{(p) => <Input {...p} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label="Code" required error={errors.code} help="1 to 8 letters or numbers. Used in employee codes.">{(p) => <Input {...p} maxLength={8} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />}</Field>
      <Field label="Part of" error={errors.parentId}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">No parent department</option>
            {parentOptions(departments, department?.id ?? null).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        )}
      </Field>
      <PersonPicker label="Department head" value={head} onChange={setHead} help="Approvals that ask the department head go to this person." error={errors.headId} />
      <Field label="Cost centre" error={errors.costCentre}>{(p) => <Input {...p} maxLength={40} value={costCentre} onChange={(e) => setCostCentre(e.target.value)} />}</Field>
    </SheetForm>
  );
}

export function HrDesignationSheet({ designation, grades, initialName = "", onClose }: Readonly<{ designation: HrDesignationView | null; grades: readonly HrGradeView[]; initialName?: string; onClose: () => void }>) {
  const [name, setName] = useState(designation?.name ?? initialName);
  const [gradeId, setGradeId] = useState(designation?.grade?.id ?? "");
  const [jobFamily, setJobFamily] = useState(designation?.jobFamily ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { mutation, problem, setProblem } = useOrgSave((input: Parameters<typeof hrOrgApi.designations.save>[0]) => hrOrgApi.designations.save(input, designation?.id), onClose);
  const submit = () => {
    const parsed = hrDesignationInputSchema.safeParse({ name, gradeId: gradeId || null, jobFamily: jobFamily.trim() || null });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    setProblem(null);
    if (parsed.success) mutation.mutate(parsed.data);
  };
  return (
    <SheetForm title={designation ? `Edit ${designation.name}` : "Add designation"} onClose={onClose} onSubmit={submit} saving={mutation.isPending} problem={problem}>
      <Field label="Designation" required error={errors.name}>{(p) => <Input {...p} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label="Grade" error={errors.gradeId}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={gradeId} onChange={(e) => setGradeId(e.target.value)}>
            <option value="">No grade</option>
            {grades.filter((g) => !g.archived || g.id === gradeId).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        )}
      </Field>
      <Field label="Job family" error={errors.jobFamily} help="Optional, for example Engineering or Sales.">{(p) => <Input {...p} maxLength={80} value={jobFamily} onChange={(e) => setJobFamily(e.target.value)} />}</Field>
    </SheetForm>
  );
}

export function HrGradeSheet({ grade, onClose }: Readonly<{ grade: HrGradeView | null; onClose: () => void }>) {
  const [name, setName] = useState(grade?.name ?? "");
  const [rank, setRank] = useState(grade ? String(grade.rank) : "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { mutation, problem, setProblem } = useOrgSave((input: Parameters<typeof hrOrgApi.grades.save>[0]) => hrOrgApi.grades.save(input, grade?.id), onClose);
  const submit = () => {
    const parsed = hrGradeInputSchema.safeParse({ name, rank: /^\d+$/.test(rank.trim()) ? Number(rank.trim()) : 0 });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    setProblem(null);
    if (parsed.success) mutation.mutate(parsed.data);
  };
  return (
    <SheetForm title={grade ? `Edit ${grade.name}` : "Add grade"} onClose={onClose} onSubmit={submit} saving={mutation.isPending} problem={problem}>
      <Field label="Grade name" required error={errors.name}>{(p) => <Input {...p} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label="Rank" required error={errors.rank} help="Lower is more junior. 1 to 999.">{(p) => <Input {...p} inputMode="numeric" maxLength={3} value={rank} onChange={(e) => setRank(e.target.value)} />}</Field>
    </SheetForm>
  );
}
