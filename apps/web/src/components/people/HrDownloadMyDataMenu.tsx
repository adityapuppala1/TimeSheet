/** "Download my data": the person's own HR record as JSON or PDF. A fetch + blob save, never a link (D12, D17). */
import { Download } from "lucide-react";
import { useRef, useState } from "react";
import type { HrExportFormat } from "@timesheet/shared";
import { EXPORT_HELP, EXPORT_TOO_MANY, offboardingServerMessage } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrExportApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { toast } from "../ui/toaster";

export function HrDownloadMyDataMenu() {
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const download = async (format: HrExportFormat) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await hrExportApi.mine(format);
      toast.success("Your download has started.");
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
          {busy ? "Preparing..." : "Download my data"}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-[18rem]">
        <DropdownMenuLabel className="whitespace-normal font-normal normal-case tracking-normal text-muted-foreground">{EXPORT_HELP}</DropdownMenuLabel>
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
