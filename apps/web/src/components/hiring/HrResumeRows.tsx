/** The people found in an upload, to be checked before anyone is added; and the files that could not be used. */
import { Pencil, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { HR_RESUME_BATCH_REASON_LABELS, hrCandidateUpdateSchema, type HrCandidateUpdateInput, type HrResumeBatchItem, type HrResumeBatchRead } from "@timesheet/shared";
import { EMPTY_PERSON, personValues, type PersonDraft } from "../../lib/hr-hiring";
import { fieldErrors } from "../../lib/hr-organisation";
import { canAddRow, rowNeeds } from "../../lib/hr-resume-uploader";
import { HrSheetForm } from "../people/hr-org-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { HrPersonFields } from "./HrPersonFields";

const READ_LABELS: Record<HrResumeBatchRead, string> = { AI: "Read by AI", TEXT: "Read from the text", NAME: "Name from the file name", EDITED: "Checked by you" };

const nameOf = (item: HrResumeBatchItem) => item.details?.name || item.fileName;

function RowBadges({ item }: Readonly<{ item: HrResumeBatchItem }>) {
  const needs = rowNeeds(item);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {needs && <Badge variant="warning">{needs}</Badge>}
      {item.alreadyApplied && <Badge variant="warning">Already applied for this job</Badge>}
      {item.sameAs !== null && <Badge variant="warning">{`Same person or file as row ${item.sameAs}`}</Badge>}
      {item.known && !item.alreadyApplied && <Badge variant="info">Already a candidate</Badge>}
      {item.read && <Badge variant="muted">{READ_LABELS[item.read]}</Badge>}
    </div>
  );
}

function IconAction({ label, icon, disabled, onClick }: Readonly<{ label: string; icon: ReactNode; disabled: boolean; onClick: () => void }>) {
  return (
    <Button type="button" variant="ghost" size="icon" className="h-[44px] w-[44px]" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      {icon}
    </Button>
  );
}

interface RowActions {
  busy: boolean;
  onEdit: (item: HrResumeBatchItem) => void;
  onRemove: (item: HrResumeBatchItem) => void;
}

function ReadyRow({ item, ticked, problem, onTick, busy, onEdit, onRemove }: Readonly<RowActions & { item: HrResumeBatchItem; ticked: boolean; problem?: string; onTick: (on: boolean) => void }>) {
  const d = item.details;
  const work = [d?.currentTitle, d?.currentCompany, d?.location].filter(Boolean).join(", ");
  const name = nameOf(item);
  return (
    <li className="grid min-w-0 grid-cols-[44px_minmax(0,1fr)_auto] items-start gap-x-1 gap-y-1 border-t border-border py-2 first:border-t-0 lg:grid-cols-[44px_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-center">
      <label className="grid h-[44px] w-[44px] cursor-pointer place-items-center">
        <Checkbox checked={ticked} disabled={busy || !canAddRow(item)} aria-label={`Add ${name}`} onCheckedChange={(v) => onTick(v === true)} />
      </label>
      <div className="min-w-0 py-1 text-xs text-muted-foreground">
        <p className="break-words text-sm font-medium text-foreground">
          <span className="mr-1.5 tabular-nums text-muted-foreground">{`${item.position}.`}</span>
          {name}
        </p>
        {d?.email && <p className="break-words">{d.email}</p>}
        {d?.phone && <p className="whitespace-nowrap">{d.phone}</p>}
        {!d?.email && !d?.phone && <p>No email or phone found</p>}
        {work && <p className="break-words">{work}</p>}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      </div>
      <div className="col-start-2 row-start-2 grid min-w-0 gap-1 lg:col-start-3 lg:row-start-1">
        <RowBadges item={item} />
        <p className="break-all text-xs text-muted-foreground">{item.fileName}</p>
      </div>
      <div className="col-start-3 row-start-1 flex lg:col-start-4">
        <IconAction label={`Edit ${name}`} icon={<Pencil className="h-4 w-4" aria-hidden="true" />} disabled={busy} onClick={() => onEdit(item)} />
        <IconAction label={`Remove ${name}`} icon={<X className="h-4 w-4" aria-hidden="true" />} disabled={busy} onClick={() => onRemove(item)} />
      </div>
    </li>
  );
}

export function HrResumeReadyRows({
  items,
  ticked,
  problems,
  onTick,
  onTickAll,
  ...actions
}: Readonly<RowActions & { items: HrResumeBatchItem[]; ticked: ReadonlySet<string>; problems: Readonly<Record<string, string>>; onTick: (id: string, on: boolean) => void; onTickAll: (on: boolean) => void }>) {
  const able = items.filter(canAddRow);
  const all = able.length > 0 && able.every((i) => ticked.has(i.id));
  return (
    <div className="min-w-0">
      <div className="flex min-h-[44px] items-center gap-1">
        <label className="grid h-[44px] w-[44px] cursor-pointer place-items-center">
          <Checkbox checked={all} disabled={actions.busy || able.length === 0} aria-label="Choose everyone who can be added" onCheckedChange={(v) => onTickAll(v === true)} />
        </label>
        <p className="text-sm text-muted-foreground" aria-live="polite">{`${ticked.size} of ${items.length} chosen`}</p>
      </div>
      <ul className="min-w-0 border-t border-border">
        {items.map((item) => <ReadyRow key={item.id} item={item} ticked={ticked.has(item.id)} problem={problems[item.id]} onTick={(on) => onTick(item.id, on)} {...actions} />)}
      </ul>
    </div>
  );
}

export function HrResumeRefusedRows({ items, busy, onRemove }: Readonly<{ items: HrResumeBatchItem[]; busy: boolean; onRemove: (item: HrResumeBatchItem) => void }>) {
  return (
    <ul className="grid min-w-0 gap-1">
      {items.map((item) => (
        <li key={item.id} className="flex min-w-0 items-center gap-2 border-t border-border first:border-t-0">
          <div className="min-w-0 flex-1 py-1.5">
            <p className="break-all text-sm">{item.fileName}</p>
            <p className="text-xs text-muted-foreground">{item.reason ? HR_RESUME_BATCH_REASON_LABELS[item.reason] : ""}</p>
          </div>
          <IconAction label={`Remove ${item.fileName}`} icon={<X className="h-4 w-4" aria-hidden="true" />} disabled={busy} onClick={() => onRemove(item)} />
        </li>
      ))}
    </ul>
  );
}

const draftOf = (item: HrResumeBatchItem): PersonDraft => {
  const d = item.details;
  if (!d) return EMPTY_PERSON;
  return { ...d, experienceYears: String(d.experienceYears ?? ""), noticeDays: String(d.noticeDays ?? "") };
};

export function HrResumeRowSheet({ item, saving, problem, onSave, onClose }: Readonly<{ item: HrResumeBatchItem; saving: boolean; problem: string | null; onSave: (input: HrCandidateUpdateInput) => void; onClose: () => void }>) {
  const [d, setD] = useState(() => draftOf(item));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = () => {
    const parsed = hrCandidateUpdateSchema.safeParse(personValues(d));
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (parsed.success) onSave(parsed.data);
  };
  return (
    <HrSheetForm title="Check details" description={item.fileName} onClose={onClose} onSubmit={submit} saving={saving} problem={problem}>
      <HrPersonFields value={d} errors={errors} onChange={(patch) => setD((now) => ({ ...now, ...patch }))} />
    </HrSheetForm>
  );
}
