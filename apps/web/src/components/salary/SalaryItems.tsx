/** Loans, recoveries and payments made once. Whoever prepares enters them, never about themselves. Every amount is kept by the server. */
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Plus, Wallet } from "lucide-react";
import { useState } from "react";
import { HR_SALARY_PAGE, hrSalaryItemSchemas, hrSalaryPartKey, hrSalaryRecoveryGrounds, type HrSalaryItemKind, type HrSalaryItemView } from "@timesheet/shared";
import { classText, inr, monthName, RECOVERY_LABELS, thisMonth, WAGE_CLASS_LABELS } from "../../lib/hr-salary";
import { fieldErrors } from "../../lib/hr-organisation";
import { Pager } from "../../pages/ExitWork";
import { HR_SALARY_KEY, SALARY_ITEM_PATHS, SALARY_QUERY, hrSalaryApi } from "../../services/hr-salary-api";
import { Tag } from "../exit-work/exit-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrField, HrLoadError, HrSheetForm, HR_CARD_CLASS, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrEmptyState } from "../people/ui";
import type { PickedPerson } from "../people/PersonPicker";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { SalaryPerson } from "./SalaryPerson";
import { Check, ReasonSheet } from "./salary-ui";

const KIND_LABELS: Record<HrSalaryItemKind, { many: string; one: string }> = {
  LOAN: { many: "Loans", one: "loan" },
  RECOVERY: { many: "Recoveries", one: "recovery" },
  ONE_OFF: { many: "Payments made once", one: "payment" }
};
const ITEM_STATE = { ACTIVE: "Open", DONE: "Settled", CLOSED: "Closed" } as const;
const NAME_READ = "The person can read this name.";
/** An approved statutory bonus waits as a payment made once. Whoever takes it off the next run can't approve that run. */
const isBonus = (item: HrSalaryItemView | null): boolean => Boolean(item?.bonusYearId);
type Editing = null | { item: HrSalaryItemView | null } | { close: HrSalaryItemView };

export function SalaryItems({ mayPrepare }: Readonly<{ mayPrepare: boolean }>) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<HrSalaryItemKind>("LOAN");
  const [all, setAll] = useState(false);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Editing>(null);
  const path = SALARY_ITEM_PATHS[kind];
  const list = useQuery({ queryKey: [...HR_SALARY_KEY, "items", kind, all, page], queryFn: () => hrSalaryApi.items(path, { page, ...(all ? { all: "1" as const } : {}) }), placeholderData: keepPreviousData, ...SALARY_QUERY });
  const write = useHrWrite("That could not be saved.");
  const done = () => {
    setEditing(null);
    qc.invalidateQueries({ queryKey: [...HR_SALARY_KEY, "items"] }).catch(() => undefined);
  };
  const close = () => {
    write.clear();
    setEditing(null);
  };
  return (
    <section aria-label="Loans, recoveries and payments" className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-end gap-3">
        <div className="grid min-w-0 gap-1">
          <label htmlFor="salary-kind" className="text-sm font-medium">Kind</label>
          <select id="salary-kind" className={HR_SELECT_CLASS} value={kind} onChange={(e) => { setKind(e.target.value as HrSalaryItemKind); setPage(1); }}>
            {(Object.keys(KIND_LABELS) as HrSalaryItemKind[]).map((k) => <option key={k} value={k}>{KIND_LABELS[k].many}</option>)}
          </select>
        </div>
        <Check label="Show settled and closed too" checked={all} onChange={(on) => { setAll(on); setPage(1); }} />
        {mayPrepare && <Button className="min-h-[44px]" onClick={() => { write.clear(); setEditing({ item: null }); }}><Plus className="h-4 w-4" aria-hidden="true" />Add a {KIND_LABELS[kind].one}</Button>}
      </div>
      {list.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading the list" />}
      {!list.isLoading && !list.data && <HrLoadError error={list.error} fallback="The list could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.total === 0 && <HrEmptyState icon={Wallet} title={`No ${KIND_LABELS[kind].many.toLowerCase()}`} description="Your own never show here." />}
      <ul className="grid min-w-0 gap-3" aria-label={KIND_LABELS[kind].many}>
        {list.data?.items.map((item) => (
          <li key={item.id} className={HR_CARD_CLASS}>
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="break-words font-medium">{item.person?.name ?? "Former user"}</p>
                <p className="break-words text-sm">{`${item.label}: ${inr(item.amount)}, from ${monthName(item.month)}`}</p>
              </div>
              <Tag tone={item.state === "ACTIVE" ? "info" : "muted"}>{ITEM_STATE[item.state]}</Tag>
            </div>
            <p className="break-words text-xs text-muted-foreground">
              {[`Still open ${inr(item.open)}`, item.instalment && `instalment ${inr(item.instalment)}`, item.yearlyInterestPercent && `${item.yearlyInterestPercent}% a year`, item.ground && RECOVERY_LABELS[item.ground], item.kind === "ONE_OFF" && (item.wageClass ? `class ${WAGE_CLASS_LABELS[item.wageClass]}` : "no class yet"), item.enteredBy && `entered by ${item.enteredBy.name}`].filter(Boolean).join(" · ")}
            </p>
            <p className="whitespace-pre-line break-words text-sm text-muted-foreground">{item.agreement}</p>
            {item.closedReason && <p className="whitespace-pre-line break-words text-sm text-muted-foreground">{`Closed: ${item.closedReason}`}</p>}
            {item.history.length > 0 && (
              <details className="group">
                <summary className="focus-ring flex min-h-[44px] cursor-pointer list-none items-center gap-2 rounded text-sm font-medium"><ChevronRight className="h-4 w-4 shrink-0 motion-safe:transition-transform group-open:rotate-90" aria-hidden="true" />History</summary>
                <ul className="grid gap-1 text-sm">{item.history.map((h, i) => <li key={`${h.month}-${i}`}>{`${monthName(h.month)}: taken ${inr(h.taken)}, interest ${inr(h.interest)}, open ${inr(h.open)}`}</li>)}</ul>
              </details>
            )}
            {mayPrepare && item.state === "ACTIVE" && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" className="min-h-[44px]" aria-label={`Change ${item.label} of ${item.person?.name}`} onClick={() => { write.clear(); setEditing({ item }); }}>Change</Button>
                <Button variant="ghost" className="min-h-[44px]" aria-label={`Close ${item.label} of ${item.person?.name}`} onClick={() => { write.clear(); setEditing({ close: item }); }}>Close</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {list.data && (list.data.total > HR_SALARY_PAGE || page > 1) && <Pager page={page} total={list.data.total} size={HR_SALARY_PAGE} onPage={setPage} />}
      {editing && "item" in editing && (
        <ItemSheet
          kind={kind}
          item={editing.item}
          saving={write.pending}
          problem={write.problem}
          onClose={close}
          onSave={(body) => write.run(() => (editing.item ? hrSalaryApi.changeItem(path, editing.item.id, editing.item.version, body) : hrSalaryApi.addItem(path, body)), done)}
        />
      )}
      {editing && "close" in editing && (
        <ReasonSheet title={`Close ${editing.close.label}`} description={isBonus(editing.close) ? "The bonus is not paid then. Whoever closes it can't approve the next salary run." : "The rest is not taken or paid any more."} label="Why" action="Close it" saving={write.pending} problem={write.problem} onClose={close} onSubmit={(reason) => write.run(() => hrSalaryApi.closeItem(path, editing.close.id, editing.close.version, reason), done)} />
      )}
    </section>
  );
}

function changeHint(item: HrSalaryItemView | null): string | undefined {
  if (!item) return undefined;
  return isBonus(item) ? "An approved statutory bonus: only its month can change. Whoever moves it to a later month can't approve the next salary run." : "Once an approved run has used it, only the instalment of a loan can change.";
}

function ItemSheet({ kind, item, saving, problem, onClose, onSave }: Readonly<{ kind: HrSalaryItemKind; item: HrSalaryItemView | null; saving: boolean; problem: string | null; onClose: () => void; onSave: (body: unknown) => void }>) {
  const [person, setPerson] = useState<PickedPerson | null>(item?.person ? { id: item.person.id, name: item.person.name } : null);
  const [d, setD] = useState({
    month: item?.month ?? thisMonth(),
    label: item?.label ?? "",
    amount: item?.amount ?? "",
    agreement: item?.agreement ?? "",
    instalment: item?.instalment ?? "",
    yearlyInterestPercent: item?.yearlyInterestPercent ?? "",
    ground: item?.ground ?? ""
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const once = kind === "ONE_OFF";
  const lines = useQuery({ queryKey: [...HR_SALARY_KEY, "pay-lines", d.month], queryFn: () => hrSalaryApi.payLines(d.month), enabled: once && d.month !== "", ...SALARY_QUERY });
  const line = lines.data?.items.find((l) => hrSalaryPartKey(l.name) === hrSalaryPartKey(d.label));
  const set = (patch: Partial<typeof d>) => setD((now) => ({ ...now, ...patch }));
  const submit = () => {
    const common = { userId: person?.id ?? "", month: d.month, label: d.label, amount: d.amount.trim(), agreement: d.agreement };
    let body: Record<string, unknown> = common;
    if (kind === "LOAN") body = { ...common, instalment: d.instalment.trim(), yearlyInterestPercent: d.yearlyInterestPercent.trim() || null };
    if (kind === "RECOVERY") body = { ...common, ground: d.ground };
    const parsed = hrSalaryItemSchemas[kind].safeParse(body);
    if (parsed.success) {
      setErrors({});
      return onSave(parsed.data);
    }
    const found = fieldErrors(parsed.error.issues);
    if (found.userId) found.userId = "Choose a person.";
    if (found.ground) found.ground = "Choose a ground.";
    setErrors(found);
  };
  const text = (key: "label" | "amount" | "instalment" | "yearlyInterestPercent", label: string, help?: string, required = true) => (
    <HrField label={label} required={required} error={errors[key]} help={help}>{(p) => <Input {...p} className="min-h-[44px]" inputMode={key === "label" ? "text" : "decimal"} maxLength={60} value={d[key]} onChange={(e) => set({ [key]: e.target.value })} />}</HrField>
  );
  return (
    <HrSheetForm title={item ? `Change ${item.label}` : `Add a ${KIND_LABELS[kind].one}`} description={changeHint(item)} saving={saving} problem={problem} onClose={onClose} onSubmit={submit}>
      {item ? <p className="text-sm font-medium">{item.person?.name}</p> : <SalaryPerson value={person} onChange={setPerson} error={errors.userId} />}
      <HrField label="First month" required error={errors.month}>{(p) => <Input {...p} type="month" className="min-h-[44px]" value={d.month} onChange={(e) => set({ month: e.target.value })} />}</HrField>
      {!once && text("label", "Name", NAME_READ)}
      {once && (
        <HrField label="Name" required error={errors.label} help={`Use the name of an approved pay line: it gives the class. ${NAME_READ}`}>
          {(p) => (
            <>
              <Input {...p} className="min-h-[44px]" maxLength={60} list="salary-once-lines" value={d.label} onChange={(e) => set({ label: e.target.value })} />
              <datalist id="salary-once-lines">{lines.data?.items.filter((l) => l.wageClass).map((l) => <option key={l.name} value={l.name}>{classText(l)}</option>)}</datalist>
            </>
          )}
        </HrField>
      )}
      {once && lines.data && d.label.trim() !== "" && <p role="status" className="text-xs text-muted-foreground">{line ? `${classText(line)}.` : "No pay line has this name."}</p>}
      {text("amount", "Amount in rupees")}
      {kind === "LOAN" && text("instalment", "Instalment each month, in rupees")}
      {kind === "LOAN" && text("yearlyInterestPercent", "Interest a year, percent", "Empty: no interest.", false)}
      {kind === "RECOVERY" && (
        <HrField label="Ground" required error={errors.ground}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={d.ground} onChange={(e) => set({ ground: e.target.value })}>
              <option value="">Choose…</option>
              {hrSalaryRecoveryGrounds.map((g) => <option key={g} value={g}>{RECOVERY_LABELS[g]}</option>)}
            </select>
          )}
        </HrField>
      )}
      <HrField label="What it is based on" required error={errors.agreement} help="The written agreement, order or decision.">{(p) => <Input {...p} className="min-h-[44px]" maxLength={500} value={d.agreement} onChange={(e) => set({ agreement: e.target.value })} />}</HrField>
    </HrSheetForm>
  );
}
