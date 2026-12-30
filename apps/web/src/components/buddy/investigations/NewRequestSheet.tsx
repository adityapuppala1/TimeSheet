/** WHAT: a new request, in two steps: what to read, then the same in words before it is sent. After sending only "sent" is said. */
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Clock, Info, Plus, Send, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { BUDDY_INVESTIGATION_LIMITS, BUDDY_INVESTIGATIONS_APPROVERS_HINT, buddyInvestigationSchema, permissions, type BuddyInvestigationInput } from "@timesheet/shared";
import { sayError } from "../../../lib/buddy/errors";
import { dayRange, INVESTIGATIONS_KEY, namesText } from "../../../lib/buddy/investigations";
import { localDateKey } from "../../../lib/local-date";
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { buddyInvestigationsApi as api } from "../../../services/buddy-investigations-api";
import { useAuthStore } from "../../../store/auth";
import { useBuddyStatus } from "../../../lib/buddy-shell";
import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Textarea } from "../../ui/textarea";
import { toast } from "../../ui/toaster";
import { useCloseGuard } from "../../salary/use-close-guard";
import { chosenName, PersonSelect, type Chosen } from "./PersonSelect";

const L = BUDDY_INVESTIGATION_LIMITS;

interface ChatDraft {
  key: number;
  kind: "DIRECT" | "GROUP";
  first: Chosen | null;
  second: Chosen | null;
  group: string;
  member: Chosen | null;
}
const blank = (key: number): ChatDraft => ({ key, kind: "DIRECT", first: null, second: null, group: "", member: null });

interface Draft {
  title: string;
  reason: string;
  chats: ChatDraft[];
  from: string;
  to: string;
  days: number;
}

const inputOf = (d: Draft): BuddyInvestigationInput => ({
  title: d.title,
  reason: d.reason,
  chats: d.chats.map((c) => (c.kind === "DIRECT" ? { kind: "DIRECT", personIds: [c.first?.id ?? "", c.second?.id ?? ""] } : { kind: "GROUP", name: c.group, personId: c.member?.id ?? "" })),
  from: d.from,
  to: d.to,
  days: d.days
});

/** One sentence for each field: "title", "chats.0.first", "from" and so on. */
function errorsOf(d: Draft, today: string): Record<string, string> {
  const errors: Record<string, string> = {};
  const parsed = buddyInvestigationSchema.safeParse(inputOf(d));
  for (const issue of parsed.success ? [] : parsed.error.issues) {
    // The chats are said field by field below.
    if (issue.path[0] === "chats" && issue.path.length > 1) continue;
    errors[String(issue.path[0] ?? "chats")] ??= issue.message;
  }
  const reason = d.reason.trim().length;
  if (reason < L.reasonMin) errors.reason = `Write at least ${L.reasonMin} characters. You have ${reason}.`;
  d.chats.forEach((c, i) => {
    if (c.kind === "DIRECT") {
      if (!c.first) errors[`chats.${i}.first`] = "Choose a person.";
      if (!c.second) errors[`chats.${i}.second`] = "Choose a person.";
      else if (c.first?.id === c.second.id) errors[`chats.${i}.second`] = "Choose two different people.";
    } else {
      if (!c.group.trim()) errors[`chats.${i}.group`] = "Enter the group's name.";
      if (!c.member) errors[`chats.${i}.member`] = "Choose a person.";
    }
  });
  if (d.to > today) errors.to = "The last day can't be in the future.";
  return errors;
}

function Wrong({ id, text }: Readonly<{ id: string; text?: string }>) {
  if (!text) return null;
  return (
    <p id={id} className="flex items-start gap-1.5 text-sm font-medium text-destructive-ink">
      <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      {text}
    </p>
  );
}

function ChatFields({ chat, index, errors, change, remove }: Readonly<{ chat: ChatDraft; index: number; errors: Record<string, string>; change: (patch: Partial<ChatDraft>) => void; remove?: () => void }>) {
  const id = useId();
  const at = (name: string) => errors[`chats.${index}.${name}`];
  return (
    <fieldset className="grid min-w-0 gap-3 rounded-lg border border-border px-3 pb-3 pt-1">
      <legend className="px-1 text-sm font-bold">Chat {index + 1}</legend>
      <div className="grid grid-cols-2 gap-2">
        {(["DIRECT", "GROUP"] as const).map((kind) => (
          <label key={kind} className={cn("flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-border px-3 text-sm font-semibold has-checked:border-primary has-checked:bg-primary/10 has-focus-visible:outline-2 has-focus-visible:outline-primary")}>
            <input type="radio" name={`${id}-kind`} className="h-4 w-4 accent-primary" checked={chat.kind === kind} onChange={() => change({ kind })} />
            {kind === "DIRECT" ? "Two people" : "A group"}
          </label>
        ))}
      </div>
      {chat.kind === "DIRECT" ? (
        <>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <PersonSelect label="First person" value={chat.first} error={at("first")} onChange={(first) => change({ first })} />
            <PersonSelect label="Second person" value={chat.second} error={at("second")} onChange={(second) => change({ second })} />
          </div>
          <p className="text-xs text-muted-foreground">One of the two may have left the company.</p>
        </>
      ) : (
        <>
          <label className="grid gap-1 text-sm font-semibold">
            Exact group name
            <Input className="h-[44px] font-normal" value={chat.group} maxLength={L.groupNameMax} aria-invalid={at("group") ? true : undefined} aria-describedby={`${id}-name ${id}-nameError`} onChange={(e) => change({ group: e.target.value })} />
          </label>
          <Wrong id={`${id}-nameError`} text={at("group")} />
          <p id={`${id}-name`} className="text-xs text-muted-foreground">Type it as it is written. There is no list to choose from.</p>
          <PersonSelect label="One person who is or was in it" value={chat.member} error={at("member")} onChange={(member) => change({ member })} />
        </>
      )}
      {remove && (
        <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" onClick={remove}>
          <Trash2 aria-hidden="true" /> Remove chat {index + 1}
        </Button>
      )}
    </fieldset>
  );
}

const chatWords = (c: ChatDraft) =>
  c.kind === "GROUP" ? (
    <>
      the group <b>"{c.group.trim()}"</b>, which {c.member && chosenName(c.member)} is or was in
    </>
  ) : (
    <>
      the direct chat of <b>{namesText([c.first, c.second].map((p) => (p ? chosenName(p) : "")))}</b>
    </>
  );

function Check({ draft }: Readonly<{ draft: Draft }>) {
  return (
    <div className="grid min-w-0 gap-3 wrap-anywhere">
      <p>
        You ask to read <b>{draft.chats.length === 1 ? "1 chat" : `${draft.chats.length} chats`}</b>:
      </p>
      <ul className="grid list-disc gap-1 pl-5">
        {draft.chats.map((c) => (
          <li key={c.key}>{chatWords(c)}</li>
        ))}
      </ul>
      <p>
        Only messages from <b>{dayRange(draft.from, draft.to)}</b>.
      </p>
      <p>
        Access starts with the second approval and ends <b>{draft.days === 1 ? "1 day" : `${draft.days} days`}</b> later.
      </p>
      <p>
        <b>Only you</b> can read. Every view is logged. You can't change the request after sending it.
      </p>
      <p>If a chat is not found, you see that only after both approvals.</p>
      <dl className="grid gap-1 border-t border-border pt-3 text-sm">
        <dt className="text-muted-foreground">Title</dt>
        <dd className="mb-2 font-semibold">{draft.title.trim()}</dd>
        <dt className="text-muted-foreground">Reason</dt>
        <dd className="whitespace-pre-wrap">{draft.reason.trim()}</dd>
      </dl>
    </div>
  );
}

const Field = ({ label, hintId, hint, error, children }: Readonly<{ label: string; hintId: string; hint?: string; error?: string; children: ReactNode }>) => (
  <div className="grid min-w-0 gap-1">
    <label className="grid min-w-0 gap-1 text-sm font-semibold">
      {label}
      {children}
    </label>
    <Wrong id={`${hintId}-error`} text={error} />
    {hint && <p id={hintId} className="text-xs text-muted-foreground">{hint}</p>}
  </div>
);

/** `closing`: how the sheet around it is closed. What was typed is asked about first. */
function Form({ onClose, closing }: Readonly<{ onClose: () => void; closing: RefObject<() => void> }>) {
  const meId = useAuthStore((s) => s.user?.id);
  const holds = useAuthStore((s) => Boolean(s.user?.permissions.includes(permissions.HR_CONFIG)));
  const queryClient = useQueryClient();
  const today = localDateKey();
  const [draft, setDraft] = useState<Draft>({ title: "", reason: "", chats: [blank(1)], from: "", to: "", days: L.accessDaysDefault });
  /** Private chat can be on in this workspace. Said of no chat in particular, so it tells nothing about one. */
  const privately = Boolean(useBuddyStatus().data?.privatePossible);
  const [step, setStep] = useState<1 | 2>(1);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const sending = useRef(false);
  const next = useRef(2);
  const top = useRef<HTMLDivElement>(null);
  const guard = useCloseGuard(draft, onClose);
  useEffect(() => {
    closing.current = () => !sending.current && guard.close();
  });
  const errors = tried ? errorsOf(draft, today) : {};
  const count = Object.keys(errors).length;
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const chat = (key: number, patch: Partial<ChatDraft>) => setDraft((d) => ({ ...d, chats: d.chats.map((c) => (c.key === key ? { ...c, ...patch } : c)) }));
  const shown = useRef(step);
  // Compared with the step shown, not a "has run" flag: an effect that runs twice on mount would scroll the sheet.
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    top.current?.focus();
  }, [step]);
  const check = () => {
    // Drawn at once: the count is put above the fields, and the sheet must be moved after that.
    flushSync(() => {
      setTried(true);
      setProblem("");
    });
    if (Object.keys(errorsOf(draft, today)).length) {
      // The count of things to fix is first: bring it into sight, not only into focus.
      top.current?.scrollIntoView?.({ block: "start" });
      return top.current?.focus({ preventScroll: true });
    }
    setStep(2);
  };
  const send = () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem("");
    runInBackground(
      api.ask(inputOf(draft)).then(
        () => {
          toast.success("Request sent.");
          runInBackground(queryClient.invalidateQueries({ queryKey: [...INVESTIGATIONS_KEY, meId] }));
          onClose();
        },
        (error: unknown) => {
          sending.current = false;
          setBusy(false);
          setProblem(sayError(error, "The request was not sent. Try again."));
        }
      )
    );
  };
  return (
    <>
      <SheetHeader>
        <SheetTitle>{step === 1 ? "New investigation request" : "Check the request"}</SheetTitle>
        <SheetDescription>{step === 1 ? "Step 1 of 2: what to read" : "Step 2 of 2: read it, then send"}</SheetDescription>
      </SheetHeader>
      <div ref={top} tabIndex={-1} className="grid min-w-0 gap-4 outline-none">
        {step === 1 && count > 0 && (
          <Alert variant="destructive" role="alert">
            <CircleAlert />
            <AlertDescription>
              <b>{count === 1 ? "1 thing to fix" : `${count} things to fix`}</b> before you can send this.
            </AlertDescription>
          </Alert>
        )}
        {step === 2 ? (
          <Check draft={draft} />
        ) : (
          <>
            <Alert variant="info">
              <Info />
              <AlertDescription>{BUDDY_INVESTIGATIONS_APPROVERS_HINT}</AlertDescription>
            </Alert>
            <Field label="Title or reference" hintId="inv-title" hint="Up to 120 characters." error={errors.title}>
              <Input className="h-[44px] font-normal" value={draft.title} maxLength={L.titleMax} aria-invalid={errors.title ? true : undefined} aria-describedby="inv-title inv-title-error" onChange={(e) => set({ title: e.target.value })} />
            </Field>
            <Field label="Reason" hintId="inv-reason" hint="20 to 2,000 characters." error={errors.reason}>
              <Textarea className="min-h-[96px] font-normal" value={draft.reason} maxLength={L.reasonMax} aria-invalid={errors.reason ? true : undefined} aria-describedby="inv-reason inv-reason-error" onChange={(e) => set({ reason: e.target.value })} />
            </Field>
            <div className="grid min-w-0 gap-2">
              <p className="text-sm font-semibold">
                Chats <span className="font-normal text-muted-foreground">1 to 5</span>
              </p>
              {privately && <p className="text-sm text-muted-foreground">The server doesn't have the text of private chats, so they can't be part of a request.</p>}
              {draft.chats.map((c, i) => (
                <ChatFields key={c.key} chat={c} index={i} errors={errors} change={(patch) => chat(c.key, patch)} remove={draft.chats.length > 1 ? () => set({ chats: draft.chats.filter((x) => x.key !== c.key) }) : undefined} />
              ))}
              <Wrong id="inv-chats-error" text={errors.chats} />
              {draft.chats.length < L.chatsMax && (
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => set({ chats: [...draft.chats, blank(next.current++)] })}>
                  <Plus aria-hidden="true" /> Add a chat
                </Button>
              )}
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="First day" hintId="inv-from" error={errors.from}>
                <Input type="date" className="h-[44px] min-w-0 font-normal" value={draft.from} max={today} aria-invalid={errors.from ? true : undefined} aria-describedby="inv-from-error inv-days-hint" onChange={(e) => set({ from: e.target.value })} />
              </Field>
              <Field label="Last day" hintId="inv-to" error={errors.to}>
                <Input type="date" className="h-[44px] min-w-0 font-normal" value={draft.to} max={today} aria-invalid={errors.to ? true : undefined} aria-describedby="inv-to-error inv-days-hint" onChange={(e) => set({ to: e.target.value })} />
              </Field>
            </div>
            <p id="inv-days-hint" className="-mt-2 text-xs text-muted-foreground">Up to 92 days, in the past. Messages written after you send this are never included.</p>
            <Field label="Days of access" hintId="inv-access" hint="Counted from the second approval.">
              <select className="focus-ring h-[44px] rounded-md border border-input bg-background px-2 font-normal" value={draft.days} aria-describedby="inv-access" onChange={(e) => set({ days: Number(e.target.value) })}>
                {Array.from({ length: L.accessDaysMax }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? "1 day" : `${n} days`}
                  </option>
                ))}
              </select>
            </Field>
            {holds && (
              <Alert variant="warning">
                <Clock />
                <AlertDescription>Messages that may disappear before the approvals are not kept by this request. To keep them, use "Put on hold" in HR retention.</AlertDescription>
              </Alert>
            )}
          </>
        )}
        {problem && <p role="alert" className="text-sm font-medium text-destructive-ink">{problem}</p>}
      </div>
      <div className="sticky -bottom-6 z-10 -mx-6 -mb-6 mt-auto flex justify-end gap-2 border-t border-border bg-popover px-6 py-3">
        {step === 1 ? (
          <>
            <Button variant="outline" className="min-h-[44px]" onClick={guard.close}>Cancel</Button>
            <Button className="min-h-[44px]" onClick={check}>Check the request</Button>
          </>
        ) : (
          <>
            <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => setStep(1)}>Back</Button>
            <Button className="min-h-[44px]" disabled={busy} onClick={send}>
              <Send aria-hidden="true" /> Send for approval
            </Button>
          </>
        )}
      </div>
      {guard.dialog}
    </>
  );
}

export function NewRequestSheet({ open, onClose }: Readonly<{ open: boolean; onClose: () => void }>) {
  const closing = useRef(onClose);
  return (
    <Sheet open={open} onOpenChange={(value) => !value && closing.current()}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-[520px]">
        <Form onClose={onClose} closing={closing} />
      </SheetContent>
    </Sheet>
  );
}
