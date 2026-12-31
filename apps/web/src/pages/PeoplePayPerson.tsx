/**
 * /app/people/pay/:userId and .../change (mockup screens 5 and 6). Amounts are never in the address, a toast or a
 * query key, and the answers that hold them are dropped when the page is left.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, Clock, IndianRupee, Pencil } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import {
  hrPayTotal,
  HR_PAY_REASON_LABELS,
  HR_PAY_RECORD_STATE_LABELS,
  hrPayChangeSchema,
  hrPayReasons,
  hrPayRemoveSchema,
  type HrPayReason,
  type HrPayRecordState,
  type HrPayRecordView,
  type HrPersonPay
} from "@timesheet/shared";
import { NoteBox, PersonHeader, Tag, WorkCard } from "../components/exit-work/exit-ui";
import { errorStatus } from "../components/joining/use-hr-write";
import { BasicWarning, PayNotFound, PayParts, Restricted, RTable, type Column } from "../components/pay/pay-ui";
import { HrField, HrLoadError, HrSheetForm, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { RequiredMark } from "../components/ui/form-section";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { monthDay, shortDay } from "../lib/hr-exit-work";
import { fieldErrors } from "../lib/hr-organisation";
import { badAmount, changeAgainst, changeText, currentRecord, eitherName, money, paidLines, payFrom, samePay, soFar, startLines, type PayLineText } from "../lib/hr-pay";
import { errorCode } from "../lib/hr-support";
import { serverMessage } from "../lib/payroll";
import { usePayAccess } from "../lib/use-hr-pay";
import { runInBackground } from "../lib/run-in-background";
import { hrApprovalsApi } from "../services/hr-api";
import { HR_PAY_KEY, PAY_QUERY, hrPayApi } from "../services/hr-pay-api";
import { useAuthStore } from "../store/auth";

const personKey = (userId: string) => [...HR_PAY_KEY, "person", userId] as const;
const path = (userId: string) => `/app/people/pay/${encodeURIComponent(userId)}`;
const STATE_TONES: Record<HrPayRecordState, "success" | "info" | "muted" | "warning"> = { CURRENT: "success", UPCOMING: "info", PAST: "muted", REPLACED: "warning", REMOVED: "warning" };

function usePerson(userId: string, enabled = true) {
  return useQuery({ queryKey: personKey(userId), queryFn: () => hrPayApi.person(userId), enabled, ...PAY_QUERY });
}

const sentBy = (name: string | undefined) => (name ? `Sent by ${name}` : "Sent");
const waitingFor = (data: HrPersonPay) => (data.approvers.length > 0 ? ` It waits for ${eitherName(data.approvers)}.` : "");
const dateYear = (day: string) => `${shortDay(day)} ${day.slice(0, 4)}`;

function refused(error: unknown): boolean {
  const status = errorStatus(error);
  return status === 404 || status === 403;
}

/** HR reading their own record is refused by name (403 HR_PAY_SELF): their own pay is on My pay. */
function OwnPay({ title, description }: Readonly<{ title: string; description: string }>) {
  return (
    <HrEmptyState
      icon={IndianRupee}
      title={title}
      description={description}
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Button asChild className="min-h-[44px]"><Link to="/app/my-pay">Open My pay</Link></Button>
          <Button asChild variant="outline" className="min-h-[44px]"><Link to="/app/people/pay">Back to Pay records</Link></Button>
        </div>
      }
    />
  );
}

const ownRecord = <OwnPay title="This is your own pay" description="You cannot open or change your own record here. You can see your pay under My pay." />;

/** "ACME-24-0017 · Software engineer · Engineering · Manager: Meera Joshi". */
function aboutLine({ about, person }: HrPersonPay): string {
  const parts = [about.employeeCode, about.designation, about.department, about.manager ? `Manager: ${about.manager}` : null, person.active ? null : "No longer active"];
  return parts.filter(Boolean).join(" · ");
}

export function PeoplePayPersonPage() {
  const { userId = "" } = useParams();
  const q = usePerson(userId);
  if (q.isLoading) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the pay record" />;
  if (errorCode(q.error) === "HR_PAY_SELF") return ownRecord;
  if (refused(q.error)) return <PayNotFound />;
  if (!q.data) return <HrLoadError error={q.error} fallback="The pay record could not be loaded." onRetry={() => q.refetch()} />;
  return <Record data={q.data} />;
}

function historyColumns(onRemove: ((r: HrPayRecordView) => void) | null, names: boolean): Column<HrPayRecordView>[] {
  const columns: Column<HrPayRecordView>[] = [
    { head: "From", cell: (r) => <span className={r.state === "CURRENT" ? "font-semibold" : undefined}>{dateYear(r.effectiveFrom)}</span> },
    { head: "A year", right: true, lead: true, cell: (r) => <span className="tabular-nums">{money(r.total, r.pay.currency)}</span> },
    { head: "Change", right: true, cell: (r) => changeText(r.change) },
    {
      head: "Reason",
      cell: (r) => (
        <>
          {HR_PAY_REASON_LABELS[r.reason]}
          {r.source === "OFFER" && <p className="text-xs text-muted-foreground">From an offer</p>}
          {r.state === "REPLACED" && <p className="text-xs text-muted-foreground">A later record of the same day replaced it</p>}
          {r.note && <p className="text-xs text-muted-foreground">{`“${r.note}”`}</p>}
        </>
      )
    },
    {
      head: "Prepared and approved",
      cell: (r) => (
        <>
          {r.preparedBy?.name ?? "Not known"}
          <p className="text-xs text-muted-foreground">{`Approved by ${r.approvedBy?.name ?? "somebody"}, ${shortDay(r.approvedAt)}`}</p>
        </>
      )
    },
    {
      head: "State",
      pin: true,
      cell: (r) => (
        <>
          <Tag tone={STATE_TONES[r.state]}>{HR_PAY_RECORD_STATE_LABELS[r.state]}</Tag>
          {onRemove && (r.state === "CURRENT" || r.state === "UPCOMING") && (
            <Button variant="link" className="block h-auto min-h-[44px] p-0" aria-label={`Take out the record from ${dateYear(r.effectiveFrom)}`} onClick={() => onRemove(r)}>
              Take out
            </Button>
          )}
        </>
      )
    }
  ];
  // A manager is sent no names: the column would only say "Not known".
  return names ? columns : columns.filter((c) => c.head !== "Prepared and approved");
}

function Record({ data }: Readonly<{ data: HrPersonPay }>) {
  const qc = useQueryClient();
  const [removing, setRemoving] = useState<HrPayRecordView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const userId = data.person.id;
  // A manager may read this record but not the list behind the breadcrumb: the way back is their team.
  const teamOnly = usePayAccess().data?.people === false;
  const now = currentRecord(data);
  const reload = () => qc.invalidateQueries({ queryKey: personKey(userId) });
  const withdraw = async () => {
    setProblem(null);
    try {
      await hrApprovalsApi.cancel(data.waiting!.requestId);
      toast.success("Withdrawn.");
      await reload();
    } catch (e) {
      setProblem(serverMessage(e, "It could not be withdrawn. Try again."));
    }
  };
  const header = (
    <HrPageHeader
      title={`Pay record: ${data.person.name}`}
      icon={IndianRupee}
      description="Yearly gross pay, its history and who approved it."
      breadcrumb={!teamOnly}
      actions={
        <>
          <Restricted />
          {teamOnly && <Button asChild variant="outline" className="min-h-[44px]"><Link to="/app/team">Back to my team</Link></Button>}
          {data.can.propose && !data.waiting && data.records.length > 0 && (
            <Button asChild className="min-h-[44px]">
              <Link to={`${path(userId)}/change`}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                Change pay
              </Link>
            </Button>
          )}
        </>
      }
    />
  );
  return (
    <div className="grid min-w-0 gap-4">
      {header}
      <PersonHeader person={data.person} line={aboutLine(data)} />
      {data.waiting && (
        <NoteBox tone="warn">
          <p>
            <span className="font-semibold">A change is waiting for approval.</span>
            {` ${sentBy(data.waiting.by?.name)} on ${monthDay(data.waiting.since)}.${waitingFor(data)} Another change cannot be sent until this one is decided: to correct it, withdraw it and send it again.`}
          </p>
          {data.waiting.canWithdraw && (
            <Button variant="outline" className="mt-2 min-h-[44px]" onClick={() => runInBackground(withdraw())}>Withdraw</Button>
          )}
          {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        </NoteBox>
      )}
      {data.records.length === 0 ? (
        <NoRecord data={data} />
      ) : (
        <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
          <WorkCard title="History" order={1}>
            <RTable label="Pay history" columns={historyColumns(data.can.propose && !data.waiting ? setRemoving : null, data.records.some((r) => r.preparedBy || r.approvedBy))} rows={data.records} keyOf={(r) => r.id} dim={(r) => r.state === "REPLACED" || r.state === "REMOVED"} />
          </WorkCard>
          {now && (
            <WorkCard title="Pay now" order={2} badge={<Restricted />}>
              <p className="text-2xl font-bold tabular-nums">{money(now.total, now.pay.currency)}</p>
              <p className="text-xs text-muted-foreground">{`A year, from ${monthDay(now.effectiveFrom)} ${now.effectiveFrom.slice(0, 4)}`}</p>
              <PayParts pay={now.pay} components={data.components} />
              <BasicWarning pay={now.pay} min={data.minBasicPercent} after="This is a warning; it does not stop anything." />
            </WorkCard>
          )}
        </div>
      )}
      {removing && <Remove data={data} record={removing} onClose={() => setRemoving(null)} />}
    </div>
  );
}

function NoRecord({ data }: Readonly<{ data: HrPersonPay }>) {
  const { offer } = data;
  const base = `${path(data.person.id)}/change`;
  const description = offer
    ? `The accepted offer ${offer.code} says ${money(hrPayTotal(offer.pay), offer.pay.currency)} a year from ${monthDay(offer.joiningDate)}. Nothing is added until you send it and a second person approves.`
    : "Nothing is added until you send it and a second person approves.";
  return (
    <HrEmptyState
      icon={IndianRupee}
      title="No pay record yet"
      description={description}
      action={
        data.can.propose && !data.waiting ? (
          <div className="flex flex-wrap justify-center gap-2">
            {offer && (
              <Button asChild className="min-h-[44px]">
                <Link to={`${base}?from=offer`}>
                  <Check className="h-4 w-4" aria-hidden="true" />
                  {`Use pay from offer ${offer.code}`}
                </Link>
              </Button>
            )}
            <Button asChild variant={offer ? "outline" : "default"} className="min-h-[44px]">
              <Link to={base}>{offer ? "Type it instead" : "Add pay"}</Link>
            </Button>
          </div>
        ) : undefined
      }
    />
  );
}

function Remove({ data, record, onClose }: Readonly<{ data: HrPersonPay; record: HrPayRecordView; onClose: () => void }>) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    const parsed = hrPayRemoveSchema.safeParse({ seen: data.seen, recordId: record.id, note });
    if (!parsed.success) return setError(fieldErrors(parsed.error.issues).note);
    setError(undefined);
    setSaving(true);
    try {
      await hrPayApi.remove(data.person.id, parsed.data);
      toast.success("Sent for approval.");
      onClose();
      await qc.invalidateQueries({ queryKey: personKey(data.person.id) });
    } catch (e) {
      setProblem(serverMessage(e, "That did not go through. Try again."));
      setSaving(false);
    }
  };
  return (
    <HrSheetForm title={`Take out the record from ${dateYear(record.effectiveFrom)}`} description="A second person approves it. The record stays in the history." action="Send for approval" onClose={onClose} saving={saving} problem={problem} onSubmit={() => runInBackground(submit())}>
      <HrField label="Why is it wrong?" required error={error}>{(p) => <Textarea {...p} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
    </HrSheetForm>
  );
}

export function PeoplePayChangePage() {
  const { userId = "" } = useParams();
  const me = useAuthStore((s) => s.user?.id);
  // The reader's own record is never asked for here: the page only says why.
  const q = usePerson(userId, userId !== me);
  // The form is filled once: a refresh in the background must not replace what was typed.
  const first = useRef<HrPersonPay | null>(null);
  const [sent, setSent] = useState<HrPersonPay | null>(null);
  if (userId === me) {
    return <OwnPay title="You cannot change your own pay" description="Ask another person with the right to see pay to prepare it." />;
  }
  if (sent) return <Sent data={sent} />;
  first.current ??= q.data ?? null;
  if (errorCode(q.error) === "HR_PAY_SELF") return ownRecord;
  if (refused(q.error)) return <PayNotFound />;
  if (q.isLoading) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the form" />;
  if (!first.current) return <HrLoadError error={q.error} fallback="The pay record could not be loaded." onRetry={() => q.refetch()} />;
  if (!first.current.can.propose) return <PayNotFound />;
  return <ChangeForm data={q.data ?? first.current} start={first.current} onSent={setSent} />;
}

const approverLine = (approvers: HrPersonPay["approvers"]) =>
  approvers.length > 0 ? `Needs the right to approve and to see pay: ${eitherName(approvers)}.` : "Nobody can approve this yet. A second person needs the right to approve and to see pay.";

function Sent({ data }: Readonly<{ data: HrPersonPay }>) {
  const navigate = useNavigate();
  const [problem, setProblem] = useState<string | null>(null);
  const withdraw = async () => {
    setProblem(null);
    try {
      await hrApprovalsApi.cancel(data.waiting!.requestId);
      toast.success("Withdrawn.");
      await navigate(path(data.person.id));
    } catch (e) {
      setProblem(serverMessage(e, "It could not be withdrawn. Try again."));
    }
  };
  const forWhom = data.approvers.length > 0 ? `Waiting for ${eitherName(data.approvers)}` : "Waiting for approval";
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title="Change pay" icon={Pencil} description="A new record from a chosen day. A second person approves it." actions={<Restricted />} />
      <NoteBox tone="ok" role="status"><span className="font-semibold">Sent for approval.</span> Nothing changes until a second person approves.</NoteBox>
      <WorkCard title={`Pay change for ${data.person.name}`}>
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Clock className="h-4 w-4 shrink-0" aria-hidden="true" />{forWhom}</p>
        <div className="flex flex-wrap gap-2">
          {data.waiting?.canWithdraw && (
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(withdraw())}>Withdraw</Button>
          )}
          <Button asChild variant="outline" className="min-h-[44px]"><Link to={path(data.person.id)}>Open record</Link></Button>
        </div>
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      </WorkCard>
    </div>
  );
}

function ChangeForm({ data, start, onSent }: Readonly<{ data: HrPersonPay; start: HrPersonPay; onSent: (d: HrPersonPay) => void }>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const offer = params.get("from") === "offer" ? start.offer : null;
  const now = currentRecord(start);
  const currency = offer?.pay.currency ?? now?.pay.currency ?? start.currency;
  const [from, setFrom] = useState(offer?.joiningDate ?? "");
  const [reason, setReason] = useState<HrPayReason | "">(offer ? "JOINING" : "");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<PayLineText[]>(() => startLines(start.components, offer?.pay ?? now?.pay ?? null));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const typed = soFar(lines);
  const total = hrPayTotal({ lines: typed });
  const change = changeAgainst(now?.pay ?? null, { lines: typed });
  const nowBy = new Map(now?.pay.lines.map((l) => [l.label, l.amount]));

  const submit = async () => {
    setProblem(null);
    if (badAmount(lines)) return setErrors({ pay: "Enter whole amounts for the year, without decimals." });
    const pay = paidLines(payFrom(currency, lines));
    const parsed = hrPayChangeSchema.safeParse({ seen: data.seen, effectiveFrom: from, pay, reason, note, fromOffer: offer !== null && samePay(pay, offer.pay) });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error.issues));
    setErrors({});
    setSaving(true);
    try {
      onSent(await hrPayApi.change(data.person.id, parsed.data));
    } catch (e) {
      setProblem(serverMessage(e, "That did not go through. Try again."));
      // The version may be old: read it again, keeping what was typed.
      runInBackground(qc.invalidateQueries({ queryKey: personKey(data.person.id) }));
    } finally {
      setSaving(false);
    }
  };
  const payError = errors.pay ?? Object.entries(errors).find(([k]) => k.startsWith("pay."))?.[1];
  const type = (label: string, text: string) => setLines((all) => all.map((x) => (x.label === label ? { ...x, text } : x)));
  const columns: Column<PayLineText>[] = [
    { head: "Part", cell: (l) => <span className="font-medium">{l.label} {l.basic && <Tag tone="muted">Basic</Tag>}</span> },
    { head: "Now", right: true, cell: (l) => (now ? money(nowBy.get(l.label) ?? 0, currency) : <span className="text-muted-foreground">None</span>) },
    {
      head: "New",
      right: true,
      cell: (l) => <Input className="ml-auto min-h-[44px] w-36 text-right tabular-nums" inputMode="numeric" autoComplete="off" aria-label={`New ${l.label}`} placeholder="0" value={l.text} onChange={(e) => type(l.label, e.target.value)} />
    }
  ];
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title={now ? "Change pay" : "Add pay"} icon={Pencil} description="A new record from a chosen day. A second person approves it." actions={<Restricted />} />
      <PersonHeader person={data.person} line={aboutLine(data)} />
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <form
          noValidate
          aria-label="Change pay"
          className="grid min-w-0 gap-4 rounded-xl border border-border bg-card p-4 shadow-xs"
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(submit());
          }}
        >
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <HrField label="From" required error={errors.effectiveFrom}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={from} onChange={(e) => setFrom(e.target.value)} />}</HrField>
            <HrField label="Reason" required error={errors.reason}>
              {(p) => (
                <select {...p} className={HR_SELECT_CLASS} value={reason} onChange={(e) => setReason(e.target.value as HrPayReason)}>
                  <option value="">Choose a reason</option>
                  {hrPayReasons.map((r) => <option key={r} value={r}>{HR_PAY_REASON_LABELS[r]}</option>)}
                </select>
              )}
            </HrField>
          </div>
          <div className="grid min-w-0 gap-2 border-t border-border pt-3">
            <h2 className="text-base font-semibold">{`Yearly pay, in ${currency === "INR" ? "rupees" : currency}`}<RequiredMark /></h2>
            <RTable label="Parts of the new pay" columns={columns} rows={lines} keyOf={(l) => l.label} all />
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <p className="text-xs text-muted-foreground">New total a year</p>
                <p className="text-2xl font-bold tabular-nums" aria-live="polite">{money(total, currency)}</p>
              </div>
              {change !== null && <Tag tone="info">{`${changeText(change)} on now`}</Tag>}
            </div>
            {payError && <p role="alert" className="text-sm text-destructive">{payError}</p>}
            <BasicWarning pay={{ lines: typed }} min={data.minBasicPercent} after="You can still send it." />
          </div>
          <HrField label="Note for the approver" help={`Up to 500 characters. ${data.person.name} never sees it.`} error={errors.note}>
            {(p) => <Textarea {...p} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
          </HrField>
          {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
            <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => runInBackground(Promise.resolve(navigate(path(data.person.id))))}>Cancel</Button>
            <Button type="submit" className="min-h-[44px]" disabled={saving}>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
              {saving ? "Sending..." : "Send for approval"}
            </Button>
          </div>
        </form>
        <div className="grid min-w-0 gap-4">
          {offer && (
            <WorkCard title="From the offer" badge={<Tag tone="info">Filled in</Tag>}>
              <p className="text-sm"><span className="font-semibold">{offer.code}</span>, accepted.</p>
              <p className="text-xs text-muted-foreground">The boxes are filled from it. Change nothing and the record says “from offer”.</p>
            </WorkCard>
          )}
          <WorkCard title="Who will approve">
            <ol className="grid gap-3 text-sm">
              <li><p className="font-semibold">One more person, never you</p><p className="text-xs text-muted-foreground">{approverLine(data.approvers)}</p></li>
              <li><p className="font-semibold">Then it counts</p><p className="text-xs text-muted-foreground">{`${data.person.name} is told on the first day: “Your pay record was updated”. No amount in the mail.`}</p></li>
            </ol>
          </WorkCard>
          <NoteBox>Lower pay is allowed here with its own reason. A pay review can only raise pay.</NoteBox>
        </div>
      </div>
    </div>
  );
}
