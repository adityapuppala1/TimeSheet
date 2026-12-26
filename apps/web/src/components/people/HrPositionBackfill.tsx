/** "Create positions for people who have none": show the counts, confirm, then repeat while some remain. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { useState } from "react";
import type { HrPositionBackfillPreview } from "@timesheet/shared";
import { serverMessage } from "../../lib/payroll";
import { HR_POSITIONS_KEY, hrPositionsApi, refreshHiring } from "../../services/hr-positions-api";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { HrConfirmDialog } from "./hr-org-ui";

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

function body(preview: HrPositionBackfillPreview): string {
  const made = `${people(preview.ready)} will get a filled position from their department and designation.`;
  return preview.unmatched > 0 ? `${made} ${people(preview.unmatched)} are left out until their department or designation is matched.` : made;
}

export function HrPositionBackfill() {
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const preview = useQuery({ queryKey: [...HR_POSITIONS_KEY, "backfill"], queryFn: hrPositionsApi.backfillPreview, enabled: asking, retry: false, gcTime: 0 });
  const run = useMutation({
    mutationFn: async () => {
      let created = 0;
      for (;;) {
        const result = await hrPositionsApi.backfill();
        created += result.created;
        // Stop if a round makes nothing, so a stuck row cannot loop.
        if (result.remaining <= 0 || result.created === 0) return created;
      }
    },
    onSuccess: (created) => toast.success(`${created} ${created === 1 ? "position" : "positions"} created`),
    onError: (err: unknown) => toast.error("Could not create positions", { description: serverMessage(err, "Try again.") }),
    onSettled: () => refreshHiring(qc)
  });
  const ready = preview.data?.ready ?? 0;
  let dialogBody = "Counting people...";
  if (preview.data) dialogBody = body(preview.data);
  if (preview.isError) dialogBody = serverMessage(preview.error, "Could not count people. Try again.");
  return (
    <>
      <Button variant="outline" className="h-auto min-h-[44px] whitespace-normal" disabled={run.isPending} onClick={() => setAsking(true)}>
        <UserPlus className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />
        {run.isPending ? "Creating positions..." : "Create positions for people who have none"}
      </Button>
      <HrConfirmDialog
        open={asking}
        title="Create positions?"
        body={dialogBody}
        action={ready > 0 ? "Create positions" : "Close"}
        onClose={() => setAsking(false)}
        onConfirm={() => {
          if (ready > 0) run.mutate();
          setAsking(false);
        }}
      />
    </>
  );
}
