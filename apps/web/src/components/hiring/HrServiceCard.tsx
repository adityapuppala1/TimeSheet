/**
 * Where a job is posted, the background check of an application, the signature on an offer: one card for the three. It works by hand;
 * a connected service only adds a button. Whoever may not see it, or has the module off, sees no card.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import {
  HR_BACKGROUND_CHECK_TYPE_LABELS,
  HR_CHECK_RESULT_LABELS,
  HR_CONSENT_WAY_LABELS,
  HR_SERVICE_ACTION_LABELS,
  HR_SERVICE_ERRORS,
  HR_SERVICE_OUTCOME_LABELS,
  HR_SERVICE_STATUS_LABELS,
  permissions,
  type HrServiceItem,
  type HrServiceKind,
  type HrServicePanel,
  type HrServiceStatus,
  type HrServiceStep
} from "@timesheet/shared";
import { copyText } from "../../lib/clipboard";
import { readBlobRefusal, saveBlob } from "../../lib/download";
import { longDay } from "../../lib/hr-requisitions";
import { dateTime } from "../../lib/hr-support";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_HIRING_KEY } from "../../services/hr-hiring-api";
import { HR_SERVICES_KEY, hrServicesApi } from "../../services/hr-services-api";
import { useAuthStore } from "../../store/auth";
import { errorStatus, useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrLoadError } from "../people/hr-org-ui";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrCard } from "./HrCandidateCards";
import { HrProblem } from "./HrConflict";
import { HrServiceFileSheet, HrServiceFinishSheet, HrServiceStartSheet } from "./HrServiceSheets";

interface Words {
  title: string;
  about: string;
  empty: string;
  send: (service: string) => string;
  hand: string;
  upload: string;
  /** What is asked before something leaves. null: the form asks. */
  confirm: { title: string; body: string; action: string } | null;
}
const WORDS: Record<HrServiceKind, Words> = {
  JOB_BOARD: {
    title: "Where it is posted",
    about: "Copy the text and the link, post them on a job board, and note here where it is online.",
    empty: "Not posted anywhere yet.",
    send: (service) => `Post with ${service}`,
    hand: "Record a posting",
    upload: "",
    confirm: { title: "Post this job?", body: "Its title, description, skills, place and last day go to the job board, with the link to apply. Pay and names are not sent.", action: "Post the job" }
  },
  BACKGROUND_CHECK: {
    title: "Background check",
    about: "Only with the person's consent. The result and the report are visible to HR only, not to the hiring team.",
    empty: "No check yet.",
    send: (service) => `Request with ${service}`,
    hand: "Record a check",
    upload: "Upload the report",
    confirm: null
  },
  E_SIGNATURE: {
    title: "Signature",
    about: "A signed letter does not accept the offer by itself. Read it, then record the answer.",
    empty: "The letter is not out for a signature.",
    send: (service) => `Send with ${service}`,
    hand: "Record a letter sent by hand",
    upload: "Upload the signed letter",
    confirm: { title: "Send the letter for a signature?", body: "The letter of this offer, with its pay, goes to the signature service together with the name and email of the person.", action: "Send the letter" }
  }
};
const VARIANTS: Record<HrServiceStatus, BadgeProps["variant"]> = { WAITING: "muted", OPEN: "info", DONE: "success", DECLINED: "warning", CANCELLED: "muted", FAILED: "destructive" };
const resultVariant = (result: NonNullable<HrServiceItem["result"]>): BadgeProps["variant"] => (result === "CLEAR" ? "success" : "warning");

const goesOn = (item: HrServiceItem) => item.status === "WAITING" || item.status === "OPEN";
/** A person has one check at a time and an offer one signature. A job may be on many boards, but with the service once. */
function maySend({ kind, items, can }: HrServicePanel) {
  const going = items.filter(goesOn);
  const free = kind === "JOB_BOARD" || going.length === 0;
  return { hand: can.start && free, service: can.start && free && going.every((i) => i.byHand) };
}

/** Whether the module is on, for a page that shows this under a tab of its own. */
export const useHrServicesOn = (): boolean => useHrmsStatus()?.enabled.connectors === true;

type Sheet = { kind: "start"; by: "HAND" | "SERVICE" } | { kind: "send" } | { kind: "finish" | "upload" | "cancel" | "withdrawn"; item: HrServiceItem } | null;

export function HrServiceCard({ kind, id }: Readonly<{ kind: HrServiceKind; id: string }>) {
  const held = useAuthStore((s) => s.user?.permissions);
  // The server's own rule for checks (mayDoChecks): without both rights the question is only refused, so it is not asked.
  const mayAsk = kind !== "BACKGROUND_CHECK" || [permissions.HR_MANAGE, permissions.HR_DOCUMENTS_SENSITIVE].every((p) => held?.includes(p));
  const on = useHrServicesOn() && mayAsk;
  const key = [...HR_SERVICES_KEY, kind, id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => hrServicesApi.panel(kind, id),
    enabled: on,
    retry: false,
    // Something is on its way: look again until it has arrived.
    refetchInterval: (query) => (query.state.data?.items.some((i) => i.status === "WAITING") ? 5000 : false)
  });
  if (!on || [403, 404].includes(errorStatus(q.error) ?? 0)) return null;
  if (q.isError) return <HrLoadError error={q.error} fallback={`${WORDS[kind].title} could not be loaded.`} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-24 w-full" />;
  return <Panel kind={kind} id={id} panel={q.data} queryKey={key} />;
}

function Panel({ kind, id, panel, queryKey }: Readonly<{ kind: HrServiceKind; id: string; panel: HrServicePanel; queryKey: readonly string[] }>) {
  const qc = useQueryClient();
  const [sheet, setSheet] = useState<Sheet>(null);
  const write = useHrWrite<HrServicePanel | null>();
  const words = WORDS[kind];
  const { service, posting, items } = panel;
  const may = maySend(panel);
  const take = (next: HrServicePanel | null, said?: string) => {
    if (next) qc.setQueryData(queryKey, next);
    // An answer of the board may have brought applicants in.
    if (next && kind === "JOB_BOARD") runInBackground(qc.invalidateQueries({ queryKey: HR_HIRING_KEY }));
    if (said) toast.success(said);
    setSheet(null);
  };
  const step = (item: HrServiceItem, which: HrServiceStep, said?: string) => write.run(() => hrServicesApi.step(kind, item.id, which, item.version), (next) => take(next, said));
  const download = (item: HrServiceItem) =>
    write.run(async () => {
      try {
        saveBlob(await hrServicesApi.file(kind, item.id), item.file?.name ?? "file");
      } catch (error) {
        throw await readBlobRefusal(error);
      }
      return null;
    });
  const reload = () => {
    write.clear();
    runInBackground(qc.invalidateQueries({ queryKey }));
  };
  const hand = () => setSheet({ kind: "start", by: "HAND" });
  const send = () => setSheet(words.confirm ? { kind: "send" } : { kind: "start", by: "SERVICE" });
  return (
    <HrCard title={words.title}>
      <p className="text-xs text-muted-foreground">{words.about}</p>
      {service?.test && <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">A test connection is set up. It makes everything up and reaches no real service.</p>}
      {posting && <PostingText posting={posting} />}
      {items.length === 0 && <p className="text-sm text-muted-foreground">{words.empty}</p>}
      {items.length > 0 && (
        <ul className="grid min-w-0 gap-3">
          {items.map((item) => (
            <Item key={item.id} item={item} busy={write.pending} uploadLabel={words.upload} onStep={(which) => (which === "cancel" || which === "withdrawn" ? setSheet({ kind: which, item }) : step(item, which, SAID[which]))} onFinish={() => setSheet({ kind: "finish", item })} onUpload={() => setSheet({ kind: "upload", item })} onDownload={() => download(item)} />
          ))}
        </ul>
      )}
      {sheet === null && <HrProblem text={write.problem} onReload={write.conflict ? reload : undefined} />}
      {panel.blocked && <p className="text-sm text-muted-foreground">{panel.blocked}</p>}
      {may.hand && (
        <div className="flex min-w-0 flex-wrap gap-2">
          {service && may.service && <Button variant={items.length > 0 ? "outline" : "default"} className="h-auto min-h-[44px] min-w-0 whitespace-normal text-left" disabled={write.pending} onClick={send}>{words.send(service.name)}</Button>}
          <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={hand}>{words.hand}</Button>
        </div>
      )}
      {sheet?.kind === "start" && <HrServiceStartSheet kind={kind} id={id} by={sheet.by} service={service?.name ?? null} onClose={() => setSheet(null)} onSaved={(next) => take(next, "Saved")} />}
      {sheet?.kind === "finish" && <HrServiceFinishSheet item={sheet.item} onClose={() => setSheet(null)} onSaved={(next) => take(next, "Result saved")} />}
      {sheet?.kind === "upload" && <HrServiceFileSheet item={sheet.item} title={words.upload} onClose={() => setSheet(null)} onSaved={(next) => take(next, "File saved")} />}
      {words.confirm && (
        <HrConfirmDialog
          open={sheet?.kind === "send"}
          {...words.confirm}
          onClose={() => setSheet(null)}
          onConfirm={() => {
            setSheet(null);
            write.run(() => hrServicesApi.start(kind, id, { by: "SERVICE" }), (next) => take(next));
          }}
        />
      )}
      <HrConfirmDialog
        open={sheet?.kind === "cancel"}
        title="Cancel this?"
        body={sheet?.kind === "cancel" && !sheet.item.byHand ? "The service is told to stop. What it already did may still cost something." : "It stays in the list as cancelled."}
        action="Cancel it"
        onClose={() => setSheet(null)}
        onConfirm={() => {
          const item = sheet?.kind === "cancel" ? sheet.item : null;
          setSheet(null);
          if (item) step(item, "cancel", SAID.cancel);
        }}
      />
      <HrConfirmDialog
        open={sheet?.kind === "withdrawn"}
        title="Has the person withdrawn their consent?"
        body={withdrawnWords(sheet?.kind === "withdrawn" ? sheet.item : null)}
        action="Consent withdrawn"
        onClose={() => setSheet(null)}
        onConfirm={() => {
          const item = sheet?.kind === "withdrawn" ? sheet.item : null;
          setSheet(null);
          if (item) step(item, "withdrawn", SAID.withdrawn);
        }}
      />
    </HrCard>
  );
}
const SAID: Partial<Record<HrServiceStep, string>> = { cancel: "Cancelled", declined: "Saved", withdrawn: "Recorded" };
function withdrawnWords(item: HrServiceItem | null): string {
  const there = item?.byHand ? "Ask the company that did the check to delete it too." : "The service is asked to delete it too.";
  return `The check stops. Its result, note and report are deleted here and can't be brought back. ${there} Only the dates stay.`;
}

function PostingText({ posting }: Readonly<{ posting: NonNullable<HrServicePanel["posting"]> }>) {
  const [said, setSaid] = useState("");
  const copy = async (text: string, what: string) => setSaid((await copyText(text)) ? `${what} copied.` : "Could not copy. Open the text below, select it and copy it.");
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(copy(posting.text, "Text"))}>Copy the text</Button>
        {posting.url && <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(copy(posting.url!, "Link"))}>Copy the link</Button>}
        <span role="status" className="text-sm text-muted-foreground">{said}</span>
      </div>
      <details className="min-w-0">
        <summary className="focus-ring flex min-h-[44px] cursor-pointer items-center rounded-sm text-sm text-primary">Read the text</summary>
        <p className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/20 p-3 text-sm">{posting.text}</p>
      </details>
      {!posting.url && <p className="text-xs text-muted-foreground">There is no public link: the careers page is off. Say in the posting how to apply.</p>}
    </div>
  );
}

function linesOf(item: HrServiceItem): string[] {
  const { openedOn, doneAt, createdBy, consent, checks, offerVersion } = item;
  return [
    [openedOn && `Since ${longDay(openedOn)}`, doneAt && `ended ${longDay(doneAt)}`, createdBy && `by ${createdBy.name}`].filter(Boolean).join(", "),
    offerVersion === null ? "" : `Version ${offerVersion} of the letter`,
    checks.length > 0 ? `Checks: ${checks.map((c) => HR_BACKGROUND_CHECK_TYPE_LABELS[c]).join(", ")}` : "",
    consent ? `Agreed on ${longDay(consent.on)}: ${HR_CONSENT_WAY_LABELS[consent.how].toLowerCase()}` : "",
    consent?.withdrawnOn ? `Consent withdrawn on ${longDay(consent.withdrawnOn)}` : ""
  ].filter((line) => line !== "");
}

const STEP_LABELS: Record<HrServiceStep, string> = { again: "Try again", changes: "Send the changes", close: "Mark as taken down", refresh: "Ask for the status", declined: "They did not sign", cancel: "Cancel", withdrawn: "Consent withdrawn" };
const labelOf = (step: HrServiceStep, byHand: boolean) => (step === "close" && !byHand ? "Take it down" : STEP_LABELS[step]);
const STEP_ORDER: readonly HrServiceStep[] = ["again", "changes", "refresh", "declined", "close", "cancel", "withdrawn"];

function Item({ item, busy, uploadLabel, onStep, onFinish, onUpload, onDownload }: Readonly<{ item: HrServiceItem; busy: boolean; uploadLabel: string; onStep: (step: HrServiceStep) => void; onFinish: () => void; onUpload: () => void; onDownload: () => void }>) {
  const steps = STEP_ORDER.filter((s) => item.can[s]);
  return (
    <li className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 break-words text-sm font-medium">{item.title}</span>
        <Badge variant={VARIANTS[item.status]}>{HR_SERVICE_STATUS_LABELS[item.kind][item.status]}</Badge>
        {item.result && <Badge variant={resultVariant(item.result)}>{HR_CHECK_RESULT_LABELS[item.result]}</Badge>}
        {item.byHand && <span className="text-xs text-muted-foreground">By hand</span>}
      </div>
      {linesOf(item).map((line) => <p key={line} className="break-words text-xs text-muted-foreground">{line}</p>)}
      {item.error && <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">{HR_SERVICE_ERRORS[item.error]}</p>}
      {item.outdated && <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">The job changed since it was posted.</p>}
      {item.note && <p className="whitespace-pre-wrap break-words text-sm">{item.note}</p>}
      {item.url && (
        <a href={item.url} target="_blank" rel="noopener noreferrer" className="focus-ring inline-flex min-h-[44px] min-w-0 items-center gap-1.5 justify-self-start rounded-sm text-sm text-primary underline-offset-2 hover:underline">
          Open the posting
          <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="sr-only">in a new tab</span>
        </a>
      )}
      <div className="flex min-w-0 flex-wrap gap-2 empty:hidden">
        {item.file && <Button variant="outline" className="h-auto min-h-[44px] min-w-0 whitespace-normal break-all text-left" disabled={busy} onClick={onDownload}>{`Download ${item.file.name}`}</Button>}
        {item.can.finish && <Button className="min-h-[44px]" disabled={busy} onClick={onFinish}>Record the result</Button>}
        {item.can.upload && <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={onUpload}>{item.file ? "Replace the file" : uploadLabel}</Button>}
        {steps.map((step) => <Button key={step} variant={step === "cancel" || step === "withdrawn" ? "ghost" : "outline"} className="min-h-[44px]" disabled={busy} onClick={() => onStep(step)}>{labelOf(step, item.byHand)}</Button>)}
      </div>
      <History rows={item.history} />
    </li>
  );
}

function History({ rows }: Readonly<{ rows: HrServiceItem["history"] }>) {
  if (rows.length === 0) return null;
  return (
    <details className="min-w-0">
      <summary className="focus-ring flex min-h-[44px] cursor-pointer items-center rounded-sm text-sm text-primary">History</summary>
      <ol className="grid min-w-0 gap-2">
        {rows.map((r) => (
          <li key={`${r.at}-${r.action}-${r.outcome}`} className="min-w-0 text-sm">
            <span>{r.outcome === "OK" ? HR_SERVICE_ACTION_LABELS[r.action] : `${HR_SERVICE_ACTION_LABELS[r.action]}: ${HR_SERVICE_OUTCOME_LABELS[r.outcome].toLowerCase()}`}</span>
            <span className="block break-words text-xs text-muted-foreground">{[dateTime(r.at), r.by?.name, r.code && HR_SERVICE_ERRORS[r.code]].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
