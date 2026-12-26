/** What a person or a joiner holds, what their designation gets, and what must come back. */
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { HR_ASSET_CONDITION_LABELS, HR_ASSET_CONFIRM_LABELS, type HrExitReturnedAsset, type HrPersonAssets, type HrJoiningSubject } from "@timesheet/shared";
import { hrExpiryDay } from "../../lib/hr-documents";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_ASSETS_KEY, hrAssetsApi } from "../../services/hr-assets-api";
import { Load, Panel } from "../joining/joining-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

export function PersonAssetsCard({ subject, id, name, title = "Assets", quiet = true, returned }: Readonly<{ subject: HrJoiningSubject; id: string; name?: string; title?: string; quiet?: boolean; returned?: HrExitReturnedAsset[] }>) {
  const entitled = useHrmsStatus()?.entitled.assets === true;
  const q = useQuery({ queryKey: [...HR_ASSETS_KEY, "of", subject, id], queryFn: () => (subject === "people" ? hrAssetsApi.forPerson(id) : hrAssetsApi.forJoiner(id)), enabled: entitled, retry: false });
  if (!entitled) return null;
  return (
    <Load q={q} fallback="Their equipment could not be loaded." quiet={quiet}>
      {(view) => (
        <Panel title={title} id="assets">
          <PersonAssetLines view={view} holder={subject === "people" && name ? { id, name } : undefined} returned={returned} />
        </Panel>
      )}
    </Load>
  );
}

/** `returned`: on an exit, what came back since it was accepted. Then every line says whether it is returned. */
export function PersonAssetLines({ view, holder, returned }: Readonly<{ view: HrPersonAssets; holder?: { id: string; name: string }; returned?: HrExitReturnedAsset[] }>) {
  const back = returned ?? [];
  return (
    <>
      {view.returnBy && <p role="status" className="text-sm font-medium">{`Everything below must come back by ${hrExpiryDay(view.returnBy)}.`}</p>}
      {view.holding.length === 0 && <p className="text-sm text-muted-foreground">{back.length > 0 ? "Everything has come back." : "Nothing issued or reserved."}</p>}
      <ul className="grid min-w-0 gap-2">
        {view.holding.map((a) => (
          <li key={a.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2">
            <div className="min-w-0 text-sm">
              <p className="break-words font-semibold">{a.model}</p>
              <p className="break-words text-xs text-muted-foreground">{[a.code, a.type.name, HR_ASSET_CONDITION_LABELS[a.condition], a.issue ? HR_ASSET_CONFIRM_LABELS[a.issue.confirm.state] : "Reserved"].join(" · ")}</p>
            </div>
            {returned && a.issue && <Badge variant="destructive">Not returned</Badge>}
            {view.can.return && a.issue && (
              <Button asChild variant="outline" className="min-h-[44px]">
                <Link to={`/app/people/assets/${encodeURIComponent(a.id)}?do=return`} aria-label={`Take back ${a.code}`}>Take back</Link>
              </Button>
            )}
          </li>
        ))}
        {back.map((a) => (
          <li key={a.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2">
            <div className="min-w-0 text-sm">
              <p className="break-words font-semibold">{a.model || a.type}</p>
              <p className="break-words text-xs text-muted-foreground">{[a.code, a.type, hrExpiryDay(a.returnedOn)].filter(Boolean).join(" · ")}</p>
            </div>
            <Badge variant="success">Returned</Badge>
          </li>
        ))}
      </ul>
      {view.pack.length > 0 && (
        <div className="grid min-w-0 gap-2">
          <h3 className="text-sm font-semibold">Their designation gets</h3>
          <ul className="grid min-w-0 gap-2">
            {view.pack.map((p) => (
              <li key={p.type.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
                <span className="break-words">{p.type.name}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <Badge variant={p.has ? "success" : "muted"}>{p.has ? "Has one" : `${p.inStock} in stock`}</Badge>
                  {!p.has && p.inStock > 0 && view.can.issue && (
                    <Button asChild variant="outline" className="min-h-[44px]">
                      <Link to={`/app/people/assets?view=IN_STOCK&typeId=${encodeURIComponent(p.type.id)}`} state={{ holder }} aria-label={`Issue a ${p.type.name}`}>Issue</Link>
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
