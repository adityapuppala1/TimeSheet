/** HR's view of one joiner's private page: the link, what is filled in (masked), documents and questions. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  HR_DOCUMENT_STATUS_LABELS,
  HR_JOINER_FIELD_LABELS,
  HR_JOINER_LINK_STATE_LABELS,
  HR_JOINER_SEALED_FIELDS,
  HR_PHOTO_HINT_TEXT,
  HR_PORTAL_STEP_STATE_LABELS,
  hrJoinerAnswerSchema,
  hrJoinerSendBackSchema,
  type HrAddress,
  type HrEmergencyContact,
  type HrJoinerField,
  type HrJoinerPortalView,
  type HrJoinerQuestionView,
  type HrJoinerSealedField
} from "@timesheet/shared";
import { hrExpiryDay } from "../../lib/hr-documents";
import { longDay } from "../../lib/hr-requisitions";
import { runInBackground } from "../../lib/run-in-background";
import { HR_JOINING_KEY, hrJoiningApi } from "../../services/hr-joining-api";
import { HrProblem } from "../hiring/HrConflict";
import { HrConfirmDialog, HrField } from "../people/hr-org-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { Facts, Load, Panel } from "./joining-ui";
import { errorCode, useHrWrite } from "./use-hr-write";

const portalKey = (id: string) => [...HR_JOINING_KEY, "portal", id];

export function JoinerPortalPanel({ joinerId }: Readonly<{ joinerId: string }>) {
  const q = useQuery({ queryKey: portalKey(joinerId), queryFn: () => hrJoiningApi.portal(joinerId), retry: false });
  return (
    <Load q={q} fallback="The joiner's page could not be loaded.">
      {(view) => <Portal view={view} reload={() => q.refetch()} />}
    </Load>
  );
}

const APPROVAL_TEXT: Record<HrJoinerPortalView["detailsApproval"], string | null> = {
  NONE: null,
  NOT_YET: "The sealed details are waiting to be sent for approval.",
  WAITING: "The sealed details are waiting for a second person in HR approvals.",
  APPROVED: "The sealed details were approved and are in their profile.",
  REJECTED: "The sealed details were not approved, or could not be sent for approval. They enter them again in My HR profile."
};

function addressText(address: HrAddress | null): string {
  return address ? [address.line1, address.line2, address.city, address.state, address.postalCode, address.country].filter(Boolean).join(", ") : "Not given";
}
const contactsText = (contacts: HrEmergencyContact[]) => (contacts.length === 0 ? "Not given" : contacts.map((c) => `${c.name} (${c.relationship}) ${c.phone}`).join("; "));

function detailValue(view: HrJoinerPortalView, field: HrJoinerField): string {
  const details = view.details;
  if (!details) return view.given.includes(field) ? "Filled in" : "Not given";
  if ((HR_JOINER_SEALED_FIELDS as readonly string[]).includes(field)) return details.masked[field as HrJoinerSealedField] ?? "Not given";
  if (field === "currentAddress" || field === "permanentAddress") return addressText(details.open[field]);
  if (field === "emergencyContacts") return contactsText(details.open.emergencyContacts);
  return (details.open as unknown as Record<string, string | null>)[field] ?? "Not given";
}

function linkFacts(link: HrJoinerPortalView["link"]): Array<[string, string]> {
  const facts: Array<[string, string]> = [
    ["Sent", link.sentAt ? longDay(link.sentAt) : "Not sent"],
    ...(link.accessEndedAt ? [["Access ended", `${longDay(link.accessEndedAt)}. No email goes out until you send a new link.`] as [string, string]] : []),
    // An ended link has no last day to show.
    ...(link.state === "ENDED" ? [] : [["Works until", link.expiresOn ? hrExpiryDay(link.expiresOn) : "No end date"] as [string, string]]),
    ["Opened", link.openedAt ? longDay(link.openedAt) : "Not opened yet"]
  ];
  if (link.mailed === false) facts.push(["Last email", "Did not leave. It is tried again."]);
  return facts;
}

function Portal({ view, reload }: Readonly<{ view: HrJoinerPortalView; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const write = useHrWrite<HrJoinerPortalView>();
  const [endOthers, setEndOthers] = useState(true);
  const [ending, setEnding] = useState(false);
  const [sendingBack, setSendingBack] = useState(false);
  const { link } = view;
  const apply = (work: () => Promise<HrJoinerPortalView>, done: string) =>
    write.run(work, (next) => {
      qc.setQueryData(portalKey(view.joiner.id), next);
      toast.success(done);
    });
  return (
    <div className="grid min-w-0 gap-4">
      {view.cannotJoin && (
        <p role="status" className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">
          {`${view.joiner.name} said on ${longDay(view.cannotJoin.at)} that they cannot join. `}
          {view.cannotJoin.note && <span className="whitespace-pre-line">{`"${view.cannotJoin.note}" `}</span>}
          {view.joiner.status === "ACCEPTED" && "Withdraw them on the Overview tab if this is so."}
        </p>
      )}
      <Panel title="Private link" badge={<Badge variant={link.state === "OPEN" ? "success" : "muted"}>{HR_JOINER_LINK_STATE_LABELS[link.state]}</Badge>}>
        <Facts rows={linkFacts(link)} />
        {view.sendProblem && <p className="text-sm text-muted-foreground">{view.sendProblem}</p>}
        {view.can.send && link.state !== "NONE" && (
          <div className="flex min-h-[44px] items-center gap-3">
            <Checkbox id="end-others" checked={endOthers} onCheckedChange={(v) => setEndOthers(v === true)} />
            <Label htmlFor="end-others">Stop the links sent before</Label>
          </div>
        )}
        <HrProblem text={write.problem} onReload={write.conflict ? () => { write.clear(); runInBackground(reload()); } : undefined} />
        <div className="flex flex-wrap gap-2">
          {view.can.send && (
            <Button className="min-h-[44px]" disabled={write.pending} onClick={() => apply(() => hrJoiningApi.sendLink(view.joiner.id, link.state !== "NONE" && endOthers), "Link sent.")}>
              {link.state === "NONE" ? "Send the link" : "Send a new link"}
            </Button>
          )}
          {view.can.end && <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => setEnding(true)}>End access</Button>}
        </div>
      </Panel>
      <Panel title="Steps">
        {view.steps.length === 0 && <p className="text-sm text-muted-foreground">Nothing is asked until a link is sent.</p>}
        <ul className="grid min-w-0 gap-2">
          {view.steps.map((s) => (
            <li key={s.key} className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0 break-words">{s.required ? s.title : `${s.title} (optional)`}</span>
              <Badge variant={s.state === "DONE" ? "success" : "muted"}>{HR_PORTAL_STEP_STATE_LABELS[s.state]}</Badge>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel
        title="Details they gave"
        actions={view.can.sendBack && view.given.length > 0 && !sendingBack ? <Button variant="outline" className="min-h-[44px]" onClick={() => setSendingBack(true)}>Ask for something again</Button> : undefined}
      >
        {!view.details && <p className="text-xs text-muted-foreground">You can see which parts are filled in, not their values.</p>}
        {APPROVAL_TEXT[view.detailsApproval] && <p className="text-sm">{APPROVAL_TEXT[view.detailsApproval]}</p>}
        {view.given.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing filled in yet.</p>
        ) : (
          <Facts rows={view.given.map((f) => [HR_JOINER_FIELD_LABELS[f], detailValue(view, f)])} />
        )}
        {sendingBack && (
          <SendBack
            view={view}
            onClose={() => setSendingBack(false)}
            onDone={(next) => {
              qc.setQueryData(portalKey(view.joiner.id), next);
              setSendingBack(false);
              toast.success("Sent back.");
            }}
          />
        )}
      </Panel>
      {view.documents.length > 0 && (
        <Panel title="Files they sent">
          <ul className="grid min-w-0 gap-2">
            {view.documents.map((d) => (
              <li key={d.id} className="min-w-0 text-sm">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <span className="break-words">{d.typeName}</span>
                  <Badge variant="muted">{HR_DOCUMENT_STATUS_LABELS[d.status]}</Badge>
                </div>
                {d.hints.map((h) => <p key={h} className="text-xs text-warning">{`Photo check: ${HR_PHOTO_HINT_TEXT[h]}`}</p>)}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">Check and verify them in HR documents. The photo check is a hint only.</p>
        </Panel>
      )}
      <Panel title="Questions">
        {view.questions.length === 0 && <p className="text-sm text-muted-foreground">No questions.</p>}
        <ul className="grid min-w-0 gap-3">
          {view.questions.map((q) => <Question key={q.id} q={q} canAnswer={view.can.answer} onAnswered={(next) => qc.setQueryData(portalKey(view.joiner.id), next)} onStale={() => runInBackground(qc.invalidateQueries({ queryKey: portalKey(view.joiner.id) }))} />)}
        </ul>
      </Panel>
      <HrConfirmDialog
        open={ending}
        title={`End ${view.joiner.name}'s access?`}
        body="Every link sent to them stops at once. What they filled in is kept."
        action="End access"
        onClose={() => setEnding(false)}
        onConfirm={() => {
          setEnding(false);
          apply(() => hrJoiningApi.endAccess(view.joiner.id), "Access ended.");
        }}
      />
    </div>
  );
}

function SendBack({ view, onClose, onDone }: Readonly<{ view: HrJoinerPortalView; onClose: () => void; onDone: (next: HrJoinerPortalView) => void }>) {
  const [fields, setFields] = useState<HrJoinerField[]>([]);
  const [reason, setReason] = useState("");
  const write = useHrWrite<HrJoinerPortalView>();
  const submit = () => {
    const parsed = hrJoinerSendBackSchema.safeParse({ fields, reason });
    if (!parsed.success) return write.setProblem(parsed.error.issues[0].message);
    write.run(() => hrJoiningApi.sendBack(view.joiner.id, parsed.data), onDone);
  };
  return (
    <form
      noValidate
      aria-label="Ask for something again"
      className="grid min-w-0 gap-2 rounded-lg border border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <fieldset className="grid min-w-0 gap-1">
        <legend className="text-sm font-medium">What to ask for again (it is emptied)</legend>
        {view.given.map((f) => (
          <div key={f} className="flex min-h-[44px] items-center gap-3">
            <Checkbox id={`back-${f}`} checked={fields.includes(f)} onCheckedChange={(v) => setFields(v === true ? [...fields, f] : fields.filter((x) => x !== f))} />
            <Label htmlFor={`back-${f}`}>{HR_JOINER_FIELD_LABELS[f]}</Label>
          </div>
        ))}
      </fieldset>
      <HrField label="Reason" required help="Shown on their page, never in the email.">{(p) => <Textarea {...p} rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}</HrField>
      <HrProblem text={write.problem} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-[44px]" disabled={write.pending}>Send back</Button>
        <Button type="button" variant="ghost" className="min-h-[44px]" onClick={onClose}>Cancel</Button>
      </div>
    </form>
  );
}

export function Question({ q, canAnswer, onAnswered, onStale, name }: Readonly<{ q: HrJoinerQuestionView; canAnswer: boolean; onAnswered: (next: HrJoinerPortalView) => void; onStale: () => void; name?: boolean }>) {
  // Somebody else answered first: the server says so, and the screen offers the latest.
  const [stale, setStale] = useState(false);
  const [answer, setAnswer] = useState("");
  const write = useHrWrite<HrJoinerPortalView>();
  const send = () => {
    const parsed = hrJoinerAnswerSchema.safeParse({ answer });
    if (!parsed.success) return write.setProblem(parsed.error.issues[0].message);
    write.run(
      () =>
        hrJoiningApi.answer(q.id, parsed.data.answer).catch((error: unknown) => {
          if (errorCode(error) === "HR_JOINING_ANSWERED") setStale(true);
          throw error;
        }),
      onAnswered
    );
  };
  return (
    <li className="grid min-w-0 gap-2 rounded-lg border border-border p-3 text-sm">
      {name && <b className="break-words">{q.joiner.name}</b>}
      <p className="whitespace-pre-line break-words">{q.text}</p>
      <p className="text-xs text-muted-foreground">{`Asked ${longDay(q.askedAt)}`}</p>
      {q.answer && <p className="whitespace-pre-line break-words text-muted-foreground">{[q.answeredBy ? "Answer from " + q.answeredBy.name : "Answer", q.answer].join(": ")}</p>}
      {!q.answer && canAnswer && (
        <form
          noValidate
          className="grid min-w-0 gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <HrField label={`Answer to ${q.joiner.name}`}>{(p) => <Textarea {...p} rows={2} maxLength={2000} value={answer} onChange={(e) => setAnswer(e.target.value)} />}</HrField>
          <HrProblem text={write.problem} onReload={stale ? onStale : undefined} />
          <Button type="submit" className="min-h-[44px] justify-self-start" disabled={write.pending}>Send answer</Button>
        </form>
      )}
      {!q.answer && !canAnswer && <p className="text-xs text-muted-foreground">Waiting for an answer.</p>}
    </li>
  );
}
