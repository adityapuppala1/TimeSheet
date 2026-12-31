/**
 * Side by side with the payroll provider: a CSV read in the browser, compared by the server, stored nowhere. An explanation holds for one
 * result and one amount of the provider, so it is sent with that amount, and the counts are always the server's.
 */
import Papa from "papaparse";
import { useState } from "react";
import { HR_SALARY_NOT_IN_FILE_NOTE, type HrSalaryComparison, type HrSalaryRunView } from "@timesheet/shared";
import { COMPARE_LABELS, compareRows, inr, people } from "../../lib/hr-salary";
import { hrSalaryApi } from "../../services/hr-salary-api";
import { useHrWrite } from "../joining/use-hr-write";
import { RTable, type Column } from "../pay/pay-ui";
import { NoteBox } from "../exit-work/exit-ui";
import { HR_CARD_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Problem, ReasonSheet } from "./salary-ui";

type Difference = HrSalaryComparison["differences"][number];
type Missing = HrSalaryComparison["missing"][number];
type Noting = { userId: string; code: string; title: string; label: string; note: string | null; provider?: string };

const noting = (d: Difference): Noting => ({ userId: d.userId, code: `COMPARE_${d.field}`, title: `${COMPARE_LABELS[d.field]} of ${d.name}`, label: "Why the two differ", note: d.note, provider: d.provider });
const notingMissing = (m: Missing): Noting => ({ userId: m.userId, code: HR_SALARY_NOT_IN_FILE_NOTE, title: `${m.name} is not in the file`, label: "Why they are not in the file", note: m.note });

/** Never "all the same" while something has no explanation or was not compared. */
function verdict({ counts, differences, missing, same }: HrSalaryComparison): string[] {
  const { unexplained, notCompared } = counts;
  const lines: string[] = [];
  if (unexplained > 0) lines.push(`${unexplained} ${unexplained === 1 ? "difference has" : "differences have"} no explanation.`);
  if (notCompared > 0) lines.push(`${notCompared} ${notCompared === 1 ? "row of the file was" : "rows of the file were"} not compared.`);
  if (lines.length > 0) return lines;
  if (differences.length + missing.length > 0) return ["Every difference has an explanation."];
  return [same > 0 ? "All the same." : "Nothing was compared."];
}

export function RunCompare({ run, mayNote, onRun }: Readonly<{ run: HrSalaryRunView; mayNote: boolean; onRun: (next: HrSalaryRunView) => void }>) {
  const [file, setFile] = useState<ReturnType<typeof compareRows> | null>(null);
  const [answer, setAnswer] = useState<HrSalaryComparison | null>(null);
  const [asking, setAsking] = useState<Noting | null>(null);
  const write = useHrWrite<HrSalaryComparison>("The file could not be compared.");
  const noteWrite = useHrWrite<HrSalaryRunView>("The explanation could not be saved.");
  const choose = (chosen: File | undefined) => {
    setAnswer(null);
    write.clear();
    if (!chosen) return setFile(null);
    Papa.parse<string[]>(chosen, { skipEmptyLines: true, complete: (parsed) => setFile(compareRows(parsed.data)) });
  };
  const compare = () => write.run(() => hrSalaryApi.compare(run.id, file!.rows), setAnswer);
  const explain = (what: Noting) => {
    noteWrite.clear();
    setAsking(what);
  };
  const explainButton = (what: Noting) =>
    mayNote && <Button variant="outline" className="min-h-[44px]" aria-label={`${what.note ? "Change" : "Explain"} ${what.title}`} onClick={() => explain(what)}>{what.note ? "Change" : "Explain"}</Button>;
  const columns: Column<Difference>[] = [
    { head: "Person", cell: (d) => <span className="font-medium">{d.name}</span> },
    { head: "Figure", cell: (d) => COMPARE_LABELS[d.field] },
    { head: "Here", right: true, cell: (d) => <span className="tabular-nums">{inr(d.here)}</span> },
    { head: "Provider", right: true, cell: (d) => <span className="tabular-nums">{inr(d.provider)}</span> },
    {
      head: "Explanation",
      cell: (d) => (
        <>
          <p className="break-words text-xs">{d.note ?? "None yet."}</p>
          {d.note && !d.explained && <p className="break-words text-xs font-medium">Written for another result or amount, so it counts as no explanation.</p>}
          {explainButton(noting(d))}
        </>
      )
    }
  ];
  const saveNote = (what: Noting, text: string) =>
    noteWrite.run(() => hrSalaryApi.note(run.id, what.userId, { seen: run.seen, code: what.code, note: text, ...(what.provider === undefined ? {} : { provider: what.provider }) }), (next) => {
      onRun(next);
      setAsking(null);
      // The server says what counts as explained now.
      compare();
    });
  return (
    <section aria-label="Compare with the payroll provider" className={HR_CARD_CLASS}>
      <h2 className="text-base font-semibold">Compare with your provider's file</h2>
      <p className="text-sm text-muted-foreground">{`A CSV with a column Email or Employee ID, and any of: ${Object.values(COMPARE_LABELS).join(", ")}. The file is read here and not stored.`}</p>
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <div className="grid min-w-0 gap-1">
          <Label htmlFor="salary-compare">Provider file (CSV)</Label>
          <Input id="salary-compare" type="file" accept=".csv,text/csv" className="min-h-[44px]" onChange={(e) => choose(e.target.files?.[0])} />
        </div>
        <Button className="min-h-[44px]" disabled={!file || file.problems.length > 0} aria-disabled={write.pending || undefined} onClick={compare}>{write.pending ? "Comparing…" : "Compare"}</Button>
      </div>
      {file?.problems.map((p) => <Problem key={p} text={p} />)}
      <Problem text={write.problem} />
      {answer && (
        <div className="grid min-w-0 gap-3">
          <div role="status" className="grid min-w-0 gap-1">
            <p className="text-sm">{`${people(answer.people)} compared: ${answer.same} the same, ${answer.differences.length} ${answer.differences.length === 1 ? "difference" : "differences"}.`}</p>
            <p className="text-sm font-semibold">{verdict(answer).join(" ")}</p>
          </div>
          {answer.unknownRows.length > 0 && <p className="break-words text-sm text-muted-foreground">{`Rows not matched: ${answer.unknownRows.slice(0, 30).join(", ")}.`}</p>}
          {answer.settled.length > 0 && <p className="break-words text-sm text-muted-foreground">{`Paid by a final settlement, so not compared: ${answer.settled.slice(0, 30).map((s) => s.name + " (row " + s.row + ")").join(", ")}.`}</p>}
          {answer.ownRow !== null && <p className="break-words text-sm text-muted-foreground">{`Row ${answer.ownRow} is your own and was not compared. Another person has to do it.`}</p>}
          {answer.differences.length > 0 && <RTable label="Differences" columns={columns} rows={answer.differences} keyOf={(d) => `${d.userId}|${d.field}`} all />}
          {answer.missing.length > 0 && (
            <div className="grid min-w-0 gap-1">
              <h3 className="text-sm font-semibold">{`In the run and not in the file: ${people(answer.missing.length)}`}</h3>
              <ul aria-label="In the run and not in the file" className="grid min-w-0 divide-y divide-border">
                {answer.missing.map((m) => (
                  <li key={m.userId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium">{m.name}</p>
                      <p className="break-words text-xs">{m.note ?? "No explanation yet."}</p>
                    </div>
                    {explainButton(notingMissing(m))}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!mayNote && answer.counts.unexplained > 0 && <NoteBox>Explanations are written by whoever prepares salary, while the run is worked out and not sent.</NoteBox>}
        </div>
      )}
      {asking && <ReasonSheet title={asking.title} description="Don't write amounts in it." label={asking.label} action="Save" optional initial={asking.note ?? ""} saving={noteWrite.pending} problem={noteWrite.problem} onClose={() => setAsking(null)} onSubmit={(text) => saveNote(asking, text)} />}
    </section>
  );
}
