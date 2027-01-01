/** The last thing on "Me": which app and which workspace this is, to read out or copy when something does not work. */
import { useQuery } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { phoneAppVersion, versionVerdict } from "../../../lib/phone-app-version";
import { runInBackground } from "../../../lib/run-in-background";
import { systemApi, type SystemVersion } from "../../../services/api";
import { Card } from "../../ui/card";

const moment = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

function lines(workspace: SystemVersion | undefined) {
  const app = phoneAppVersion(navigator.userAgent);
  const rows: { name: string; value: string; notes: string[] }[] = [];
  if (app) {
    const notes = [app.builtAt && `Made ${moment(app.builtAt)}.`, workspace && versionVerdict(app.version, workspace.version)];
    rows.push({ name: "Phone app", value: app.build ? `${app.version}, build ${app.build}` : app.version, notes: notes.filter((note): note is string => Boolean(note)) });
  }
  if (workspace) rows.push({ name: "Workspace", value: workspace.gitSha ? `${workspace.version}, ${workspace.gitSha.slice(0, 7)}` : workspace.version, notes: [] });
  return rows;
}

export function AppVersion() {
  const { data } = useQuery({ queryKey: ["system", "version"], queryFn: systemApi.version, staleTime: 60_000 });
  const [copied, setCopied] = useState(false);
  const rows = lines(data);
  if (rows.length === 0) return null;
  const copy = async () => {
    await navigator.clipboard.writeText(rows.map((row) => [`${row.name} ${row.value}`, ...row.notes].join(". ")).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <section className="grid gap-2">
      <h2 className="px-1 text-base font-bold">Version</h2>
      <Card className="flex items-start gap-3 p-3">
        <dl className="grid min-w-0 flex-1 gap-2 text-sm">
          {rows.map((row) => (
            <div key={row.name}>
              <dt className="text-xs text-muted-foreground">{row.name}</dt>
              <dd className="break-words font-semibold tabular-nums">{row.value}</dd>
              {row.notes.map((note) => <dd key={note} className="text-xs text-muted-foreground">{note}</dd>)}
            </div>
          ))}
        </dl>
        <button type="button" className="focus-ring grid size-12 shrink-0 place-items-center rounded-full text-muted-foreground" aria-label={copied ? "Copied" : "Copy the version"} onClick={() => runInBackground(copy())}>
          {copied ? <Check aria-hidden="true" className="size-5" /> : <Copy aria-hidden="true" className="size-5" />}
        </button>
      </Card>
    </section>
  );
}
