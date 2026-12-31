/** The bar under a list of timesheets: take several at once, then decide them. Shared by both approval pages. */
import { Check, ListChecks, X } from "lucide-react";
import { choices, type Choosable } from "../../../lib/review-marks";
import { Button } from "../../ui/button";
import { PhoneFoot } from "../kit";
import "./team.css";

interface Props {
  /** The undecided timesheets on the screen. */
  entries: readonly Choosable[];
  selected: ReadonlySet<string>;
  busy: boolean;
  onSelect: (ids: string[]) => void;
  onApprove: () => void;
  onReject: () => void;
}

export function ChoiceFoot(p: Readonly<Props>) {
  const { all, unflagged } = choices(p.entries);
  if (p.selected.size === 0) return <Offer all={all} unflagged={unflagged} onSelect={p.onSelect} />;
  return (
    <PhoneFoot>
      <div className="tm-foot">
        <div className="tm-foot-say">
          <p role="status">{`${p.selected.size} of ${p.entries.length} selected`}</p>
          {p.selected.size < all.length && <button type="button" className="focus-ring" aria-label="Select all timesheets shown" disabled={p.busy} onClick={() => p.onSelect(all)}>Select all</button>}
          <button type="button" className="focus-ring" disabled={p.busy} onClick={() => p.onSelect([])}>Clear</button>
        </div>
        <div className="tm-acts">
          <Button variant="outline" disabled={p.busy} onClick={p.onReject}>
            <X aria-hidden="true" />
            Reject {p.selected.size}
          </Button>
          <Button disabled={p.busy} onClick={p.onApprove}>
            <Check aria-hidden="true" />
            Approve {p.selected.size}
          </Button>
        </div>
      </div>
    </PhoneFoot>
  );
}

function Offer({ all, unflagged, onSelect }: Readonly<{ all: string[]; unflagged: string[]; onSelect: (ids: string[]) => void }>) {
  if (all.length < 2) return null;
  return (
    <PhoneFoot>
      <div className="tm-foot">
        <div className="tm-acts">
          {unflagged.length > 1 && (
            <Button variant="outline" onClick={() => onSelect(unflagged)}>
              <ListChecks aria-hidden="true" />
              Select {unflagged.length} timesheets with nothing flagged
            </Button>
          )}
          <Button variant="outline" onClick={() => onSelect(all)}>Select all {all.length} timesheets shown</Button>
        </div>
      </div>
    </PhoneFoot>
  );
}
