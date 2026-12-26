/** My exit: the equipment that must come back. */
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { hrExpiryDay } from "../../lib/hr-documents";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_ASSETS_KEY, hrAssetsApi } from "../../services/hr-assets-api";

export function ExitReturnList() {
  const entitled = useHrmsStatus()?.entitled.assets === true;
  const q = useQuery({ queryKey: [...HR_ASSETS_KEY, "mine"], queryFn: hrAssetsApi.mine, enabled: entitled, retry: false });
  const items = q.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <section aria-label="Equipment to return" className="grid min-w-0 gap-1 text-sm">
      <h3 className="font-medium">{q.data?.returnBy ? `Return by ${hrExpiryDay(q.data.returnBy)}` : "Equipment to return"}</h3>
      <ul className="grid gap-1">
        {items.map((item) => <li key={item.issueId} className="break-words">{`${item.model} (${item.code})`}</li>)}
      </ul>
      <Link to="/app/my-assets" className="focus-ring inline-flex min-h-[44px] w-fit items-center rounded font-medium text-primary hover:underline">Open My assets</Link>
    </section>
  );
}
