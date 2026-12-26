/** Add, edit or record a position. Mounted only while open, so it starts from the position it was opened for. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { HrPositionView } from "@timesheet/shared";
import { EMPLOYMENT_TYPE_OPTIONS } from "../../lib/employment-type";
import { parsePositionDraft, toPositionDraft, type PositionDraft } from "../../lib/hr-positions";
import { serverMessage } from "../../lib/payroll";
import { HR_ORG_KEY, hrOrgApi } from "../../services/hr-org-api";
import { HR_POSITIONS_KEY, HR_REQUISITIONS_KEY, hrPositionsApi, hrRequisitionsApi, refreshHiring } from "../../services/hr-positions-api";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "./hr-org-ui";
import { HrSearchPicker } from "./HrSearchPicker";
import { PersonPicker, type PickedPerson } from "./PersonPicker";

export function HrPositionSheet({ position, record = false, canEditBudget, onClose }: Readonly<{ position: HrPositionView | null; record?: boolean; canEditBudget: boolean; onClose: () => void }>) {
  const qc = useQueryClient();
  const [d, setD] = useState<PositionDraft>(() => toPositionDraft(position));
  const [holder, setHolder] = useState<PickedPerson | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const org = useQuery({ queryKey: HR_ORG_KEY, queryFn: hrOrgApi.get });
  const sites = useQuery({ queryKey: [...HR_REQUISITIONS_KEY, "options"], queryFn: hrRequisitionsApi.options, retry: false });
  const set = (patch: Partial<PositionDraft>) => setD((now) => ({ ...now, ...patch }));
  const save = useMutation({
    mutationFn: async () => {
      const input = parsePositionDraft(d).input!;
      if (record) return hrPositionsApi.record({ ...input, holderId: holder?.id ?? null });
      return position ? hrPositionsApi.update(position.id, input) : hrPositionsApi.create(input);
    },
    onSuccess: () => {
      toast.success("Saved");
      refreshHiring(qc);
      onClose();
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again."))
  });
  const siteRequired = (sites.data?.sites ?? []).length > 0 && (position === null || position.site !== null);
  const submit = () => {
    const parsed = parsePositionDraft(d);
    const next = { ...parsed.errors };
    // As the server has it: a position without a site from before may keep none.
    if (siteRequired && !d.siteId) next.siteId = "Choose a site.";
    setErrors(next);
    setProblem(null);
    if (parsed.input && Object.keys(next).length === 0) save.mutate();
  };
  const searchPositions = async (q: string) =>
    (await hrPositionsApi.list({ state: "ALL", q, page: 1 })).items.filter((p) => p.id !== position?.id && p.status !== "CLOSED").map((p) => ({ id: p.id, name: `${p.code}, ${p.title}` }));
  const departments = (org.data?.departments ?? []).filter((x) => !x.archived || x.id === d.departmentId);
  const designations = (org.data?.designations ?? []).filter((x) => !x.archived || x.id === d.designationId);
  const grades = (org.data?.grades ?? []).filter((x) => !x.archived || x.id === d.gradeId);
  const departmentLocked = position !== null && position.status !== "DRAFT" && !canEditBudget;
  let title = position ? `Edit ${position.code}` : "Add position";
  if (record) title = "Record an existing position";
  return (
    <HrSheetForm
      title={title}
      description={record ? "For a position that already exists. It needs no approval." : "Save it as a draft, then submit it for approval."}
      onClose={onClose}
      onSubmit={submit}
      saving={save.isPending}
      problem={problem ?? (org.isError ? serverMessage(org.error, "Departments could not be loaded.") : null)}
    >
      <HrField label="Title" required error={errors.title}>{(p) => <Input {...p} maxLength={120} value={d.title} onChange={(e) => set({ title: e.target.value })} />}</HrField>
      <HrField label="Department" required error={errors.departmentId} help={departmentLocked ? "Changing it needs the HR configuration permission." : undefined}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} disabled={departmentLocked} value={d.departmentId} onChange={(e) => set({ departmentId: e.target.value })}>
            <option value="">Choose a department</option>
            {departments.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Designation" required error={errors.designationId}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={d.designationId} onChange={(e) => set({ designationId: e.target.value })}>
            <option value="">Choose a designation</option>
            {designations.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Grade" error={errors.gradeId}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={d.gradeId} onChange={(e) => set({ gradeId: e.target.value })}>
            <option value="">The designation's grade</option>
            {grades.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Site" required={siteRequired} error={errors.siteId}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={d.siteId} onChange={(e) => set({ siteId: e.target.value })}>
            <option value="">{siteRequired ? "Choose a site" : "No site"}</option>
            {d.siteId !== "" && !(sites.data?.sites ?? []).some((s) => s.id === d.siteId) && <option value={d.siteId}>{position?.site?.name ?? "Current site"}</option>}
            {(sites.data?.sites ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
      </HrField>
      <HrSearchPicker label="Reports to" searchKey={`${HR_POSITIONS_KEY.join("-")}-reports-to`} search={searchPositions} value={d.reportsTo} onChange={(v) => set({ reportsTo: v })} error={errors.reportsToId} help="Search by position title or code." />
      <HrField label="Employment type" required error={errors.employmentType}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={d.employmentType} onChange={(e) => set({ employmentType: e.target.value })}>
            {EMPLOYMENT_TYPE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        )}
      </HrField>
      <div className="flex min-h-[44px] items-center gap-3">
        <Switch id="hr-position-budgeted" checked={d.budgeted} disabled={!canEditBudget} aria-describedby="hr-position-budgeted-help" onCheckedChange={(v) => set({ budgeted: v })} />
        <div className="min-w-0">
          <Label htmlFor="hr-position-budgeted">Budgeted</Label>
          <p id="hr-position-budgeted-help" className="text-xs text-muted-foreground">{canEditBudget ? "Hiring for it counts as in budget." : "Changing this needs the HR configuration permission."}</p>
        </div>
      </div>
      <HrField label="Target date" error={errors.targetDate}>{(p) => <Input {...p} type="date" value={d.targetDate} onChange={(e) => set({ targetDate: e.target.value })} />}</HrField>
      <PersonPicker label="Replaces" value={d.replacementFor} onChange={(v) => set({ replacementFor: v })} error={errors.replacementForId} />
      {record && <PersonPicker label="Holder" value={holder} onChange={setHolder} help="Leave empty if the position is vacant." />}
      <HrField label="Why this position is needed" required error={errors.reason}>{(p) => <Textarea {...p} rows={3} maxLength={500} value={d.reason} onChange={(e) => set({ reason: e.target.value })} />}</HrField>
    </HrSheetForm>
  );
}
