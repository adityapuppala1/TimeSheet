/**
 * The confirmation before approval: the totals and the changes once more. It approves the run as it was when this opened (its `seen`
 * and fingerprint), so figures that changed since are refused by the server instead of being approved unread.
 */
import { useState } from "react";
import { Link } from "react-router";
import { HR_SALARY_CLOSED_LABELS, HR_SALARY_BONUS_PART, HR_SALARY_FLAG_LABELS, type HrSalaryClosed, type HrSalaryClosedBonus, type HrSalaryRunView, type HrSalaryUndecided } from "@timesheet/shared";
import { dayName, hasAmount, inr, monthName, people, reasonText, sortUnusual } from "../../lib/hr-salary";
import { HR_CARD_CLASS } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { Button } from "../ui/button";
import { ApprovalEnded, Check, Facts, FoldList, Problem, TrialNote } from "./salary-ui";

export function totalsRows(run: Pick<HrSalaryRunView, "counts" | "totals">) {
  const t = run.totals;
  if (!t) return [];
  return [
    { name: "People in the run", value: String(run.counts.OK) },
    { name: "Gross pay", value: inr(t.gross) },
    { name: "Repaid expenses", value: inr(t.expenses) },
    ...(hasAmount(t.returned) ? [{ name: "Contributions given back", value: inr(t.returned) }] : []),
    { name: "Deductions", value: inr(t.deductions) },
    { name: "Net pay", value: inr(t.netPay), strong: true },
    { name: "Employer's contributions, paid on top", value: inr(t.employerCosts) },
    { name: "Owed by people", value: inr(t.owed) }
  ];
}

const CLOSED_KINDS: Record<HrSalaryClosed["kind"], string> = { LOAN: "Loan", RECOVERY: "Recovery", OVERPAYMENT: "Overpayment", CONTRIBUTIONS: "Missed contributions" };
/** A loan or recovery goes by its name; a correction by its month. */
const closedName = (c: HrSalaryClosed): string =>
  c.kind === "LOAN" || c.kind === "RECOVERY" ? `${CLOSED_KINDS[c.kind]} "${c.label}"` : `${CLOSED_KINDS[c.kind]} of ${monthName(c.label)}`;

/** A payment made once has the pay line's name; another name follows it. */
const bonusName = (b: HrSalaryClosedBonus): string => (b.label === HR_SALARY_BONUS_PART ? b.label : [HR_SALARY_BONUS_PART, `"${b.label}"`].join(" "));
export const thrownAway = (by: string | null, at: string | null): string => ["Thrown away", by && `by ${by}`, at && `on ${dayName(at)}`].filter(Boolean).join(" ") + ".";
/** How an entry of `earlier` stopped standing: the decision was changed, or everything was thrown away. */
export function endedText(by: string | null, at: string | null, replacedBy?: string | null, replacedAt?: string | null): string {
  if (!replacedAt) return thrownAway(by, at);
  const words = ["Changed", replacedBy && `by ${replacedBy}`, `on ${dayName(replacedAt)}`].filter(Boolean).join(" ");
  return `${words}.`;
}
/** Decisions since the last approved run that take money off somebody's debt. Whoever made one can't approve this run. */
export function ClosedList({ closed, bonuses = [] }: Readonly<{ closed: HrSalaryClosed[]; bonuses?: HrSalaryClosedBonus[] }>) {
  if (closed.length === 0 && bonuses.length === 0) return null;
  return (
    <section aria-label="Closed, put off, lowered or rejected since the last approved run" className={HR_CARD_CLASS}>
      <h2 className="text-base font-semibold">Closed, put off, lowered or rejected since the last approved run</h2>
      <ul className="grid min-w-0 divide-y divide-border text-sm">
        {closed.map((c) => (
          <li key={`${c.userId}|${c.kind}|${c.how}|${c.label}|${c.at}`} className="break-words py-2">
            <p className="font-medium">{`${c.name}: ${closedName(c)}`}</p>
            <p className="text-xs text-muted-foreground">{`${HR_SALARY_CLOSED_LABELS[c.how]}. Decided by ${c.by} on ${dayName(c.at)}.`}</p>
          </li>
        ))}
        {bonuses.map((b) => (
          <li key={`${b.userId}|${b.how}|${b.at}`} className="break-words py-2">
            <p className="font-medium">{`${b.name}: ${bonusName(b)}`}</p>
            <p className="text-xs text-muted-foreground">{[`${HR_SALARY_CLOSED_LABELS[b.how]}. Decided by ${b.by} on ${dayName(b.at)}.`, b.reason && `Why: ${b.reason}`].filter(Boolean).join(" ")}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Who was left out before, in runs of this month that were thrown away or by decisions that were changed: the approver must still see it. */
export function EarlierRuns({ earlier }: Readonly<{ earlier: NonNullable<HrSalaryRunView["earlier"]> }>) {
  if (earlier.length === 0) return null;
  const title = earlier.some((r) => r.replacedAt) ? "Left out before" : "Left out of a run that was thrown away";
  return (
    <section aria-label={title} className={HR_CARD_CLASS}>
      <h2 className="text-base font-semibold">{title}</h2>
      {earlier.map((r) => (
        <div key={`${r.id}|${r.replacedAt ?? ""}`} className="grid min-w-0 gap-1">
          <p className="break-words text-sm text-muted-foreground">{endedText(r.discardedBy, r.discardedAt, r.replacedBy, r.replacedAt)}</p>
          <FoldList
            label="Left out before"
            className="divide-y divide-border text-sm"
            rows={r.leftOut.map((l) => (
              <li key={l.userId} className="break-words py-2">
                <p className="font-medium">{`${l.name}: ${l.reason}`}</p>
                <p className="text-xs text-muted-foreground">{`Left out by ${l.by}.`}</p>
              </li>
            ))}
          />
        </div>
      ))}
    </section>
  );
}

/** Corrections that would take something back or make missed contributions, and that nobody has decided. */
export function UndecidedList({ undecided }: Readonly<{ undecided: HrSalaryUndecided[] }>) {
  if (undecided.length === 0) return null;
  return (
    <section aria-label="Corrections nobody has decided" className={HR_CARD_CLASS}>
      <h2 className="text-base font-semibold">Corrections nobody has decided</h2>
      <p className="text-sm text-muted-foreground">They are not in this run.</p>
      <ul className="grid min-w-0 divide-y divide-border text-sm">
        {undecided.map((u) => (
          <li key={`${u.userId}|${u.kind}|${u.forMonth}`} className="break-words py-2">{`${u.name}: ${CLOSED_KINDS[u.kind].toLowerCase()} of ${monthName(u.forMonth)}`}</li>
        ))}
      </ul>
      <Link className="focus-ring inline-flex min-h-[44px] items-center justify-self-start rounded text-sm font-medium underline" to="/app/people/salary?tab=corrections">Open Corrections</Link>
    </section>
  );
}

export function ApproveSheet({ run, saving, problem, onClose, onApprove }: Readonly<{ run: HrSalaryRunView; saving: boolean; problem: string | null; onClose: () => void; onApprove: (seen: number, fingerprint: string) => void }>) {
  const [shown] = useState(run);
  const [read, setRead] = useState(false);
  return (
    <HrSheet
      open
      onOpenChange={(o) => !o && !saving && onClose()}
      title={`Approve ${monthName(shown.month)}?`}
      description="An approved run can't be changed. A mistake found later is corrected in a later month."
      footer={
        <>
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button type="button" className="min-h-[44px]" disabled={!read || saving || !shown.fingerprint} onClick={() => onApprove(shown.seen, shown.fingerprint ?? "")}>
            {saving ? "Approving…" : "Approve these figures"}
          </Button>
        </>
      }
    >
      <div className="grid min-w-0 gap-4">
        <TrialNote text={shown.notChecked} />
        <ApprovalEnded text={shown.approvalEnded} />
        <Problem text={problem} />
        <Facts label="Totals to approve" rows={totalsRows(shown)} />
        {shown.leftOut.length > 0 && (
          <section className="grid min-w-0 gap-1">
            <h3 className="text-sm font-semibold">{`Left out: ${people(shown.leftOut.length)}`}</h3>
            <FoldList label="Left out" className="gap-1 text-sm" rows={shown.leftOut.map((p) => <li key={p.userId} className="break-words">{`${p.name}: ${p.reason}`}</li>)} />
          </section>
        )}
        <EarlierRuns earlier={shown.earlier ?? []} />
        <ClosedList closed={shown.closed} bonuses={shown.closedBonuses} />
        <UndecidedList undecided={shown.undecided} />
        <section className="grid min-w-0 gap-1">
          <h3 className="text-sm font-semibold">{`Changes compared with last month (${shown.unusual.length})`}</h3>
          {shown.unusual.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing unusual was found.</p>
          ) : (
            <ul className="grid min-w-0 divide-y divide-border text-sm">
              {sortUnusual(shown.unusual).map((u) => (
                <li key={`${u.userId}|${u.flag}`} className="break-words py-2">
                  <p className="font-medium">{`${u.name}: ${HR_SALARY_FLAG_LABELS[u.flag]}`}</p>
                  {u.detail && <p>{u.detail}</p>}
                  <p className="text-xs text-muted-foreground">{[reasonText(u), u.note && `Note: ${u.note}`].filter(Boolean).join(" ")}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
        <Check label="I have checked the totals and the changes." checked={read} onChange={setRead} />
      </div>
    </HrSheet>
  );
}
