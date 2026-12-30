/** Earlier employers HR has checked and the person wants out: each beside what is to take its place. Its figures count until HR decides. */
import type { ReactNode } from "react";
import type { HrSalaryPreviousLeaving, HrSalaryPreviousView } from "@timesheet/shared";

export function LeavingList({ leaving, previous, changeTitle, checked, change }: Readonly<{
  leaving: readonly HrSalaryPreviousLeaving[];
  previous: readonly HrSalaryPreviousView[];
  changeTitle: string;
  /** The card of the figures that count, and of those that are to replace them. */
  checked: (line: HrSalaryPreviousLeaving) => ReactNode;
  change: (line: HrSalaryPreviousView) => ReactNode;
}>) {
  if (leaving.length === 0) return null;
  return (
    <div className="grid min-w-0 gap-2">
      <p className="text-sm font-semibold">To be taken out or replaced</p>
      <ul aria-label="To be taken out or replaced" className="grid min-w-0 gap-3">
        {leaving.map((old) => {
          const next = previous.find((p) => p.id === old.replacedBy);
          return (
            <li key={old.id} className="grid min-w-0 items-start gap-3 rounded-lg border border-dashed border-border p-2 lg:grid-cols-2">
              <div className="grid min-w-0 gap-1">
                <p className="text-sm font-medium">Counts until HR decides</p>
                <ul className="grid min-w-0">{checked(old)}</ul>
              </div>
              <div className="grid min-w-0 gap-1">
                <p className="text-sm font-medium">{next ? changeTitle : "To be taken out"}</p>
                {next ? <ul className="grid min-w-0">{change(next)}</ul> : <p className="text-sm">Nothing takes its place.</p>}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
