/** The dry-run / applied result of a data transfer: a summary line and a row table. Shared by the upload flow and the AI draft dialog. */
import { Badge } from "../../components/ui/badge";
import type { TransferResult, TransferRow } from "../../services/attendance-api";

export const ACTION_VARIANT: Record<TransferRow["action"], "success" | "info" | "muted" | "warning"> = { CREATE: "success", UPDATE: "info", ADJUST: "info", UNCHANGED: "muted", SKIP: "warning" };

export const serverMessage = (err: unknown, fallback: string) => {
  const message = (err as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
  return typeof message === "string" && message ? message : fallback;
};

export function ResultSummary({ result }: Readonly<{ result: TransferResult }>) {
  const c = result.counts;
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs">
      <Badge variant={result.dryRun ? "info" : "success"}>{result.dryRun ? "Preview: nothing changed yet" : "Applied"}</Badge>
      <span>{c.total} rows</span>
      <span>{c.applied} {result.dryRun ? "would change" : "applied"}</span>
      <span>{c.unchanged} unchanged</span>
      <span>{c.skipped} skipped</span>
      <span className={c.errors > 0 ? "font-medium text-destructive" : undefined}>{c.errors} with errors</span>
    </p>
  );
}

export function ResultTable({ rows }: Readonly<{ rows: TransferRow[] }>) {
  if (rows.length === 0) return <p className="text-xs text-muted-foreground">The file has no rows.</p>;
  return (
    <div className="max-h-80 min-w-0 overflow-auto rounded-md border border-border">
      <table className="w-full min-w-[34rem] text-left text-xs">
        <thead className="sticky top-0 bg-muted text-muted-foreground">
          <tr>
            <th scope="col" className="px-2 py-1.5 font-medium">Line</th>
            <th scope="col" className="px-2 py-1.5 font-medium">Subject</th>
            <th scope="col" className="px-2 py-1.5 font-medium">Action</th>
            <th scope="col" className="px-2 py-1.5 font-medium">Detail</th>
            <th scope="col" className="px-2 py-1.5 font-medium">Errors</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${i}-${r.line}`} className="border-t border-border align-top">
              <td className="px-2 py-1.5 tabular-nums">{r.line}</td>
              <td className="min-w-0 break-words px-2 py-1.5 font-medium [overflow-wrap:anywhere]">{r.subject}</td>
              <td className="px-2 py-1.5">
                <Badge variant={ACTION_VARIANT[r.action]}>{r.action.toLowerCase()}</Badge>
              </td>
              <td className="min-w-0 break-words px-2 py-1.5 text-muted-foreground [overflow-wrap:anywhere]">{r.detail}</td>
              <td className="min-w-0 break-words px-2 py-1.5 text-destructive [overflow-wrap:anywhere]">{r.errors.join(" ")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
