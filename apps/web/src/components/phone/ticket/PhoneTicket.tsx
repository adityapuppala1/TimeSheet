/**
 * WHAT: a ticket as a page of its own in the phone design. Data, rules and changes are those of the desktop sheet (pages/Tickets.tsx),
 * which hands them in; the parts under each heading are the sheet's own panels.
 */
import { permissions, type TicketStatus } from "@timesheet/shared";
import type { UseQueryResult } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, ChevronLeft, Clock, Eye, EyeOff, MessageSquare, ShieldCheck, UserRound, X } from "lucide-react";
import { useRef, useState } from "react";
import {
  ActivityPanel,
  AttachmentsPanel,
  BranchesPanel,
  ChecklistPanel,
  CommentsPanel,
  LineagePanel,
  LinksPanel,
  RelatedDocumentsPanel,
  SecurityPanel,
  TimeLoggedPanel,
  formatDate,
  ticketErrorHint,
  ticketErrorTitle
} from "../../../pages/Tickets";
import { GoodNews } from "../objects/GoodNews";
import { safeHtml } from "../../../lib/safe-html";
import type { TicketDetail, TicketLabelRow } from "../../../services/api";
import { useAuthStore } from "../../../store/auth";
import { IfModule } from "../../access/IfModule";
import { useModuleAllowed } from "../../../lib/module-access";
import { ProofingPanel } from "../../ProofingPanel";
import { TicketApprovalsPanel } from "../../TicketApprovalsPanel";
import { TicketCustomFields } from "../../TicketCustomFields";
import { TicketPlanningPanel } from "../../TicketPlanningPanel";
import { TicketSprintFields } from "../../TicketSprintFields";
import { Button } from "../../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../../ui/sheet";
import { Skeleton } from "../../ui/skeleton";
import { PhoneFoot, PhoneList, Pill } from "../kit";
import { Face } from "./Face";
import { Fold } from "./Fold";
import { ConfirmClose } from "./ConfirmClose";
import type { TicketDrafts } from "./drafts";
import { PickSheet } from "./PickSheet";
import { dueWord, PRIORITY_TONE, PRIORITY_WORD, STATUS_WORD, statusTone, typeWord } from "./words";
import "./ticket.css";

export interface TicketView {
  ticketId: string | null;
  detail: UseQueryResult<TicketDetail>;
  members: Array<{ userId: string; user: { name: string } }>;
  allLabels: TicketLabelRow["label"][];
  features: { planning: boolean; approvals: boolean; proofing: boolean };
  canWork: boolean;
  canAssign: boolean;
  allowedNext: TicketStatus[];
  isWatching: boolean;
  busy: { status: boolean; assign: boolean; watch: boolean; collaborator: boolean };
  drafts: TicketDrafts;
  onStatus: (status: TicketStatus) => void;
  onAssign: (assigneeId: string | null) => void;
  onWatch: () => void;
  onAddCollaborator: (userId: string) => void;
  onRemoveCollaborator: (userId: string) => void;
  onAddLabel: (labelId: string) => void;
  onRemoveLabel: (labelId: string) => void;
  onChanged: () => void;
  onOpenTicket: (id: string) => void;
  onClose: () => void;
}

export function PhoneTicket(view: Readonly<TicketView>) {
  const { detail, onClose } = view;
  const ticket = detail.data;
  return (
    <Sheet open={Boolean(view.ticketId)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className="ptk ptk-page"
        // Not the first button, but the page itself: the focus must not stay behind the sheet.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}
      >
        {ticket && <GoodNews kind="ticket" items={[{ id: ticket.id, done: ticket.status === "CLOSED" }]} />}
        <div className="ptk-bar">
          <button type="button" className="ptk-icon focus-ring" aria-label="Back to the list" onClick={onClose}>
            <ChevronLeft aria-hidden="true" />
          </button>
          <p className="min-w-0 flex-1">
            <span className="phone-item-title">{ticket?.key ?? "Ticket"}</span>
            {ticket && <span className="phone-item-text">{ticket.project.name}{ticket.module ? `, ${ticket.module.name}` : ""}</span>}
          </p>
          {ticket && (
            <button type="button" className="ptk-icon focus-ring" aria-pressed={view.isWatching} aria-label={view.isWatching ? "Stop watching" : "Watch"} disabled={view.busy.watch} onClick={view.onWatch}>
              {view.isWatching ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
            </button>
          )}
        </div>
        {!ticket && <SheetTitle className="sr-only">{detail.isLoading ? "Loading ticket" : "Ticket details"}</SheetTitle>}
        <SheetDescription className="sr-only">Full details for this ticket.</SheetDescription>
        {detail.isLoading && (
          <div className="ptk-body" aria-busy="true">
            <Skeleton className="h-8 w-3/4" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        )}
        {!detail.isLoading && detail.isError && (
          <div className="ptk-body" role="alert">
            <div className="phone-card grid gap-2">
              <p className="flex items-center gap-2 font-semibold"><AlertTriangle aria-hidden="true" className="size-4 shrink-0 text-warning" />{ticketErrorTitle(detail.error)}</p>
              <p className="text-muted-foreground">{ticketErrorHint(detail.error)}</p>
              <Button variant="outline" onClick={() => detail.refetch()}>Retry</Button>
              <Button variant="ghost" onClick={onClose}>Close</Button>
            </div>
          </div>
        )}
        {ticket && <Body key={ticket.id} view={view} ticket={ticket} />}
      </SheetContent>
    </Sheet>
  );
}

function Heading({ ticket }: Readonly<{ ticket: TicketDetail }>) {
  const due = dueWord(ticket);
  return (
    <>
      <SheetTitle className="ptk-title">{ticket.title}</SheetTitle>
      <div className="flex flex-wrap gap-1.5">
        <Pill tone={PRIORITY_TONE[ticket.priority]}>{PRIORITY_WORD[ticket.priority]}</Pill>
        <Pill tone={statusTone(ticket.status)}>{STATUS_WORD[ticket.status]}</Pill>
        <Pill>{typeWord(ticket.type)}</Pill>
        {due && <Pill tone={due.tone} icon={Clock}>{due.text}</Pill>}
        {ticket.identityVerified && <Pill tone="good" icon={ShieldCheck}>Identity verified</Pill>}
      </div>
    </>
  );
}

/** A row that says one thing, with a way to change it when the person may. */
function Fact({ label, value, onChange, mark }: Readonly<{ label: string; value: string; onChange?: () => void; mark?: React.ReactNode }>) {
  return (
    <li className="phone-item">
      {mark}
      <span className="min-w-0 flex-1">
        <span className="phone-item-text">{label}</span>
        <span className="phone-item-title">{value}</span>
      </span>
      {onChange && (
        <button type="button" className="ptk-change focus-ring" aria-label={`Change ${label.toLowerCase()}`} onClick={onChange}>Change</button>
      )}
    </li>
  );
}

function Facts({ view, ticket }: Readonly<{ view: TicketView; ticket: TicketDetail }>) {
  const [pick, setPick] = useState<"status" | "assignee" | null>(null);
  const total = ticket.timesheets.reduce((sum, t) => sum + Number(t.totalHours ?? 0), 0);
  const assignee = ticket.assignee;
  return (
    <>
      <PhoneList label="Details">
        <Fact label="Status" value={STATUS_WORD[ticket.status]} onChange={view.canWork && !view.busy.status && view.allowedNext.length ? () => setPick("status") : undefined} />
        <Fact
          label="Assignee"
          value={assignee?.name ?? "Unassigned"}
          mark={assignee ? <Face name={assignee.name} url={assignee.avatarUrl} /> : <span className="phone-tile" data-tone="plain"><UserRound aria-hidden="true" /></span>}
          onChange={view.canAssign && !view.busy.assign ? () => setPick("assignee") : undefined}
        />
        <Fact label="Reporter" value={ticket.reporter.name} />
        <Fact label="Due" value={formatDate(ticket.dueAt)} />
        <Fact label="Time logged" value={`${total.toFixed(2)}h`} />
      </PhoneList>
      {!view.canWork && <p className="ptk-hint">Only this ticket&apos;s reporter, its assignee, its collaborators, or their manager can move it.</p>}
      <PickSheet
        open={pick === "status"}
        title="Move to"
        value={ticket.status}
        options={[ticket.status, ...view.allowedNext].map((s) => ({ value: s, label: STATUS_WORD[s], note: s === ticket.status ? "Now" : undefined }))}
        onPick={(s) => view.onStatus(s as TicketStatus)}
        onClose={() => setPick(null)}
      />
      <PickSheet
        open={pick === "assignee"}
        title="Assignee"
        value={assignee?.id ?? "unassigned"}
        options={[{ value: "unassigned", label: "Unassigned" }, ...view.members.map((m) => ({ value: m.userId, label: m.user.name }))]}
        onPick={(id) => view.onAssign(id === "unassigned" ? null : id)}
        onClose={() => setPick(null)}
      />
    </>
  );
}

function Steps({ view, ticket }: Readonly<{ view: TicketView; ticket: TicketDetail }>) {
  const [edit, setEdit] = useState(false);
  const items = ticket.checklistItems;
  const done = items.filter((i) => i.done).length;
  return (
    <section className="phone-section ptk-steps" data-edit={edit ? "" : undefined}>
      <div className="phone-section-head">
        <h3>{items.length ? `Steps, ${done} of ${items.length}` : "Steps"}</h3>
        {items.length > 0 && (
          <button type="button" className="phone-more focus-ring" aria-pressed={edit} onClick={() => setEdit(!edit)}>{edit ? "Done" : "Edit"}</button>
        )}
      </div>
      <div className="ptk-panel">
        <ChecklistPanel ticketId={ticket.id} items={items} onChanged={view.onChanged} drafts={view.drafts} />
      </div>
    </section>
  );
}

function Chip({ name, onRemove, dot, busy }: Readonly<{ name: string; onRemove?: () => void; dot?: string; busy?: boolean }>) {
  return (
    <span className="ptk-chip">
      {dot && <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: dot }} />}
      <span className="min-w-0 wrap-anywhere">{name}</span>
      {onRemove && (
        <button type="button" className="focus-ring disabled:opacity-50" aria-label={`Remove ${name}`} disabled={busy} onClick={onRemove}>
          <X aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

function Adder({ label, options, onPick }: Readonly<{ label: string; options: { id: string; name: string }[]; onPick: (id: string) => void }>) {
  if (!options.length) return null;
  return (
    <Select value="" onValueChange={onPick}>
      <SelectTrigger aria-label={label} className="h-11 w-full"><SelectValue placeholder={label} /></SelectTrigger>
      <SelectContent>{options.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
    </Select>
  );
}

function People({ view, ticket }: Readonly<{ view: TicketView; ticket: TicketDetail }>) {
  const user = useAuthStore((s) => s.user);
  const taken = new Set([ticket.assignee?.id, ticket.reporter.id, ...ticket.collaborators.map((c) => c.userId)]);
  return (
    <div className="grid gap-3">
      <h4>Collaborators (can work on this ticket)</h4>
      <div className="flex flex-wrap gap-2">
        {ticket.collaborators.map((c) => (
          <Chip key={c.id} name={c.user.name} busy={view.busy.collaborator} onRemove={view.canAssign || c.userId === user?.id ? () => view.onRemoveCollaborator(c.userId) : undefined} />
        ))}
        {ticket.collaborators.length === 0 && <span className="text-muted-foreground">No collaborators</span>}
      </div>
      {view.canAssign && (
        <Adder label="Add collaborator" options={view.members.filter((m) => !taken.has(m.userId)).map((m) => ({ id: m.userId, name: m.user.name }))} onPick={view.onAddCollaborator} />
      )}
      <h4>Watchers</h4>
      <p className="text-muted-foreground">{ticket.watchers.map((w) => w.user.name).join(", ") || "No watchers yet"}</p>
    </div>
  );
}

function Labels({ view, ticket }: Readonly<{ view: TicketView; ticket: TicketDetail }>) {
  const free = view.allLabels.filter((l) => !ticket.labels.some((tl) => tl.labelId === l.id));
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2">
        {ticket.labels.map((tl) => <Chip key={tl.id} name={tl.label.name} dot={tl.label.color ?? "#94A3B8"} onRemove={() => view.onRemoveLabel(tl.labelId)} />)}
        {ticket.labels.length === 0 && <span className="text-muted-foreground">{view.allLabels.length ? "No labels" : "No labels created yet. Add some in Workspace Settings."}</span>}
      </div>
      <Adder label="Add label" options={free} onPick={view.onAddLabel} />
    </div>
  );
}

/** What is looked at now and then: each folded, and read only when it is opened. */
function More({ view, ticket }: Readonly<{ view: TicketView; ticket: TicketDetail }>) {
  const user = useAuthStore((s) => s.user);
  const documentsShown = useModuleAllowed("planning.requirements") ? ticket.documents.length : 0;
  const canManage = Boolean(user?.permissions.includes(permissions.TICKETS_MANAGE));
  return (
    <div className="phone-section">
      <h3 className="sr-only">More about this ticket</h3>
      <div className="ptk-folds">
        <Fold title="Files" count={ticket.attachments.length} open={ticket.attachments.length > 0}>
          <AttachmentsPanel ticketId={ticket.id} attachments={ticket.attachments} currentUserId={user?.id} canManage={canManage} onChanged={view.onChanged} drafts={view.drafts} />
        </Fold>
        <Fold title="People" count={ticket.collaborators.length}><People view={view} ticket={ticket} /></Fold>
        <Fold title="Labels" count={ticket.labels.length}><Labels view={view} ticket={ticket} /></Fold>
        <Fold title="Sprint and fields">
          <div className="grid gap-4">
            <IfModule module="planning.sprints"><TicketSprintFields ticketId={ticket.id} projectId={ticket.project.id} sprintId={ticket.sprintId} storyPoints={ticket.storyPoints} canEdit={view.canWork} /></IfModule>
            <TicketCustomFields ticketId={ticket.id} ticketType={ticket.type} canEdit={view.canWork} drafts={view.drafts} />
          </div>
        </Fold>
        <Fold title="Linked" count={ticket.links.length + documentsShown} open={Boolean(view.drafts.values.link.targetKey || view.drafts.values.document)}>
          <LinksPanel ticketId={ticket.id} links={ticket.links} onChanged={view.onChanged} onOpenTicket={view.onOpenTicket} drafts={view.drafts} />
          <RelatedDocumentsPanel ticketId={ticket.id} documents={ticket.documents} onChanged={view.onChanged} drafts={view.drafts} />
        </Fold>
        <Fold title="Time logged" count={ticket.timesheets.length}><TimeLoggedPanel timesheets={ticket.timesheets} /></Fold>
        {view.features.planning && <Fold title="Plan"><TicketPlanningPanel ticket={ticket} /></Fold>}
        {view.features.approvals && <Fold title="Approvals"><IfModule module="tickets.signoffs"><TicketApprovalsPanel ticketId={ticket.id} /></IfModule></Fold>}
        {view.features.proofing && <Fold title="Proofing"><IfModule module="tickets.proofing"><ProofingPanel attachments={ticket.attachments} /></IfModule></Fold>}
        <Fold title="Development" count={ticket.branches.length} open={Boolean(view.drafts.values.branch.repository || view.drafts.values.branch.branch)}><BranchesPanel ticketId={ticket.id} branches={ticket.branches} onChanged={view.onChanged} drafts={view.drafts} /></Fold>
        <Fold title="Security"><SecurityPanel ticketId={ticket.id} /></Fold>
        <Fold title="Lineage"><LineagePanel ticketId={ticket.id} /></Fold>
        <Fold title="Activity"><ActivityPanel ticketId={ticket.id} /></Fold>
      </div>
    </div>
  );
}

function mainWord(next: TicketStatus): string {
  if (next === "REOPENED") return "Reopen";
  return next === "CLOSED" ? "Close ticket" : `Move to ${STATUS_WORD[next].toLowerCase()}`;
}

function Body({ view, ticket }: Readonly<{ view: TicketView; ticket: TicketDetail }>) {
  const comments = useRef<HTMLElement>(null);
  const next = view.canWork ? view.allowedNext[0] : undefined;
  const [closing, setClosing] = useState(false);
  const toComments = () => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    comments.current?.scrollIntoView({ behavior: still ? "auto" : "smooth" });
    comments.current?.querySelector<HTMLElement>("[contenteditable=true]")?.focus({ preventScroll: true });
  };
  return (
    <>
      <div className="ptk-body">
        <Heading ticket={ticket} />
        {ticket.description && <div className="ptk-text prose-sm" dangerouslySetInnerHTML={safeHtml(ticket.description)} />}
        <Facts view={view} ticket={ticket} />
        <Steps view={view} ticket={ticket} />
        <section className="phone-section ptk-panel" ref={comments}>
          <div className="phone-section-head">
            <h3>{ticket.comments.length ? `Comments, ${ticket.comments.length}` : "Comments"}</h3>
          </div>
          <CommentsPanel ticketId={ticket.id} projectId={ticket.project.id} comments={ticket.comments} onPosted={view.onChanged} drafts={view.drafts} />
        </section>
        <More view={view} ticket={ticket} />
      </div>
      <PhoneFoot>
        <Button variant="outline" className="ptk-foot-small" aria-label="Write a comment" onClick={toComments}>
          <MessageSquare aria-hidden="true" />
          {!next && "Comment"}
        </Button>
        {/* Not everybody may bring a closed ticket back, so one tap is not enough to close it. */}
        {next && (
          <Button disabled={view.busy.status} onClick={() => (next === "CLOSED" ? setClosing(true) : view.onStatus(next))}>
            <ArrowRight aria-hidden="true" />
            {mainWord(next)}
          </Button>
        )}
      </PhoneFoot>
      <ConfirmClose open={closing} ticketKey={ticket.key} onClose={() => setClosing(false)} onConfirm={() => view.onStatus("CLOSED")} />
    </>
  );
}
