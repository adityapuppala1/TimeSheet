/**
 * Create or edit a checklist template: name, description and an ordered task list (add, remove, Move up / Move down).
 * Client checks run the shared strict schema, so the messages are the shared fixed ones. Server refusals show the
 * server's own fixed message. An edit creates a new version; checklists already started keep their tasks.
 * State resets on close (the form is keyed and only mounted while the dialog is open).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import {
  HR_CHECKLIST_DESCRIPTION_MAX,
  HR_CHECKLIST_LIVE_KINDS,
  HR_CHECKLIST_KIND_LABELS,
  HR_CHECKLIST_NAMED_OWNER_ROLES,
  HR_CHECKLIST_NAME_MAX,
  HR_CHECKLIST_OFFSET_MAX,
  HR_CHECKLIST_OFFSET_MIN,
  HR_CHECKLIST_OWNER_LABELS,
  HR_CHECKLIST_TASKS_MAX,
  HR_CHECKLIST_TASK_DESCRIPTION_MAX,
  HR_CHECKLIST_TASK_TITLE_MAX,
  HR_CHECKLIST_MONTH_OWNER_ROLES,
  hrChecklistOwnerRoles,
  hrChecklistTemplateInputSchema,
  type HrChecklistKind,
  type HrChecklistOwnerRole,
  type HrChecklistTemplateDetailView,
  type HrChecklistTemplateView
} from "@timesheet/shared";
import { checklistKindOn, checklistServerMessage } from "../../lib/hr-checklists";
import { useHrmsStatus } from "../../lib/use-hrms";
import { runInBackground } from "../../lib/run-in-background";
import { hrChecklistTemplateKey, hrChecklistsApi, hrDocumentTypesKey, hrDocumentsApi, hrProfileApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

export interface HrChecklistTemplateDialogProps {
  open: boolean;
  /** null = create. */
  template: HrChecklistTemplateView | null;
  onClose: () => void;
  onCloseFocus: (e: Event) => void;
}

/** Plan 7 D12: a payroll checklist has no employee or manager, so only HR, Finance and Admin may own its tasks. */
const ownerRolesFor = (kind: HrChecklistKind): readonly HrChecklistOwnerRole[] => (kind === "PAYROLL" ? HR_CHECKLIST_MONTH_OWNER_ROLES : hrChecklistOwnerRoles);
const selectClass = "focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";
const EDIT_CONFIRM = "Checklists already started keep their tasks. New checklists use this version.";

interface TaskDraft {
  key: number;
  title: string;
  description: string;
  ownerRole: HrChecklistOwnerRole;
  ownerUserId: string | null;
  ownerName: string | null;
  offsetDays: string;
  required: boolean;
  docTypeId: string;
}

interface Draft {
  kind: HrChecklistKind;
  name: string;
  description: string;
  tasks: TaskDraft[];
}

let nextKey = 1;
const blankTask = (): TaskDraft => ({ key: nextKey++, title: "", description: "", ownerRole: "HR", ownerUserId: null, ownerName: null, offsetDays: "0", required: true, docTypeId: "" });

function draftOf(detail: HrChecklistTemplateDetailView | null, firstKind: HrChecklistKind): Draft {
  if (!detail) return { kind: firstKind, name: "", description: "", tasks: [blankTask()] };
  return {
    kind: detail.kind,
    name: detail.name,
    description: detail.description ?? "",
    tasks: detail.tasks.map((t) => ({
      key: nextKey++,
      title: t.title,
      description: t.description ?? "",
      ownerRole: t.ownerRole,
      ownerUserId: t.owner?.id ?? null,
      ownerName: t.owner?.name ?? null,
      offsetDays: String(t.offsetDays),
      required: t.required,
      docTypeId: t.requiresDocumentType?.id ?? ""
    }))
  };
}

const parseOffset = (s: string): number => (s.trim() === "" ? Number.NaN : Number(s));

interface Problems {
  top: string[];
  byTask: Record<number, string[]>;
}

function validate(draft: Draft): { ok: true; body: ReturnType<typeof bodyOf> } | { ok: false; problems: Problems } {
  const body = bodyOf(draft);
  const r = hrChecklistTemplateInputSchema.safeParse(body);
  if (r.success) return { ok: true, body };
  const problems: Problems = { top: [], byTask: {} };
  for (const issue of r.error.issues) {
    const [head, index] = issue.path;
    if (head === "tasks" && typeof index === "number") {
      const key = draft.tasks[index]?.key;
      if (key !== undefined) problems.byTask[key] = [...(problems.byTask[key] ?? []), issue.message];
    } else if (!problems.top.includes(issue.message)) problems.top.push(issue.message);
  }
  return { ok: false, problems };
}

function bodyOf(draft: Draft) {
  return {
    kind: draft.kind,
    name: draft.name,
    description: draft.description,
    tasks: draft.tasks.map((t) => ({
      title: t.title,
      description: t.description,
      ownerRole: t.ownerRole,
      ownerUserId: HR_CHECKLIST_NAMED_OWNER_ROLES.includes(t.ownerRole) ? t.ownerUserId : null,
      offsetDays: parseOffset(t.offsetDays),
      required: t.required,
      requiresDocumentTypeId: t.docTypeId === "" ? null : t.docTypeId
    }))
  };
}

export function HrChecklistTemplateDialog({ open, template, onClose, onCloseFocus }: Readonly<HrChecklistTemplateDialogProps>) {
  const detail = useQuery({
    queryKey: hrChecklistTemplateKey(template?.id ?? "none"),
    queryFn: () => hrChecklistsApi.template(template?.id ?? ""),
    enabled: open && template !== null,
    retry: false,
    staleTime: 0,
    gcTime: 0
  });
  const ready = open && (template === null || detail.data !== undefined);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        onCloseAutoFocus={onCloseFocus}
        className="max-h-[100dvh] min-w-0 overflow-y-auto max-md:h-[100dvh] max-md:max-w-none max-md:rounded-none sm:max-w-2xl"
      >
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>{template ? "Edit template" : "New template"}</DialogTitle>
          <DialogDescription>Checklists HR starts for a person. Editing a template never changes checklists already started.</DialogDescription>
        </DialogHeader>
        {open && template !== null && detail.isLoading && (
          <div className="grid gap-3" aria-busy="true" aria-label="Loading template">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}
        {open && template !== null && detail.isError && (
          <p role="alert" className="text-sm text-destructive">
            {checklistServerMessage(detail.error, "Could not load this template.")}
          </p>
        )}
        {ready && <TemplateForm key={template?.id ?? "new"} template={template} detail={detail.data ?? null} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function TemplateForm({ template, detail, onClose }: Readonly<{ template: HrChecklistTemplateView | null; detail: HrChecklistTemplateDetailView | null; onClose: () => void }>) {
  const qc = useQueryClient();
  const base = useId();
  const hrmsStatus = useHrmsStatus();
  // A new template may only be of a kind whose own module is on (Joining: onboarding; Exit: offboarding).
  const kinds = HR_CHECKLIST_LIVE_KINDS.filter((k) => checklistKindOn(hrmsStatus, k));
  const [draft, setDraft] = useState<Draft>(() => draftOf(detail, kinds[0] ?? HR_CHECKLIST_LIVE_KINDS[0] ?? "ONBOARDING"));
  const [problems, setProblems] = useState<Problems | null>(null);
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

  const types = useQuery({ queryKey: hrDocumentTypesKey(false), queryFn: () => hrDocumentsApi.types(false), retry: false });
  const heldTypes = new Map((detail?.tasks ?? []).flatMap((t) => (t.requiresDocumentType ? [[t.requiresDocumentType.id, t.requiresDocumentType.name] as const] : [])));
  // Never a medical or policy type, and no archived type unless this template already holds it (the server agrees).
  const typeOptions = [
    ...(types.data ?? []).filter((t) => t.category !== "MEDICAL" && t.category !== "POLICY_ACK" && !t.archived).map((t) => ({ id: t.id, name: t.name })),
    ...[...heldTypes].filter(([id]) => !(types.data ?? []).some((t) => t.id === id && !t.archived && t.category !== "MEDICAL" && t.category !== "POLICY_ACK")).map(([id, name]) => ({ id, name }))
  ];

  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  const changeKind = (kind: HrChecklistKind) =>
    setDraft((d) => ({ ...d, kind, tasks: d.tasks.map((t) => (ownerRolesFor(kind).includes(t.ownerRole) ? t : { ...t, ownerRole: "HR", ownerUserId: null, ownerName: null })) }));
  const patchTask = (key: number, p: Partial<TaskDraft>) => setDraft((d) => ({ ...d, tasks: d.tasks.map((t) => (t.key === key ? { ...t, ...p } : t)) }));
  const removeTask = (key: number) => setDraft((d) => ({ ...d, tasks: d.tasks.filter((x) => x.key !== key) }));
  const move = (index: number, by: -1 | 1) =>
    setDraft((d) => {
      const to = index + by;
      if (to < 0 || to >= d.tasks.length) return d;
      const tasks = [...d.tasks];
      [tasks[index], tasks[to]] = [tasks[to], tasks[index]];
      return { ...d, tasks };
    });

  const save = async () => {
    if (inFlight.current) return;
    const v = validate(draft);
    if (!v.ok) {
      setProblems(v.problems);
      return;
    }
    setProblems(null);
    setServerMessage(null);
    inFlight.current = true;
    setSending(true);
    try {
      const parsed = hrChecklistTemplateInputSchema.parse(v.body);
      if (template) await hrChecklistsApi.updateTemplate(template.id, parsed);
      else await hrChecklistsApi.createTemplate(parsed);
      toast.success(template ? "Template saved as a new version." : "Template created.");
      await qc.invalidateQueries({ queryKey: ["hr", "checklist-templates"] });
      onClose();
    } catch (err) {
      setServerMessage(checklistServerMessage(err, "Could not save the template. Try again."));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const atMax = draft.tasks.length >= HR_CHECKLIST_TASKS_MAX;
  return (
    <form
      className="grid min-w-0 gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        runInBackground(save());
      }}
    >
      {kinds.length > 1 && !template && (
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-kind`}>Kind of checklist</Label>
          <select id={`${base}-kind`} className={selectClass} value={draft.kind} onChange={(e) => changeKind(e.target.value as HrChecklistKind)}>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {HR_CHECKLIST_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${base}-name`}>Name</Label>
        <Input id={`${base}-name`} value={draft.name} maxLength={HR_CHECKLIST_NAME_MAX + 20} autoComplete="off" onChange={(e) => patch({ name: e.target.value })} />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${base}-desc`}>Description (optional)</Label>
        <Textarea id={`${base}-desc`} rows={2} maxLength={HR_CHECKLIST_DESCRIPTION_MAX + 50} value={draft.description} onChange={(e) => patch({ description: e.target.value })} />
      </div>

      <ol className="grid min-w-0 gap-3" aria-label="Tasks">
        {draft.tasks.map((t, i) => {
          const named = HR_CHECKLIST_NAMED_OWNER_ROLES.includes(t.ownerRole);
          const id = `${base}-t${t.key}`;
          const own = problems?.byTask[t.key] ?? [];
          return (
            <li key={t.key} className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
              <p className="text-sm font-medium">{`Task ${i + 1}`}</p>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor={`${id}-title`}>{`Task ${i + 1} title`}</Label>
                <Input id={`${id}-title`} value={t.title} maxLength={HR_CHECKLIST_TASK_TITLE_MAX + 20} autoComplete="off" onChange={(e) => patchTask(t.key, { title: e.target.value })} />
              </div>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor={`${id}-desc`}>{`Task ${i + 1} description (optional)`}</Label>
                <Textarea id={`${id}-desc`} rows={2} maxLength={HR_CHECKLIST_TASK_DESCRIPTION_MAX + 50} value={t.description} onChange={(e) => patchTask(t.key, { description: e.target.value })} />
              </div>
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor={`${id}-owner`}>{`Task ${i + 1} owner`}</Label>
                  <select
                    id={`${id}-owner`}
                    className={selectClass}
                    value={t.ownerRole}
                    onChange={(e) => {
                      const role = e.target.value as HrChecklistOwnerRole;
                      patchTask(t.key, HR_CHECKLIST_NAMED_OWNER_ROLES.includes(role) ? { ownerRole: role } : { ownerRole: role, ownerUserId: null, ownerName: null });
                    }}
                  >
                    {ownerRolesFor(draft.kind).map((r) => (
                      <option key={r} value={r}>
                        {HR_CHECKLIST_OWNER_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor={`${id}-offset`}>{`Task ${i + 1} days from the join date`}</Label>
                  <Input
                    id={`${id}-offset`}
                    type="number"
                    inputMode="numeric"
                    step={1}
                    min={HR_CHECKLIST_OFFSET_MIN}
                    max={HR_CHECKLIST_OFFSET_MAX}
                    value={t.offsetDays}
                    aria-describedby={`${id}-offset-help`}
                    onChange={(e) => patchTask(t.key, { offsetDays: e.target.value })}
                  />
                  <p id={`${id}-offset-help`} className="text-xs text-muted-foreground">
                    Use a negative number for tasks before the first day.
                  </p>
                </div>
              </div>
              {named && <OwnerPicker id={`${id}-person`} label={`Task ${i + 1} person`} name={t.ownerName} onPick={(p) => patchTask(t.key, p ? { ownerUserId: p.id, ownerName: p.name } : { ownerUserId: null, ownerName: null })} />}
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor={`${id}-doc`}>{`Task ${i + 1} needs a document`}</Label>
                <select id={`${id}-doc`} className={selectClass} value={t.docTypeId} disabled={types.isLoading} onChange={(e) => patchTask(t.key, { docTypeId: e.target.value })}>
                  <option value="">No document needed</option>
                  {typeOptions.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex min-h-[44px] items-center gap-2">
                <Checkbox id={`${id}-req`} checked={t.required} onCheckedChange={(v) => patchTask(t.key, { required: v === true })} />
                <Label htmlFor={`${id}-req`}>{`Task ${i + 1} is required`}</Label>
              </div>
              {own.length > 0 && (
                <ul role="alert" className="grid gap-1 text-sm text-destructive">
                  {own.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" className="min-h-[44px] min-w-[44px]" disabled={i === 0} aria-label={`Move task ${i + 1} up`} onClick={() => move(i, -1)}>
                  Move up
                </Button>
                <Button type="button" variant="outline" className="min-h-[44px] min-w-[44px]" disabled={i === draft.tasks.length - 1} aria-label={`Move task ${i + 1} down`} onClick={() => move(i, 1)}>
                  Move down
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px] min-w-[44px]"
                  disabled={draft.tasks.length <= 1}
                  aria-label={`Remove task ${i + 1}`}
                  onClick={() => removeTask(t.key)}
                >
                  Remove
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="grid gap-1">
        <div>
          <Button type="button" variant="outline" className="min-h-[44px] w-full sm:w-auto" disabled={atMax} onClick={() => setDraft((d) => ({ ...d, tasks: [...d.tasks, blankTask()] }))}>
            Add task
          </Button>
        </div>
        {atMax && <p className="text-xs text-muted-foreground">{`A template can have at most ${HR_CHECKLIST_TASKS_MAX} tasks.`}</p>}
      </div>

      {template && <p className="text-sm text-muted-foreground">{EDIT_CONFIRM}</p>}
      {problems && problems.top.length > 0 && (
        <ul role="alert" className="grid gap-1 text-sm text-destructive">
          {problems.top.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
      {serverMessage && (
        <p role="alert" className="text-sm text-destructive">
          {serverMessage}
        </p>
      )}
      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
          Not yet
        </Button>
        <Button type="submit" className="min-h-[44px]" disabled={sending}>
          {sending ? "Saving..." : "Save template"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Optional: a named person for an HR, IT, Finance or Admin task. Empty puts the task in HR's unassigned list. */
function OwnerPicker({ id, label, name, onPick }: Readonly<{ id: string; label: string; name: string | null; onPick: (p: { id: string; name: string } | null) => void }>) {
  const [search, setSearch] = useState("");
  const term = search.trim();
  const people = useQuery({ queryKey: ["hr", "checklist-templates", "owner-search", term], queryFn: () => hrProfileApi.directory({ search: term }), enabled: term.length >= 2, retry: false });
  const candidates = (people.data?.items ?? []).filter((p) => p.status === "ACTIVE").slice(0, 6);
  const choose = (p: { id: string; name: string }) => {
    onPick({ id: p.id, name: p.name });
    setSearch("");
  };
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {name ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 break-words text-sm">{name}</span>
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => onPick(null)}>
            Clear person
          </Button>
        </div>
      ) : (
        <>
          <Input id={id} type="search" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} aria-describedby={`${id}-help`} />
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            Leave empty to put it in HR's unassigned list.
          </p>
          {people.isError && <p className="text-sm text-destructive">Could not search people. Try again.</p>}
          {people.data && candidates.length === 0 && <p className="text-sm text-muted-foreground">No active people found.</p>}
          {candidates.length > 0 && (
            <ul className="grid min-w-0 gap-1" aria-label="People">
              {candidates.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="focus-ring flex min-h-[44px] w-full min-w-0 items-center rounded-md border border-border px-2 text-left text-sm"
                    onClick={() => choose(p)}
                  >
                    <span className="min-w-0 break-words">{p.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
