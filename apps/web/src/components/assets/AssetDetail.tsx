/** One asset: facts, who holds it, history, and the actions the server allows. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useSearchParams, useLocation } from "react-router";
import {
  formatHrPay,
  HR_ASSET_CONDITION_LABELS,
  HR_ASSET_CONFIRM_LABELS,
  type HrAssetAction,
  type HrAssetEventKind,
  type HrAssetIssueView,
  type HrAssetView
} from "@timesheet/shared";
import { hrExpiryDay } from "../../lib/hr-documents";
import { longDay } from "../../lib/hr-requisitions";
import { assetTag } from "../../lib/hr-assets";
import { runInBackground } from "../../lib/run-in-background";
import { HR_ASSETS_KEY, hrAssetsApi } from "../../services/hr-assets-api";
import { HrProblem } from "../hiring/HrConflict";
import { Facts, Panel } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog } from "../people/hr-org-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { AssetActionSheet, type SheetAction } from "./AssetActionSheet";
import { AssetFormSheet } from "./AssetSheets";

const EVENT_LABELS: Record<HrAssetEventKind, string> = {
  ADDED: "Added",
  IMPORTED: "Imported",
  EDITED: "Changed",
  RESERVED: "Reserved",
  RELEASED: "Released",
  ISSUED: "Issued",
  CONFIRMED: "Receipt confirmed",
  PROBLEM: "A problem was reported",
  RETURNED: "Returned",
  REPAIR: "Sent to repair",
  RESTOCKED: "Back in stock",
  LOST: "Marked lost",
  RETIRED: "Retired",
  REMINDED: "Reminder sent"
};

const ACTIONS: ReadonlyArray<[HrAssetAction, string]> = [["issue", "Issue"], ["return", "Take back"], ["reserve", "Reserve"], ["release", "Release"], ["repair", "Send to repair"], ["restock", "Put back in stock"], ["lose", "Mark as lost"], ["retire", "Retire"]];

export function AssetDetail({ asset, reload }: Readonly<{ asset: HrAssetView; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const holder = (useLocation().state as { holder?: { id: string; name: string } } | null)?.holder ?? null;
  const wanted = params.get("do") as SheetAction | "remind" | null;
  const [sheet, setSheet] = useState<SheetAction | "edit" | null>(() => (wanted && wanted !== "remind" && asset.can[wanted] ? wanted : null));
  const [removing, setRemoving] = useState(false);
  const write = useHrWrite<HrAssetView | void>();
  // The sites and types to choose from come with the register: everybody who may edit may read it.
  const lists = useQuery({ queryKey: [...HR_ASSETS_KEY, "choices"], queryFn: () => hrAssetsApi.list({ view: "ALL", page: 1 }), enabled: sheet === "edit", retry: false });
  const types = lists.data?.types.some((t) => t.id === asset.type.id) ? lists.data.types : [asset.type];
  const set = (next: HrAssetView) => {
    qc.setQueryData([...HR_ASSETS_KEY, "one", asset.id], next);
    runInBackground(qc.invalidateQueries({ queryKey: [...HR_ASSETS_KEY, "list"] }));
  };
  const tag = assetTag(asset);
  const remind = () =>
    write.run(() => hrAssetsApi.remind(asset.id), (next) => {
      if (next) set(next);
      toast.success("Reminder sent.");
    });
  const facts: Array<[string, string]> = [
    ["Type", asset.type.name],
    ["Serial number", asset.serial || "None"],
    ["Condition", HR_ASSET_CONDITION_LABELS[asset.condition]],
    ["Bought on", asset.purchasedOn ? hrExpiryDay(asset.purchasedOn) : "Not known"],
    ["Warranty ends", asset.warrantyEndsOn ? hrExpiryDay(asset.warrantyEndsOn) : "None"],
    ["Site", asset.site?.name ?? "None"]
  ];
  if (asset.can.seeCost) facts.push(["Cost", asset.cost === null ? "Not known" : formatHrPay(asset.cost, asset.currency)]);
  if (asset.note) facts.push(["Note", asset.note]);
  return (
    <div className="grid min-w-0 gap-4">
      <Panel title="Asset" badge={<Badge variant={tag.tone}>{tag.text}</Badge>} actions={asset.can.edit ? <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("edit")}>Edit</Button> : undefined}>
        <Facts rows={facts} />
        <div className="flex flex-wrap gap-2">
          {ACTIONS.filter(([key]) => asset.can[key]).map(([key, label], i) => (
            <Button key={key} variant={i === 0 ? "default" : "outline"} className="min-h-[44px]" onClick={() => setSheet(key as SheetAction)}>{label}</Button>
          ))}
          {asset.can.remind && (
            <Button variant={wanted === "remind" ? "default" : "outline"} className="min-h-[44px]" disabled={write.pending} onClick={remind}>Remind</Button>
          )}
          {asset.can.remove && <Button variant="outline" className="min-h-[44px] text-destructive" onClick={() => setRemoving(true)}>Delete</Button>}
        </div>
        <HrProblem text={write.problem} onReload={write.conflict ? () => { write.clear(); runInBackground(reload()); } : undefined} />
      </Panel>
      {asset.holder && !asset.issue && (
        <Panel title="Reserved for">
          <p className="break-words text-sm">{[asset.holder.name, asset.holder.detail].filter(Boolean).join(". ")}</p>
        </Panel>
      )}
      {asset.issue && <Panel title="Held by"><IssueLines issue={asset.issue} /></Panel>}
      {asset.earlier.length > 0 && (
        <Panel title="Held before">
          <ul className="grid gap-3">{asset.earlier.map((i) => <li key={i.id}><IssueLines issue={i} /></li>)}</ul>
        </Panel>
      )}
      <Panel title="History">
        <ol className="grid gap-2">
          {asset.history.map((h, i) => (
            <li key={`${h.at}-${i}`} className="min-w-0 text-sm">
              <p className="break-words">{EVENT_LABELS[h.kind]}{h.note ? `: ${h.note}` : ""}</p>
              <p className="text-xs text-muted-foreground">{`${longDay(h.at)} · ${h.by?.name ?? "the system"}`}</p>
            </li>
          ))}
        </ol>
      </Panel>
      {sheet === "edit" && <AssetFormSheet types={types} sites={lists.data?.sites ?? []} asset={asset} seeCost={asset.can.seeCost} onClose={() => setSheet(null)} onSaved={(next) => { setSheet(null); set(next); }} />}
      {sheet !== null && sheet !== "edit" && <AssetActionSheet asset={asset} action={sheet} holder={holder} reload={reload} onClose={() => setSheet(null)} onDone={(next) => { setSheet(null); set(next); }} />}
      <HrConfirmDialog
        open={removing}
        title={`Delete ${asset.code}?`}
        body="Only an asset entered by mistake can be deleted. Anything else is retired."
        action="Delete"
        onClose={() => setRemoving(false)}
        onConfirm={() => {
          setRemoving(false);
          write.run(() => hrAssetsApi.remove(asset.id, asset.seen), () => {
            // Leave first, and never ask for the deleted asset again: its address now answers 404.
            runInBackground(Promise.resolve(navigate("/app/people/assets")));
            runInBackground(qc.invalidateQueries({ queryKey: HR_ASSETS_KEY, predicate: (q) => q.queryKey.at(-1) !== asset.id }));
          });
        }}
      />
    </div>
  );
}

function IssueLines({ issue }: Readonly<{ issue: HrAssetIssueView }>) {
  const ended = issue.ended === "LOST" ? "Lost" : "Returned";
  return (
    <div className="grid min-w-0 gap-1 text-sm">
      <p className="break-words font-medium">{[issue.holder.name, issue.holder.detail].filter(Boolean).join(", ")}</p>
      <p className="text-muted-foreground">{[["Issued", hrExpiryDay(issue.issuedOn), issue.issuedBy && "by " + issue.issuedBy.name].filter(Boolean).join(" "), HR_ASSET_CONDITION_LABELS[issue.conditionOut].toLowerCase()].join(", ")}</p>
      {issue.dueBackOn && <p className="text-muted-foreground">{`Due back ${hrExpiryDay(issue.dueBackOn)}`}</p>}
      {issue.note && <p className="break-words">{issue.note}</p>}
      {issue.returnedOn ? (
        <p className="text-muted-foreground">{[`${ended} ${hrExpiryDay(issue.returnedOn)}`, issue.conditionIn && HR_ASSET_CONDITION_LABELS[issue.conditionIn].toLowerCase()].filter(Boolean).join(", ")}</p>
      ) : (
        <p className={issue.confirm.state === "PROBLEM" ? "text-destructive" : "text-muted-foreground"}>{[HR_ASSET_CONFIRM_LABELS[issue.confirm.state], issue.confirm.note].filter(Boolean).join(": ")}</p>
      )}
    </div>
  );
}
