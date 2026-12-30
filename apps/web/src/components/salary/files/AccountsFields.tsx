/** The accounts of the journal, as the company's accounting system knows them. All together are one entry of the set-up. */
import { hrSalaryJournalGroups, type HrSalaryJournalGroup } from "@timesheet/shared";
import { HrField } from "../../people/hr-org-ui";
import { Input } from "../../ui/input";

export type AccountsDraft = Record<HrSalaryJournalGroup, string>;
const GROUPS = Object.keys(hrSalaryJournalGroups) as HrSalaryJournalGroup[];
export const accountsStart = (from?: Partial<AccountsDraft>): AccountsDraft => Object.fromEntries(GROUPS.map((g) => [g, from?.[g] ?? ""])) as AccountsDraft;
const SIDE = { DEBIT: "Usually a debit.", CREDIT: "Usually a credit." } as const;

export function AccountsFields({ value, onChange, errors }: Readonly<{ value: AccountsDraft; onChange: (v: AccountsDraft) => void; errors: Record<string, string> }>) {
  return (
    <>
      <p className="text-sm text-muted-foreground">Enter the number or name of the account for each. Leave empty what you have none for: a journal that needs it is refused and names it.</p>
      {GROUPS.map((group) => (
        <HrField key={group} label={hrSalaryJournalGroups[group].label} help={group === "OWED_BACK" ? "A credit. Empty: the account of what is owed." : SIDE[hrSalaryJournalGroups[group].side]} error={errors[`values.${group}`]}>
          {(p) => <Input {...p} className="min-h-[44px]" autoComplete="off" maxLength={80} value={value[group]} onChange={(e) => onChange({ ...value, [group]: e.target.value })} />}
        </HrField>
      ))}
    </>
  );
}
