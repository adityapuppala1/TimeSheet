/**
 * WHAT: "New ticket" as a page of its own in the phone design: the words first, then the files, then what is suggested, each with a change.
 * The draft and every rule live in the dialog of pages/Tickets.tsx, which hands them in, so nothing typed is lost when the phone is turned.
 */
import { ticketPriorities, type TicketPriority } from "@timesheet/shared";
import { ChevronLeft, Copy, Flag, FolderKanban, Layers, Loader2, Sparkles, Tag, Timer, UserRound } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { AIDuplicateMatch, AITriageSuggestion } from "../../../services/api";
import { AiRefinePanel, AiRefineTrigger, type useAiRefine } from "../../AiRefine";
import { AiStrands } from "../../ui/ai-strands";
import { Button } from "../../ui/button";
import { FileDropzone } from "../../ui/file-dropzone";
import { Label } from "../../ui/label";
import { RichTextEditor } from "../../ui/rich-text-editor";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../../ui/sheet";
import { Textarea } from "../../ui/textarea";
import { Note, PhoneFoot, PhoneList, PhoneSection } from "../kit";
import { PickSheet, type PickOption } from "./PickSheet";
import { PRIORITY_WORD, typeWord } from "./words";
import "./ticket.css";

export interface TicketDraft {
  projectId: string;
  moduleId: string;
  type: string;
  title: string;
  description: string;
  priority: TicketPriority;
  assigneeId: string;
  sprintId: string;
}

interface Named {
  id: string;
  name: string;
}

export interface NewTicketView {
  open: boolean;
  draft: TicketDraft;
  set: (patch: Partial<TicketDraft>) => void;
  projects: Array<Named & { modules?: Named[] }>;
  members: Array<{ userId: string; user: { name: string } }>;
  sprints: Named[];
  types: Named[];
  files: File[];
  setFiles: (files: File[]) => void;
  suggestedPeople: { userId: string; name: string; openTicketCount: number; resolvedHereCount: number }[];
  narrative?: string | null;
  refineTitle: ReturnType<typeof useAiRefine>;
  refineDescription: ReturnType<typeof useAiRefine>;
  assist: { run: () => void; pending: boolean };
  suggestion: AITriageSuggestion | null;
  accept: () => void;
  dismiss: () => void;
  autoApplied: number | null;
  duplicates: AIDuplicateMatch[];
  canCreate: boolean;
  creating: boolean;
  create: () => void;
  discard: () => void;
  close: () => void;
}

type Field = "project" | "module" | "type" | "priority" | "assignee" | "sprint";

interface Choice {
  field: Field;
  label: string;
  icon: typeof Tag;
  value: string;
  options: PickOption[];
  text: string;
  patch: (value: string) => Partial<TicketDraft>;
}

const named = (rows: Named[]) => rows.map((r) => ({ value: r.id, label: r.name }));
const nameOf = (options: PickOption[], value: string, none: string) => options.find((o) => o.value === value)?.label ?? none;

function choices(view: NewTicketView): Choice[] {
  const { draft } = view;
  const project = view.projects.find((p) => p.id === draft.projectId);
  const make = (field: Field, label: string, icon: typeof Tag, value: string, options: PickOption[], none: string, patch: Choice["patch"]): Choice => ({ field, label, icon, value, options, text: nameOf(options, value, none), patch });
  const list = [
    make("project", "Project", FolderKanban, draft.projectId, named(view.projects), "Choose a project", (v) => ({ projectId: v, moduleId: "", assigneeId: "", sprintId: "" })),
    make("type", "Type", Tag, draft.type, view.types.map((t) => ({ value: t.name, label: typeWord(t.name) })), typeWord(draft.type), (v) => ({ type: v })),
    make("priority", "Priority", Flag, draft.priority, ticketPriorities.map((p) => ({ value: p, label: PRIORITY_WORD[p] })), "Medium", (v) => ({ priority: v as TicketPriority }))
  ];
  if (!project) return list;
  list.push(make("assignee", "Assignee", UserRound, draft.assigneeId, [{ value: "", label: "Unassigned" }, ...view.members.map((m) => ({ value: m.userId, label: m.user.name }))], "Unassigned", (v) => ({ assigneeId: v })));
  if (project.modules?.length) {
    list.push(make("module", "Module", Layers, draft.moduleId, [{ value: "", label: "No module" }, ...named(project.modules)], "No module", (v) => ({ moduleId: v })));
  }
  if (view.sprints.length) {
    list.push(make("sprint", "Sprint", Timer, draft.sprintId, [{ value: "", label: "Not in a sprint" }, ...named(view.sprints)], "Not in a sprint", (v) => ({ sprintId: v })));
  }
  return list;
}

function Suggested({ view }: Readonly<{ view: NewTicketView }>) {
  const [open, setOpen] = useState<Field | null>(null);
  const all = choices(view);
  const picking = all.find((c) => c.field === open);
  return (
    <PhoneSection title="Details">
      <PhoneList>
        {all.map((c) => (
          <li key={c.field} className="phone-item">
            <span className="phone-tile" data-tone={c.field === "priority" ? "warn" : "main"}><c.icon aria-hidden="true" /></span>
            <span className="min-w-0 flex-1">
              <span className="phone-item-title">{c.text}</span>
              <span className="phone-item-text">{c.label}</span>
            </span>
            <button type="button" className="ptk-change focus-ring" aria-label={`Change ${c.label.toLowerCase()}`} onClick={() => setOpen(c.field)}>Change</button>
          </li>
        ))}
      </PhoneList>
      <PickSheet open={Boolean(picking)} title={picking?.label ?? ""} value={picking?.value ?? ""} options={picking?.options ?? []} onPick={(v) => picking && view.set(picking.patch(v))} onClose={() => setOpen(null)} />
    </PhoneSection>
  );
}

function People({ view }: Readonly<{ view: NewTicketView }>) {
  if (view.draft.assigneeId || !view.suggestedPeople.length) return null;
  return (
    <PhoneSection title="Who could take it">
      <PhoneList>
        {view.suggestedPeople.map((s) => (
          <li key={s.userId} className="phone-item">
            <span className="min-w-0 flex-1">
              <span className="phone-item-title">{s.name}</span>
              <span className="phone-item-text">{s.openTicketCount} open, {s.resolvedHereCount} resolved here</span>
            </span>
            <button type="button" className="ptk-change focus-ring" aria-label={`Assign to ${s.name}`} onClick={() => view.set({ assigneeId: s.userId })}>Assign</button>
          </li>
        ))}
      </PhoneList>
      {view.narrative && <p className="ptk-hint">{view.narrative}</p>}
    </PhoneSection>
  );
}

function Assist({ view }: Readonly<{ view: NewTicketView }>): ReactNode {
  const { suggestion } = view;
  const ready = Boolean(view.draft.projectId) && view.draft.title.trim().length >= 3 && !view.assist.pending;
  const modules = view.projects.find((p) => p.id === view.draft.projectId)?.modules;
  const suggestedModule = modules?.find((m) => m.id === suggestion?.moduleId)?.name;
  return (
    <div className="phone-section grid gap-3" aria-live="polite">
      <Button type="button" variant="outline" className="h-11" disabled={!ready} onClick={view.assist.run}>
        <Sparkles aria-hidden="true" />AI assist
      </Button>
      {view.assist.pending && <AiStrands label="Reading the title and description…" />}
      {suggestion && (
        <div className="phone-card grid gap-2">
          <p className="font-semibold">Suggested: {suggestion.type}, {suggestion.priority.toLowerCase()} priority, {Math.round(suggestion.confidence * 100)}% sure</p>
          {suggestedModule && <p>Module: {suggestedModule}</p>}
          <p className="text-muted-foreground">{suggestion.reasoning}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="h-11" onClick={view.accept}>Accept</Button>
            <Button type="button" variant="ghost" className="h-11" onClick={view.dismiss}>Dismiss</Button>
          </div>
        </div>
      )}
      {view.autoApplied !== null && <Note icon={Sparkles}>Type and priority set by AI ({Math.round(view.autoApplied * 100)}% sure). Change them if wrong.</Note>}
      {view.duplicates.map((m) => (
        <Note key={m.ticketId} tone="info" icon={Copy} action={<a className="focus-ring" href={`/app/tickets?open=${m.ticketId}`} target="_blank" rel="noreferrer">View</a>}>
          Similar: <strong>{m.key}</strong>, {Math.round(m.likelihood * 100)}% likely. {m.reasoning}
        </Note>
      ))}
    </div>
  );
}

export function PhoneNewTicket(view: Readonly<NewTicketView>) {
  const { draft } = view;
  return (
    <Sheet open={view.open} onOpenChange={(open) => !open && view.close()}>
      <SheetContent className="ptk ptk-page">
        <div className="ptk-bar">
          <button type="button" className="ptk-icon focus-ring" aria-label="Back, keeping what you typed" onClick={view.close}>
            <ChevronLeft aria-hidden="true" />
          </button>
          <SheetTitle className="min-w-0 flex-1 text-[17px]">New ticket</SheetTitle>
          <button type="button" className="ptk-change focus-ring" onClick={view.discard}>Discard</button>
        </div>
        <SheetDescription className="sr-only">Raise a bug, task, or improvement against a project.</SheetDescription>
        <div className="ptk-body">
          <div className="grid gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="ptk-title">What is wrong?</Label>
              <AiRefineTrigger state={view.refineTitle} />
            </div>
            <Textarea id="ptk-title" rows={2} value={draft.title} onChange={(e) => view.set({ title: e.target.value.replace(/\n/g, " ") })} placeholder="Short, specific summary" />
            <AiRefinePanel state={view.refineTitle} />
          </div>
          <div className="grid gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label>Description <span className="text-muted-foreground">(optional)</span></Label>
              <AiRefineTrigger state={view.refineDescription} />
            </div>
            <RichTextEditor value={draft.description} onChange={(description) => view.set({ description })} placeholder="Steps to reproduce, what you expected" minHeight="min-h-28" maxHeight="max-h-64" ariaLabel="Ticket description" />
            <AiRefinePanel state={view.refineDescription} />
          </div>
          <FileDropzone files={view.files} onChange={view.setFiles} maxFiles={8} maxSizeMb={25} hint="Photos, screenshots, logs. Attached when the ticket is created." />
          <Suggested view={view} />
          <People view={view} />
          <Assist view={view} />
        </div>
        <PhoneFoot>
          <Button onClick={view.create} disabled={!view.canCreate}>
            {view.creating && <Loader2 aria-hidden="true" className="animate-spin" />}
            Create ticket
          </Button>
        </PhoneFoot>
      </SheetContent>
    </Sheet>
  );
}
