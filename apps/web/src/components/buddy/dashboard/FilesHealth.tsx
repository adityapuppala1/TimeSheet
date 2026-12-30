/** WHAT: file sharing and its virus scanner, on the dashboard: does it check, what waits, and the space files take. Totals only. */
import { Clock, FileCheck2, FileX2, HardDrive, ShieldCheck } from "lucide-react";
import type { BuddyFilesHealth, BuddyScannerState } from "@timesheet/shared";
import { figureText, momentText, NOT_KNOWN } from "../../../lib/buddy-dashboard";
import { sizeText } from "../../../lib/buddy/files";
import { StatCard } from "../../ui/stat-card";

export const SCANNER_WORDS: Record<BuddyScannerState, string> = { OK: "Working", AWAY: "Can't be reached", FAILED: "Not working", UNKNOWN: "Not checked yet" };

const icon = (Icon: typeof Clock) => <Icon className="h-4 w-4" aria-hidden="true" />;

const waitingNone = (waiting: BuddyFilesHealth["waiting"]) => (waiting === 0 ? "Nothing waits." : undefined);

export function FilesFigures({ files }: Readonly<{ files: BuddyFilesHealth }>) {
  const bad = files.scanner === "AWAY" || files.scanner === "FAILED";
  return (
    <section aria-label="Files" className="grid min-w-0 gap-2">
      <h4 className="font-semibold">Files</h4>
      <div className="grid min-w-0 grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        <StatCard label="Virus scanner" icon={icon(ShieldCheck)} value={SCANNER_WORDS[files.scanner]} tone={bad ? "destructive" : "default"} hint={files.message ?? (files.checkedAt ? `Checked ${momentText(files.checkedAt)}.` : undefined)} />
        <StatCard label="Virus definitions" icon={icon(ShieldCheck)} value={files.definitionsAt ? momentText(files.definitionsAt) : NOT_KNOWN} />
        <StatCard label="Waiting to be checked" icon={icon(Clock)} value={figureText(files.waiting)} hint={files.oldestWaitingAt ? `The oldest since ${momentText(files.oldestWaitingAt)}.` : waitingNone(files.waiting)} />
        <StatCard label="Sent today" icon={icon(FileCheck2)} value={figureText(files.sentToday)} />
        <StatCard label="Refused today" icon={icon(FileX2)} value={figureText(files.refusedToday)} />
        <StatCard label="Space used by files" icon={icon(HardDrive)} value={sizeText(files.usedBytes)} hint={`Of ${sizeText(files.limitBytes)} in your plan.`} />
      </div>
    </section>
  );
}
