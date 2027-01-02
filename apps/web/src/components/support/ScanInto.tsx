/** "Scan a receipt": with a draft open, which claim it goes on. Nothing is made here, so leaving leaves nothing behind. */
import { useQuery } from "@tanstack/react-query";
import { Plus, Receipt } from "lucide-react";
import { Link, Navigate } from "react-router";
import { money, shortDate } from "../../lib/hr-support";
import { HR_EXPENSES_KEY, hrExpensesApi } from "../../services/hr-expenses-api";
import { HrPageHeader } from "../people/ui";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";

const NEW = "/app/expenses/new?scan=new";
const ROW = "h-auto min-h-[44px] w-full min-w-0 justify-start whitespace-normal py-2 text-left";

export function ScanInto() {
  const filters = { scope: "mine", status: "DRAFT", q: undefined, page: 1 } as const;
  const drafts = useQuery({ queryKey: [...HR_EXPENSES_KEY, "list", filters], queryFn: () => hrExpensesApi.list(filters), retry: false });
  if (drafts.isLoading) return <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Looking for your drafts" />;
  // Without a draft, or when the list does not come, it is a new claim.
  if (!drafts.data?.items.length) return <Navigate to={NEW} replace />;
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Scan a receipt" icon={Receipt} description="Choose the claim it goes on." />
      <ul className="grid min-w-0 max-w-xl gap-2" aria-label="Claims to add it to">
        <li>
          <Button asChild className={ROW}>
            <Link to={NEW}>
              <Plus className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />
              New claim
            </Link>
          </Button>
        </li>
        {drafts.data.items.map((c) => (
          <li key={c.id}>
            <Button asChild variant="outline" className={ROW}>
              <Link to={`/app/expenses/${encodeURIComponent(c.id)}?scan=1`}>
                <span className="grid min-w-0 gap-0.5">
                  <span className="min-w-0 break-words font-semibold">{c.title}</span>
                  <span className="min-w-0 break-words text-xs tabular-nums text-muted-foreground">{[c.code, shortDate(c.createdAt), c.total === null ? "Rate needed" : money(c.total, c.currency)].join(" · ")}</span>
                </span>
              </Link>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
