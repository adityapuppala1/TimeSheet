/** Issue, take back, reserve and the other moves of one asset. */
import { useState } from "react";
import {
  hrAssetIssueSchema,
  hrAssetMoveSchema,
  hrAssetReserveSchema,
  hrAssetReturnSchema,
  type HrAssetCondition,
  type HrAssetView
} from "@timesheet/shared";
import { localDateKey } from "../../lib/attendance-team";
import { fieldErrors } from "../../lib/hr-organisation";
import { runInBackground } from "../../lib/run-in-background";
import { hrAssetsApi } from "../../services/hr-assets-api";
import { HrProblem } from "../hiring/HrConflict";
import { useHrWrite } from "../joining/use-hr-write";
import { HrSearchPicker, type Picked } from "../people/HrSearchPicker";
import { HrField, HrSheetForm } from "../people/hr-org-ui";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { ConditionSelect } from "./AssetSheets";

export type SheetAction = "issue" | "return" | "reserve" | "release" | "repair" | "restock" | "lose" | "retire";

const TITLES: Record<SheetAction, string> = { issue: "Issue", return: "Take back", reserve: "Reserve", release: "Release", repair: "Send to repair", restock: "Put back in stock", lose: "Mark as lost", retire: "Retire" };
const DONE: Record<SheetAction, string> = { issue: "Issued.", return: "Taken back.", reserve: "Reserved.", release: "Released.", repair: "Sent to repair.", restock: "Back in stock.", lose: "Marked as lost.", retire: "Retired." };
// The form's starting value only: the server holds the date rules.
const today = () => localDateKey(new Date().toISOString());

/** Holder choices as picker items: "u:" an employee, "p:" a joiner (reserve only). */
async function searchHolders(q: string, joiners: boolean): Promise<Picked[]> {
  const items = await hrAssetsApi.holders(q);
  return items
    .filter((h) => joiners || h.userId !== null)
    .map((h) => ({ id: h.userId ? `u:${h.userId}` : `p:${h.preJoinerId}`, name: `${h.name} · ${h.detail}` }));
}

interface Form {
  day: string;
  condition: HrAssetCondition | "";
  dueBackOn: string;
  note: string;
  toRepair: boolean;
}

export function AssetActionSheet({ asset, action, holder, reload, onClose, onDone }: Readonly<{ asset: HrAssetView; action: SheetAction; holder: { id: string; name: string } | null; reload: () => Promise<unknown>; onClose: () => void; onDone: (next: HrAssetView) => void }>) {
  const reservedFor = asset.status === "RESERVED" && asset.holder?.person ? { id: `u:${asset.holder.person.id}`, name: asset.holder.name } : null;
  const given = holder ? { id: `u:${holder.id}`, name: holder.name } : reservedFor;
  const [who, setWho] = useState<Picked | null>(action === "issue" ? given : null);
  const moving = action === "release" || action === "repair" || action === "restock" || action === "lose" || action === "retire";
  const [form, setForm] = useState<Form>({ day: today(), condition: moving ? "" : asset.condition, dueBackOn: "", note: "", toRepair: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrAssetView>();
  const set = (patch: Partial<Form>) => setForm((now) => ({ ...now, ...patch }));

  const build = () => {
    const seen = asset.seen;
    const userId = who?.id.startsWith("u:") ? who.id.slice(2) : null;
    if (action === "issue") {
      const parsed = hrAssetIssueSchema.safeParse({ seen, userId: userId ?? "", issuedOn: form.day, condition: form.condition, dueBackOn: form.dueBackOn || null, note: form.note });
      return { parsed, run: () => hrAssetsApi.issue(asset.id, parsed.data!) };
    }
    if (action === "return") {
      const parsed = hrAssetReturnSchema.safeParse({ seen, returnedOn: form.day, condition: form.condition, note: form.note, toRepair: form.toRepair });
      return { parsed, run: () => hrAssetsApi.takeBack(asset.id, parsed.data!) };
    }
    if (action === "reserve") {
      const parsed = hrAssetReserveSchema.safeParse({ seen, userId, preJoinerId: who?.id.startsWith("p:") ? who.id.slice(2) : null });
      return { parsed, run: () => hrAssetsApi.reserve(asset.id, parsed.data!) };
    }
    const parsed = hrAssetMoveSchema.safeParse({ seen, condition: form.condition || null, note: form.note });
    return { parsed, run: () => hrAssetsApi.move(asset.id, action, parsed.data!) };
  };
  const submit = () => {
    const { parsed, run } = build();
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return;
    write.run(run, (next) => {
      toast.success(DONE[action]);
      onDone(next);
    });
  };
  return (
    <HrSheetForm title={`${TITLES[action]}: ${asset.model} (${asset.code})`} onClose={onClose} onSubmit={submit} saving={write.pending} problem={null} action={TITLES[action]}>
      {(action === "issue" || action === "reserve") && (
        <HrSearchPicker label={action === "issue" ? "Person" : "Person or joiner"} required value={who} onChange={setWho} search={(q) => searchHolders(q, action === "reserve")} searchKey={`asset-holder-${action}`} error={errors.userId} />
      )}
      {(action === "issue" || action === "return") && (
        <HrField label={action === "issue" ? "Issued on" : "Returned on"} required error={errors.issuedOn ?? errors.returnedOn} help={action === "issue" ? "Today or up to 30 days back." : undefined}>
          {(p) => <Input {...p} type="date" className="min-h-[44px]" value={form.day} onChange={(e) => set({ day: e.target.value })} />}
        </HrField>
      )}
      {action !== "reserve" && (
        <HrField label="Condition" error={errors.condition}>{(p) => <ConditionSelect props={p} none={moving ? "Unchanged" : undefined} value={form.condition} onChange={(v) => set({ condition: v })} />}</HrField>
      )}
      {action === "issue" && <HrField label="Due back" help="For a loan. Leave empty if they keep it until they leave." error={errors.dueBackOn}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={form.dueBackOn} onChange={(e) => set({ dueBackOn: e.target.value })} />}</HrField>}
      {action !== "reserve" && <HrField label="Note" help={action === "issue" ? "The person sees it." : undefined} error={errors.note}>{(p) => <Textarea {...p} rows={2} maxLength={500} value={form.note} onChange={(e) => set({ note: e.target.value })} />}</HrField>}
      {action === "return" && (
        <div className="flex min-h-[44px] items-center gap-3">
          <Checkbox id="to-repair" checked={form.toRepair} onCheckedChange={(v) => set({ toRepair: v === true })} />
          <Label htmlFor="to-repair">Send it to repair instead of stock</Label>
        </div>
      )}
      <HrProblem text={write.problem} onReload={write.conflict ? () => { onClose(); runInBackground(reload()); } : undefined} />
    </HrSheetForm>
  );
}
