/**
 * "Equipment" in the phone design: what waits for the person's answer stands open, the rest is one row each. The app has no request
 * of its own for a fault, a loss or a return, so that row leads to Ask HR, where it is asked for today.
 */
import { Laptop, TriangleAlert, Undo2 } from "lucide-react";
import type { ReactNode } from "react";
import { HR_ASSET_CONDITION_LABELS, type HrMyAssets } from "@timesheet/shared";
import { hrExpiryDay } from "../../../lib/hr-documents";
import { useVisibleNav } from "../../Sidebar";
import { HR_CARD_CLASS } from "../../people/hr-org-ui";
import { HrEmptyState } from "../../people/ui";
import { PhoneItem, PhoneList, PhoneSection } from "../kit";
import { RowsWithSheet } from "./RowsWithSheet";

type Held = HrMyAssets["items"][number];
type Back = HrMyAssets["returned"][number];

function backText(r: Back): string {
  const condition = r.condition ? HR_ASSET_CONDITION_LABELS[r.condition].toLowerCase() : "";
  return [`Returned ${hrExpiryDay(r.returnedOn)}`, condition].filter(Boolean).join(", ");
}

function heldText(i: Held): string {
  const due = i.dueBackOn ? `due back ${hrExpiryDay(i.dueBackOn)}` : "";
  return [i.code, `since ${hrExpiryDay(i.issuedOn)}`, due].filter(Boolean).join(", ");
}

export function PhoneAssets({ mine, card }: Readonly<{ mine: HrMyAssets; card: (item: Held) => ReactNode }>) {
  const help = useVisibleNav().some((i) => i.to === "/app/hr-help");
  const waiting = mine.items.filter((i) => i.confirm.state === "WAITING");
  const held = mine.items.filter((i) => i.confirm.state !== "WAITING");
  return (
    <div className="pm-page">
      {mine.returnBy && <p role="status" className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">{`Return everything by ${hrExpiryDay(mine.returnBy)}.`}</p>}
      {mine.items.length === 0 && <HrEmptyState title="You hold no equipment" description="When something is issued to you, it shows here." />}
      {waiting.map((i) => (
        <div key={i.issueId} className={`${HR_CARD_CLASS} content-start`}>{card(i)}</div>
      ))}
      {held.length > 0 && <RowsWithSheet label="Equipment you have" rows={held.map((i) => ({ id: i.issueId, icon: Laptop, title: i.model, text: heldText(i), body: card(i) }))} />}
      {help && (
        <PhoneList>
          <PhoneItem icon={TriangleAlert} tone="warn" to="/app/hr-help" title="Report a fault, loss or return" text="Ask HR" />
        </PhoneList>
      )}
      {mine.returned.length > 0 && (
        <PhoneSection title="Returned">
          <PhoneList>
            {mine.returned.map((r) => (
              <PhoneItem key={r.issueId} icon={Undo2} tone="plain" title={`${r.model} (${r.code})`} text={backText(r)} />
            ))}
          </PhoneList>
        </PhoneSection>
      )}
    </div>
  );
}
