/** "Pay record" on the person page and beside a direct report, for those the server lets into people's pay. */
import { IndianRupee } from "lucide-react";
import { Link } from "react-router";
import { usePayAccess } from "../../lib/use-hr-pay";
import { Button } from "../ui/button";

export function PersonPayLink({ userId }: Readonly<{ userId: string }>) {
  return usePayAccess().data?.people === true ? <PayLink userId={userId} /> : null;
}

/** For a direct report: `team` is the server's word that managers read their team's pay. */
export function ReportPayLink({ userId, name }: Readonly<{ userId: string; name: string }>) {
  const access = usePayAccess().data;
  return access?.team === true || access?.people === true ? <PayLink userId={userId} name={name} /> : null;
}

function PayLink({ userId, name }: Readonly<{ userId: string; name?: string }>) {
  return (
    <Button asChild variant="outline" className="min-h-[44px]">
      <Link to={`/app/people/pay/${encodeURIComponent(userId)}`} aria-label={name && `Pay record of ${name}`}>
        <IndianRupee className="h-4 w-4" aria-hidden="true" />
        Pay record
      </Link>
    </Button>
  );
}
