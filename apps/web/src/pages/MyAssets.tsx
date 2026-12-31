/** /app/my-assets: what I hold, confirming that I received it, and what I returned. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Laptop } from "lucide-react";
import { useState } from "react";
import { HR_ASSET_CONDITION_LABELS, HR_ASSET_CONFIRM_LABELS, hrAssetConfirmSchema, type HrMyAssets } from "@timesheet/shared";
import { Load } from "../components/joining/joining-ui";
import { PhoneAssets } from "../components/phone/me/PhoneAssets";
import { useHrWrite } from "../components/joining/use-hr-write";
import { HrField, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { hrExpiryDay } from "../lib/hr-documents";
import { usePhoneFrame } from "../lib/phone-look";
import { HR_ASSETS_KEY, hrAssetsApi } from "../services/hr-assets-api";

export const hrMyAssetsKey = [...HR_ASSETS_KEY, "mine"];

export function MyAssetsPage() {
  const q = useQuery({ queryKey: hrMyAssetsKey, queryFn: hrAssetsApi.mine, retry: false });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="My assets" icon={Laptop} description="Company equipment you have." />
      <Load q={q} fallback="Your equipment could not be loaded.">
        {(mine) => <Mine mine={mine} />}
      </Load>
    </div>
  );
}

function Mine({ mine }: Readonly<{ mine: HrMyAssets }>) {
  const phone = usePhoneFrame();
  // "Something is not right" by item: here so that turning the phone keeps what was typed.
  const [notes, setNotes] = useState<Record<string, string | undefined>>({});
  const item = (held: HrMyAssets["items"][number]) => <Item item={held} note={notes[held.issueId]} onNote={(note) => setNotes((all) => ({ ...all, [held.issueId]: note }))} />;
  if (phone) return <PhoneAssets mine={mine} card={item} />;
  return (
    <div className="grid min-w-0 gap-4">
      {mine.returnBy && <p role="status" className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">{`Return everything by ${hrExpiryDay(mine.returnBy)}.`}</p>}
      {mine.items.length === 0 && <HrEmptyState title="You hold no equipment" description="When something is issued to you, it shows here." />}
      <ul className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
        {mine.items.map((held, i) => (
          <li key={held.issueId} {...revealProps(i, `${HR_CARD_CLASS} content-start`)}>
            {item(held)}
          </li>
        ))}
      </ul>
      {mine.returned.length > 0 && (
        <section aria-label="Returned" className={HR_CARD_CLASS}>
          <h2 className="text-base font-semibold">Returned</h2>
          <ul className="grid gap-2">
            {mine.returned.map((r) => (
              <li key={r.issueId} className="min-w-0 text-sm">
                <p className="break-words">{`${r.model} (${r.code})`}</p>
                <p className="text-xs text-muted-foreground">{[`Returned ${hrExpiryDay(r.returnedOn)}`, r.condition && HR_ASSET_CONDITION_LABELS[r.condition].toLowerCase()].filter(Boolean).join(", ")}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** `note`: undefined until "Something is not right" is opened. */
function Item({ item, note: typed, onNote }: Readonly<{ item: HrMyAssets["items"][number]; note: string | undefined; onNote: (note: string | undefined) => void }>) {
  const qc = useQueryClient();
  const wrong = typed !== undefined;
  const note = typed ?? "";
  const write = useHrWrite<HrMyAssets>();
  const answer = (ok: boolean) => {
    const parsed = hrAssetConfirmSchema.safeParse({ ok, note: ok ? "" : note });
    if (!parsed.success) return write.setProblem(parsed.error.issues[0].message);
    write.run(() => hrAssetsApi.confirm(item.issueId, parsed.data), (next) => {
      qc.setQueryData(hrMyAssetsKey, next);
      onNote(undefined);
      toast.success(ok ? "Confirmed." : "HR was told.");
    });
  };
  const waiting = item.confirm.state === "WAITING";
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="break-words text-sm font-semibold">{item.model}</h2>
          <p className="break-words text-xs text-muted-foreground">{[item.code, item.type, item.serial && `serial ${item.serial}`].filter(Boolean).join(" · ")}</p>
        </div>
        <Badge variant={item.confirm.state === "CONFIRMED" ? "success" : "warning"}>{HR_ASSET_CONFIRM_LABELS[item.confirm.state]}</Badge>
      </div>
      <p className="text-xs text-muted-foreground">{[`Issued ${hrExpiryDay(item.issuedOn)}`, HR_ASSET_CONDITION_LABELS[item.condition].toLowerCase(), item.dueBackOn && `due back ${hrExpiryDay(item.dueBackOn)}`].filter(Boolean).join(", ")}</p>
      {item.note && <p className="break-words text-sm">{item.note}</p>}
      {item.confirm.note && <p className="break-words text-sm text-muted-foreground">{`You wrote: ${item.confirm.note}`}</p>}
      {waiting && (
        <>
          <p className="break-words text-sm">{item.confirmText}</p>
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-[44px]" disabled={write.pending} onClick={() => answer(true)}>Confirm receipt</Button>
            {!wrong && <Button variant="outline" className="min-h-[44px]" onClick={() => onNote("")}>Something is not right</Button>}
          </div>
        </>
      )}
      {waiting && wrong && (
        <div className="grid min-w-0 gap-2">
          <HrField label="What is not right?">{(p) => <Textarea {...p} rows={2} maxLength={500} value={note} onChange={(e) => onNote(e.target.value)} />}</HrField>
          <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={write.pending} onClick={() => answer(false)}>Tell HR</Button>
        </div>
      )}
      {write.problem && <p role="alert" className="text-sm text-destructive">{write.problem}</p>}
    </>
  );
}
