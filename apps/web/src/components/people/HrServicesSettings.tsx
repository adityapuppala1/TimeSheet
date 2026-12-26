/**
 * HR settings, Outside services: what is connected, its keys (typed in, never shown again), a test, the log and disconnecting. A super
 * admin holds the keys; an HR Admin sees the state. A vendor that needs an agreement first is listed with what to ask for.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link } from "react-router";
import {
  canConfigureHrms,
  HR_SERVICE_ACTION_LABELS,
  HR_SERVICE_ERRORS,
  HR_SERVICE_KIND_LABELS,
  HR_SERVICE_OUTCOME_LABELS,
  HR_SERVICE_VENDOR_QUESTIONS,
  type HrServiceConnectionView,
  type HrServiceKind,
  type HrServiceKindSetup,
  type HrServiceLeft,
  type HrServiceLeftover,
  type HrServiceProviderView,
  type HrServiceSetup,
  type HrServiceSetupSaved
} from "@timesheet/shared";
import { copyText } from "../../lib/clipboard";
import { longDay } from "../../lib/hr-requisitions";
import { dateTime } from "../../lib/hr-support";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_SERVICES_KEY, hrServicesApi } from "../../services/hr-services-api";
import { useAuthStore } from "../../store/auth";
import { HrProblem } from "../hiring/HrConflict";
import { useHrWrite } from "../joining/use-hr-write";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrConfirmDialog, HrField, HrLoadError, HrReadOnlyNote, HrSheetForm, HR_CARD_CLASS, HR_SELECT_CLASS } from "./hr-org-ui";
import { HrSheet } from "./ui";

const KEY = [...HR_SERVICES_KEY, "setup"];
const LEFT_KEY = [...HR_SERVICES_KEY, "left"];
const BY_HAND: Record<HrServiceKind, string> = {
  JOB_BOARD: "By hand: copy the posting on the job's page and note where it is online.",
  BACKGROUND_CHECK: "By hand: record the check on the application, then its result and report.",
  E_SIGNATURE: "By hand: send the letter yourself and upload the signed one on the offer."
};

export function HrServicesSettings() {
  const user = useAuthStore((s) => s.user);
  const status = useHrmsStatus();
  const on = status?.enabled.connectors === true;
  const mayRead = canConfigureHrms(user);
  const q = useQuery({ queryKey: KEY, queryFn: hrServicesApi.setup, enabled: mayRead && on, refetchOnWindowFocus: false, retry: false });
  if (!mayRead) return <HrReadOnlyNote>These settings need the HR configuration permission.</HrReadOnlyNote>;
  if (status && !on) return <WhileOff />;
  if (q.isError) return <HrLoadError error={q.error} fallback="The services could not be loaded." onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-48 w-full" />;
  const { kinds, can, left, noticeMissing } = q.data;
  return (
    <div className="grid min-w-0 gap-4">
      {!can.change && <HrReadOnlyNote>Only a super admin can connect a service or change its keys.</HrReadOnlyNote>}
      {noticeMissing && (
        <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          People who apply on the job board are held back, because there is no candidate privacy notice to send them. <Link className="focus-ring rounded-sm text-primary underline underline-offset-2" to="/app/settings?tab=people&section=hiring">Write it in the hiring settings</Link>. Then they come in.
        </p>
      )}
      {left.length > 0 && <StillToDelete left={left} />}
      {kinds.map((setup) => <Kind key={setup.kind} setup={setup} waiting={left.filter((l) => l.kind === setup.kind && l.provider === setup.connection?.provider && l.state === "TRYING").length} canChange={can.change} />)}
    </div>
  );
}

/** What was sent before is still at the service, so the list stays while there is something on it. */
function WhileOff() {
  const q = useQuery({ queryKey: LEFT_KEY, queryFn: hrServicesApi.left, refetchOnWindowFocus: false, retry: false });
  return (
    <div className="grid min-w-0 gap-4">
      <HrReadOnlyNote>Outside services are off. Switch them on in Modules first, together with Hiring. Then they show here.</HrReadOnlyNote>
      {q.isError && <HrLoadError error={q.error} fallback="What is still to delete at a service could not be loaded." onRetry={() => q.refetch()} />}
      {q.data && q.data.left.length > 0 && <StillToDelete left={q.data.left} />}
    </div>
  );
}

function referenceWords({ reference, ourReference, maybeAnother }: HrServiceLeftover): string {
  if (reference === null) return `Our reference: ${ourReference}`;
  return maybeAnother ? `Reference: ${reference}. It was sent twice, so look for a second one too. Our reference: ${ourReference}` : `Reference: ${reference}`;
}

/** What a service still holds. The application asks for about a week; then a person has to do it there. */
function StillToDelete({ left }: Readonly<{ left: HrServiceLeftover[] }>) {
  const qc = useQueryClient();
  const heading = useId();
  const [asked, setAsked] = useState<HrServiceLeftover | null>(null);
  const write = useHrWrite<HrServiceLeft>();
  const take = (next: HrServiceLeft) => {
    qc.setQueryData(LEFT_KEY, next);
    qc.setQueryData<HrServiceSetup>(KEY, (now) => now && { ...now, left: next.left });
    toast.success("Marked as done");
  };
  return (
    <section aria-labelledby={heading} className={HR_CARD_CLASS}>
      <h3 id={heading} className="text-sm font-semibold">Still to delete at the service</h3>
      <p className="text-sm text-muted-foreground">Something was cancelled, erased or taken down here, and the service has not confirmed that it did the same. Find it there by its reference, delete it, then mark it as done.</p>
      <HrProblem text={write.problem} />
      <ul className="grid min-w-0 gap-3">
        {left.map((l) => (
          <li key={l.id} className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 break-words text-sm font-medium">{`${HR_SERVICE_KIND_LABELS[l.kind]}: ${l.service}`}</span>
              <Badge variant={l.state === "LEFT" ? "destructive" : "muted"}>{l.state === "LEFT" ? "Delete it by hand" : "Still trying"}</Badge>
            </div>
            <p className="break-all text-sm">{referenceWords(l)}</p>
            <p className="break-words text-xs text-muted-foreground">{[`Since ${dateTime(l.since)}`, triesWords(l.tries), l.code && HR_SERVICE_ERRORS[l.code]].filter(Boolean).join(" · ")}</p>
            <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={write.pending} aria-label={`Mark as done: ${l.reference ?? l.ourReference}`} onClick={() => setAsked(l)}>Mark as done</Button>
          </li>
        ))}
      </ul>
      <HrConfirmDialog
        open={asked !== null}
        title="Is it deleted at the service?"
        body="The application stops asking the service about it. Your name and the time are kept in the audit log."
        action="Yes, it is deleted"
        onClose={() => setAsked(null)}
        onConfirm={() => {
          const item = asked;
          setAsked(null);
          if (item) write.run(() => hrServicesApi.removed(item.id), take);
        }}
      />
    </section>
  );
}
function triesWords(tries: number): string {
  if (tries === 0) return "";
  return tries === 1 ? "tried once" : `tried ${tries} times`;
}

type Open = "connect" | "log" | "disconnect" | "secret" | null;

function Kind({ setup, waiting, canChange }: Readonly<{ setup: HrServiceKindSetup; waiting: number; canChange: boolean }>) {
  const { kind, connection, providers, vendors } = setup;
  const qc = useQueryClient();
  const heading = useId();
  const [open, setOpen] = useState<Open>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const write = useHrWrite<HrServiceSetup | HrServiceSetupSaved>();
  const label = HR_SERVICE_KIND_LABELS[kind];
  const take = (next: HrServiceSetup | HrServiceSetupSaved, said?: string) => {
    const saved = "setup" in next;
    qc.setQueryData(KEY, saved ? next.setup : next);
    runInBackground(qc.invalidateQueries({ queryKey: [...HR_SERVICES_KEY, kind] }));
    runInBackground(qc.invalidateQueries({ queryKey: [...KEY, kind, "log"] }));
    setOpen(null);
    if (saved && next.webhookSecret) setSecret(next.webhookSecret);
    if (said) toast.success(said);
  };
  const reload = () => {
    write.clear();
    runInBackground(qc.invalidateQueries({ queryKey: KEY }));
  };
  return (
    <section aria-labelledby={heading} className={HR_CARD_CLASS}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 id={heading} className="text-sm font-semibold">{label}</h3>
        <State connection={connection} />
      </div>
      {!connection && <p className="text-sm text-muted-foreground">{BY_HAND[kind]}</p>}
      {connection && <Connected connection={connection} />}
      {secret && <Secret secret={secret} onDone={() => setSecret(null)} />}
      <HrProblem text={open === "connect" ? null : write.problem} onReload={write.conflict ? reload : undefined} />
      <div className="flex min-w-0 flex-wrap gap-2 empty:hidden">
        {canChange && providers.length > 0 && <Button variant={connection ? "outline" : "default"} className="min-h-[44px]" onClick={() => setOpen("connect")}>{connection ? "Change" : "Connect"}</Button>}
        {canChange && connection && (
          <>
            <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => write.run(() => hrServicesApi.test(kind), (next) => take(next))}>Test the connection</Button>
            <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => setOpen("secret")}>New signing key</Button>
          </>
        )}
        <Button variant="outline" className="min-h-[44px]" onClick={() => setOpen("log")}>Log</Button>
        {canChange && connection && <Button variant="ghost" className="min-h-[44px] text-destructive" disabled={write.pending} onClick={() => setOpen("disconnect")}>Disconnect</Button>}
      </div>
      <Vendors kind={kind} vendors={vendors} />
      {open === "connect" && <ConnectSheet setup={setup} waiting={waiting} onClose={() => setOpen(null)} onSaved={take} />}
      {open === "log" && <LogSheet kind={kind} onClose={() => setOpen(null)} />}
      <HrConfirmDialog
        open={open === "disconnect"}
        title={`Disconnect ${connection?.name ?? ""}?`}
        body={`Its keys are deleted here and its messages are refused. ${openWords(connection?.open ?? 0, waiting)} ${waitingWords(waiting)}`}
        action={waiting > 0 ? "Disconnect and delete by hand" : "Disconnect"}
        onClose={() => setOpen(null)}
        onConfirm={() => write.run(() => hrServicesApi.disconnect(kind, connection!.version, waiting > 0), (next) => take(next, "Disconnected"))}
      />
      <HrConfirmDialog
        open={open === "secret"}
        title="Make a new signing key?"
        body="The old one stops working at once. Until the service has the new one, its messages are refused."
        action="Make a new key"
        onClose={() => setOpen(null)}
        onConfirm={() => write.run(() => hrServicesApi.newSecret(kind, connection!.version), (next) => take(next))}
      />
    </section>
  );
}
function openWords(open: number, waiting: number): string {
  if (open === 0) return waiting === 0 ? "Nothing is open there." : "";
  if (open === 1) return "1 is still open there: it stays on its page and is followed by hand.";
  return `${open} are still open there: they stay on their pages and are followed by hand.`;
}

function waitingWords(waiting: number): string {
  if (waiting === 0) return "Ask the service itself to delete what it holds.";
  const what = waiting === 1 ? "1 item is still waiting to be deleted there" : `${waiting} items are still waiting to be deleted there`;
  return `${what}: after this the application can't ask for it any more, so you have to do it by hand. The list under "Still to delete at the service" stays.`;
}

function State({ connection }: Readonly<{ connection: HrServiceConnectionView | null }>) {
  if (!connection) return <Badge variant="muted">By hand</Badge>;
  if (!connection.working) return <Badge variant="destructive">Not working</Badge>;
  if (connection.testCode === "OK") return <Badge variant="success">Connected</Badge>;
  return <Badge variant="warning">Connected, needs a look</Badge>;
}

function testWords({ working, testCode, testedAt }: HrServiceConnectionView): string {
  if (!working) return "This server does not offer this service, so nothing is sent.";
  if (!testedAt || !testCode) return "Not tested yet.";
  return `${testCode === "OK" ? "It answered." : HR_SERVICE_ERRORS[testCode]} Tested ${dateTime(testedAt)}.`;
}

function Connected({ connection }: Readonly<{ connection: HrServiceConnectionView }>) {
  const [said, setSaid] = useState("");
  const copy = async () => setSaid((await copyText(connection.webhookUrl)) ? "Address copied." : "Could not copy. Select the address and copy it.");
  return (
    <div className="grid min-w-0 gap-2">
      <p className="break-words text-sm font-medium">{connection.name}</p>
      {connection.test && <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">For trying things out only. It makes everything up and reaches no real service.</p>}
      <p className="break-words text-sm">{testWords(connection)}</p>
      <p className="break-words text-xs text-muted-foreground">{[`Connected ${longDay(connection.connectedAt)}`, connection.connectedBy && `by ${connection.connectedBy.name}`, `${connection.open} open`].filter(Boolean).join(", ")}</p>
      <HrField label="Address for its messages" help="Give it to the service together with the signing key.">{(p) => <Input {...p} readOnly className="min-h-[44px]" value={connection.webhookUrl} onFocus={(e) => e.target.select()} />}</HrField>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(copy())}>Copy the address</Button>
        <span role="status" className="text-sm text-muted-foreground">{said}</span>
      </div>
    </div>
  );
}

/** Shown once: it is not answered again. */
function Secret({ secret, onDone }: Readonly<{ secret: string; onDone: () => void }>) {
  const [said, setSaid] = useState("");
  const copy = async () => setSaid((await copyText(secret)) ? "Key copied." : "Could not copy. Select the key and copy it.");
  return (
    <div className="grid min-w-0 gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3">
      <HrField label="Signing key" help="Copy it now: it is shown only this once. The service signs its messages with it.">{(p) => <Input {...p} readOnly className="min-h-[44px] font-mono" value={secret} onFocus={(e) => e.target.select()} />}</HrField>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button className="min-h-[44px]" onClick={() => runInBackground(copy())}>Copy the key</Button>
        <Button variant="outline" className="min-h-[44px]" onClick={onDone}>I have it</Button>
        <span role="status" className="text-sm">{said}</span>
      </div>
    </div>
  );
}

function Vendors({ kind, vendors }: Readonly<{ kind: HrServiceKind; vendors: HrServiceKindSetup["vendors"] }>) {
  return (
    <details className="min-w-0">
      <summary className="focus-ring flex min-h-[44px] cursor-pointer items-center rounded-sm text-sm text-primary">Services that need an agreement first</summary>
      <div className="grid min-w-0 gap-3">
        <ul className="grid min-w-0 gap-2">
          {vendors.map((v) => (
            <li key={v.name} className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0 break-words">
                <span className="font-medium">{v.name}</span>
                <span className="block text-xs text-muted-foreground">{v.about}</span>
              </span>
              <Badge variant="muted">Needs an agreement with the vendor</Badge>
            </li>
          ))}
        </ul>
        <div className="min-w-0 rounded-lg border border-border bg-muted/20 p-3 text-sm">
          <p className="font-medium">What to ask them for</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
            {HR_SERVICE_VENDOR_QUESTIONS[kind].map((q) => <li key={q}>{q}</li>)}
          </ul>
        </div>
      </div>
    </details>
  );
}

function ConnectSheet({ setup: { kind, connection, providers }, waiting, onClose, onSaved }: Readonly<{ setup: HrServiceKindSetup; waiting: number; onClose: () => void; onSaved: (next: HrServiceSetupSaved, said?: string) => void }>) {
  const [chosen, setChosen] = useState(providers.some((p) => p.id === connection?.provider) ? connection!.provider : (providers[0]?.id ?? ""));
  const [values, setValues] = useState<Record<string, string>>({});
  const write = useHrWrite<HrServiceSetupSaved>("It was not connected. Try again.");
  const provider = providers.find((p) => p.id === chosen);
  const same = connection?.provider === chosen;
  const leaves = connection !== null && !same && waiting > 0;
  const [agreed, setAgreed] = useState(false);
  const [account, setAccount] = useState("");
  const asksAccount = account !== "" || write.code === "HR_SERVICE_SAME_ACCOUNT";
  const leaveId = useId();
  const valueOf = (key: string) => values[key] ?? (same ? (connection.values[key] ?? "") : "");
  const submit = () => {
    if (!provider) return write.setProblem("Choose a service.");
    if (leaves && !agreed) return write.setProblem("Confirm that you delete by hand what is still at the old service.");
    const typed = Object.fromEntries(provider.fields.map((f) => [f.key, valueOf(f.key)]));
    write.run(() => hrServicesApi.connect(kind, { version: connection?.version ?? 0, provider: provider.id, values: typed, ...(leaves ? { leaveBehind: true } : {}), ...(account === "" ? {} : { sameAccount: account === "same" }) }), (next) => onSaved(next, "Saved"));
  };
  return (
    <HrSheetForm title={HR_SERVICE_KIND_LABELS[kind]} description="Keys are stored encrypted and never shown again." onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem} action={same ? "Save and test" : "Connect and test"}>
      <HrField label="Service" required>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={chosen} onChange={(e) => { setChosen(e.target.value); setValues({}); setAccount(""); }}>
            {providers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        )}
      </HrField>
      {provider?.fields.map((f) => <ServiceField key={f.key} field={f} value={valueOf(f.key)} stored={same && connection.secretsSet.includes(f.key)} onChange={(v) => setValues({ ...values, [f.key]: v })} />)}
      {asksAccount && (
        <HrField label="Is this the same account?" required help="The service still holds items from before. With another account they can't be reached from here: you follow them by hand, and delete them there yourself.">
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={account} onChange={(e) => setAccount(e.target.value)}>
              <option value="">Choose</option>
              <option value="same">Yes, the same account with a new key</option>
              <option value="other">No, another account</option>
            </select>
          )}
        </HrField>
      )}
      {leaves && (        <label htmlFor={leaveId} className="flex min-h-[44px] items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          <Checkbox id={leaveId} className="mt-0.5" checked={agreed} onCheckedChange={(v) => setAgreed(v === true)} />
          <span className="min-w-0 break-words">{`${waitingWords(waiting)} I do that.`}</span>
        </label>
      )}
    </HrSheetForm>
  );
}

function ServiceField({ field, value, stored, onChange }: Readonly<{ field: HrServiceProviderView["fields"][number]; value: string; stored: boolean; onChange: (v: string) => void }>) {
  const help = stored ? "A key is stored. Leave this empty to keep it. When the address changes, type it again." : field.help;
  const input = { className: "min-h-[44px]", value, maxLength: 2000 };
  return (
    <HrField label={field.label} required={field.required && !stored} help={help || undefined}>
      {(p) => {
        if (field.choices) {
          return (
            <select {...p} className={HR_SELECT_CLASS} value={value} onChange={(e) => onChange(e.target.value)}>
              <option value="">Choose</option>
              {field.choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          );
        }
        return <Input {...p} {...input} type={field.secret ? "password" : "text"} autoComplete={field.secret ? "new-password" : "off"} onChange={(e) => onChange(e.target.value)} />;
      }}
    </HrField>
  );
}

const DIRECTIONS = { OUT: "To the service", IN: "From the service", HERE: "Here" } as const;

function LogSheet({ kind, onClose }: Readonly<{ kind: HrServiceKind; onClose: () => void }>) {
  const q = useQuery({ queryKey: [...KEY, kind, "log"], queryFn: () => hrServicesApi.log(kind), retry: false });
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title={`Log: ${HR_SERVICE_KIND_LABELS[kind]}`} description="The latest 100 lines, without names, addresses or results.">
      {q.isLoading && <Skeleton className="h-40 w-full" />}
      {q.isError && <HrLoadError error={q.error} fallback="The log could not be loaded." onRetry={() => q.refetch()} />}
      {q.data?.length === 0 && <p className="text-sm text-muted-foreground">Nothing yet.</p>}
      <ol className="grid min-w-0 gap-3">
        {q.data?.map((r) => (
          <li key={r.id} className="grid min-w-0 gap-0.5 text-sm">
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="font-medium">{HR_SERVICE_ACTION_LABELS[r.action]}</span>
              <Badge variant={r.outcome === "OK" ? "success" : "warning"}>{HR_SERVICE_OUTCOME_LABELS[r.outcome]}</Badge>
            </span>
            <span className="break-words text-xs text-muted-foreground">{[dateTime(r.at), DIRECTIONS[r.direction], r.code && HR_SERVICE_ERRORS[r.code]].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
      </ol>
    </HrSheet>
  );
}
