/** "Export HR record" on a person's page (hr:view): the HR edition as JSON or PDF. A fetch + blob save, never a link. */
import { Download } from "lucide-react";
import { useRef, useState } from "react";
import type { HrExportFormat } from "@timesheet/shared";
import { EXPORT_TOO_MANY, HR_CANDIDATE_EXPORT_NOTE, HR_EXPORT_RECORD_NOTE, offboardingServerMessage } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrExportApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { toast } from "../ui/toaster";

export function HrExportRecordMenu({ userId, candidate = false }: Readonly<{ userId: string; candidate?: boolean }>) {
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const idleLabel = candidate ? "Download candidate data" : "Export HR record";
  const download = async (format: HrExportFormat) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await (candidate ? hrExportApi.candidate(userId, format) : hrExportApi.person(userId, format));
      toast.success("The download has started.");
    } catch (err) {
      const status = (err as { response?: { status?: number } } | null)?.response?.status;
      toast.error(status === 429 ? EXPORT_TOO_MANY : offboardingServerMessage(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="min-h-[44px]" disabled={busy}>
          <Download className="h-4 w-4" aria-hidden="true" />
          {busy ? "Preparing..." : idleLabel}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-[18rem]">
        <DropdownMenuLabel className="whitespace-normal font-normal normal-case tracking-normal text-muted-foreground">{candidate ? HR_CANDIDATE_EXPORT_NOTE : HR_EXPORT_RECORD_NOTE}</DropdownMenuLabel>
        <DropdownMenuItem className="min-h-[44px]" onSelect={() => runInBackground(download("json"))}>
          Download as JSON
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-[44px]" onSelect={() => runInBackground(download("pdf"))}>
          Download as PDF
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
