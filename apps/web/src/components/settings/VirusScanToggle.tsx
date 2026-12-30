/**
 * The malware-scanning switch of Workspace settings, with its own test beside it.
 *
 * THE TEST BUTTON IS NOT A CONVENIENCE. This setting fails CLOSED: with it on and no working scanner,
 * every upload in the workspace is refused. The server runs the same test before it switches scanning on.
 */
import { useMutation } from "@tanstack/react-query";
import { Check, ShieldAlert, ShieldCheck, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { serverMessage } from "../../lib/payroll";
import { settingsApi, type VirusScannerTest } from "../../services/api";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";

function TestResult({ result }: { result: VirusScannerTest }) {
  const Icon = result.ok ? Check : TriangleAlert;
  const notes = result.notes ?? [];
  return (
    <div role="status" className="grid gap-2 text-xs leading-5">
      <p className={`flex items-start gap-1.5 ${result.ok ? "text-success" : "text-destructive"}`}>
        <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 break-words">
          {result.message}
          {result.version ? ` (${result.version})` : ""}
        </span>
      </p>
      {notes.length > 0 && (
        <div className="rounded-md bg-warning/10 px-3 py-2 text-warning-ink">
          <p className="font-medium">To make it better</p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

interface VirusScanToggleProps {
  /** undefined while the setting is loading: nothing is claimed about it. */
  enabled: boolean | undefined;
  readOnly: boolean;
  /** The change is being saved (the server tests the scanner first, which takes a few seconds). */
  saving: boolean;
  onToggle: (value: boolean) => void;
}

export function VirusScanToggle({ enabled, readOnly, saving, onToggle }: VirusScanToggleProps) {
  const [result, setResult] = useState<VirusScannerTest | null>(null);
  const test = useMutation({
    mutationFn: () => settingsApi.testVirusScanner(),
    onSuccess: setResult,
    onError: (error) => setResult({ ok: false, message: serverMessage(error, "The check itself couldn't run. Try again.") })
  });

  return (
    <div className="grid gap-3 rounded-lg border border-border bg-muted/30 p-4">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <Label htmlFor="virus-scan-switch">Scan uploads for malware</Label>
          <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
            Needs a ClamAV scanner this server can reach. With it on, a file that cannot be scanned is{" "}
            <strong>refused rather than stored</strong>. That includes files with a password, because no scanner can look
            inside them. TimeSphere tests the scanner before it switches this on.
          </p>
        </div>
        <Switch id="virus-scan-switch" checked={enabled ?? false} disabled={readOnly || saving || enabled === undefined} onCheckedChange={onToggle} />
      </div>

      {enabled === false && (
        <p className="flex items-start gap-2 rounded-md bg-warning/10 px-3 py-2 text-xs leading-5 text-warning-ink">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          Uploads in this workspace are not being checked for malware.
        </p>
      )}

      <div>
        <Button variant="outline" className="min-h-11 aria-disabled:opacity-60" disabled={readOnly} aria-disabled={test.isPending || undefined} onClick={() => !test.isPending && test.mutate()}>
          <ShieldCheck className="h-3.5 w-3.5" />
          {test.isPending ? "Testing…" : "Test the scanner"}
        </Button>
      </div>
      {result && <TestResult result={result} />}

      {/* Said plainly, because "we scan uploads" is routinely over-read. */}
      <p className="text-xs leading-5 text-muted-foreground">
        A scanner catches known malware. It does not make an HTML file safe: that is handled separately, by the list of
        allowed file types and by serving every file as a download, never as a page.
      </p>
    </div>
  );
}
