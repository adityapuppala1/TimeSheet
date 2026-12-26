/** Add or edit an asset, and import many from a CSV. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import Papa from "papaparse";
import { useState } from "react";
import {
  HR_ASSET_CONDITION_LABELS,
  HR_ASSET_IMPORT_MAX,
  hrAssetConditions,
  hrAssetCreateSchema,
  hrAssetUpdateSchema,
  type HrAssetCondition,
  type HrAssetImportInput,
  type HrAssetImportResult,
  type HrAssetView,
  type HrNamed
} from "@timesheet/shared";
import { downloadText } from "../../lib/csv-export";
import { assetCsvHeader, assetCsvRows, assetCsvSample } from "../../lib/hr-assets";
import { fieldErrors } from "../../lib/hr-organisation";
import { runInBackground } from "../../lib/run-in-background";
import { serverMessage } from "../../lib/payroll";
import { HR_ASSETS_KEY, hrAssetsApi } from "../../services/hr-assets-api";
import { HrProblem } from "../hiring/HrConflict";
import { useHrWrite } from "../joining/use-hr-write";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { Button } from "../ui/button";
import { CSV_ACCEPT, FileDropzone } from "../ui/file-dropzone";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

export function ConditionSelect({ value, onChange, props, none }: Readonly<{ value: string; onChange: (v: HrAssetCondition | "") => void; props: object; none?: string }>) {
  return (
    <select {...props} className={HR_SELECT_CLASS} value={value} onChange={(e) => onChange(e.target.value as HrAssetCondition | "")}>
      {none && <option value="">{none}</option>}
      {hrAssetConditions.map((c) => <option key={c} value={c}>{HR_ASSET_CONDITION_LABELS[c]}</option>)}
    </select>
  );
}

export function AssetFormSheet({ types, sites, asset, seeCost, onClose, onSaved }: Readonly<{ types: HrNamed[]; sites: HrNamed[]; asset: HrAssetView | null; seeCost: boolean; onClose: () => void; onSaved: (next: HrAssetView) => void }>) {
  const [form, setForm] = useState({
    code: "",
    typeId: asset?.type.id ?? "",
    model: asset?.model ?? "",
    serial: asset?.serial ?? "",
    condition: asset?.condition ?? ("NEW" as HrAssetCondition),
    purchasedOn: asset?.purchasedOn ?? "",
    cost: asset?.cost?.toString() ?? "",
    warrantyEndsOn: asset?.warrantyEndsOn ?? "",
    siteId: asset?.site?.id ?? "",
    note: asset?.note ?? ""
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrAssetView>("The asset could not be saved. Try again.");
  const set = (patch: Partial<typeof form>) => setForm((now) => ({ ...now, ...patch }));
  const submit = () => {
    const { code, ...rest } = form;
    const fields = {
      ...rest,
      purchasedOn: form.purchasedOn || null,
      warrantyEndsOn: form.warrantyEndsOn || null,
      siteId: form.siteId || null,
      cost: undefined as number | null | undefined
    };
    if (seeCost) fields.cost = form.cost === "" ? null : Number(form.cost);
    else delete fields.cost;
    const parsed = asset ? hrAssetUpdateSchema.safeParse({ seen: asset.seen, ...fields }) : hrAssetCreateSchema.safeParse({ code, ...fields });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return;
    write.run(
      () => (asset ? hrAssetsApi.update(asset.id, parsed.data as Parameters<typeof hrAssetsApi.update>[1]) : hrAssetsApi.create(parsed.data as Parameters<typeof hrAssetsApi.create>[0])),
      (next) => {
        toast.success(asset ? "Saved." : `${next.code} added.`);
        onSaved(next);
      }
    );
  };
  return (
    <HrSheetForm title={asset ? `Edit ${asset.code}` : "Add asset"} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem}>
      <HrField label="Type" required error={errors.typeId}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={form.typeId} onChange={(e) => set({ typeId: e.target.value })}>
            <option value="">Choose a type</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Make and model" required error={errors.model}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={form.model} onChange={(e) => set({ model: e.target.value })} />}</HrField>
      <HrField label="Serial number" error={errors.serial}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={80} value={form.serial} onChange={(e) => set({ serial: e.target.value })} />}</HrField>
      {!asset && <HrField label="Asset number" help="Leave empty to get the next number." error={errors.code}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={40} value={form.code} onChange={(e) => set({ code: e.target.value })} />}</HrField>}
      <HrField label="Condition" error={errors.condition}>{(p) => <ConditionSelect props={p} value={form.condition} onChange={(v) => set({ condition: v || "GOOD" })} />}</HrField>
      <HrField label="Bought on" error={errors.purchasedOn}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={form.purchasedOn} onChange={(e) => set({ purchasedOn: e.target.value })} />}</HrField>
      {seeCost && <HrField label="Cost" error={errors.cost}>{(p) => <Input {...p} type="number" min={0} step={1} inputMode="numeric" className="min-h-[44px]" value={form.cost} onChange={(e) => set({ cost: e.target.value })} />}</HrField>}
      <HrField label="Warranty ends" error={errors.warrantyEndsOn}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={form.warrantyEndsOn} onChange={(e) => set({ warrantyEndsOn: e.target.value })} />}</HrField>
      <HrField label="Site" error={errors.siteId}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={form.siteId} onChange={(e) => set({ siteId: e.target.value })}>
            <option value="">No site</option>
            {asset?.site && !sites.some((s) => s.id === asset.site?.id) && <option value={asset.site.id}>{asset.site.name}</option>}
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Note" error={errors.note}>{(p) => <Textarea {...p} rows={2} maxLength={500} value={form.note} onChange={(e) => set({ note: e.target.value })} />}</HrField>
    </HrSheetForm>
  );
}

export function AssetImportSheet({ onClose }: Readonly<{ onClose: () => void }>) {
  const qc = useQueryClient();
  const [rows, setRows] = useState<HrAssetImportInput["rows"]>([]);
  const [check, setCheck] = useState<HrAssetImportResult | null>(null);
  const [chosen, setChosen] = useState<File[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: (dryRun: boolean) => hrAssetsApi.import({ dryRun, rows }),
    onMutate: () => setProblem(null),
    onSuccess: (result, dryRun) => {
      if (dryRun || result.errors.length > 0) return setCheck(result);
      toast.success(`${result.added} added, ${result.issued} issued.`);
      runInBackground(qc.invalidateQueries({ queryKey: HR_ASSETS_KEY }));
      onClose();
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not import the file. Try again."))
  });
  const read = (file: File) => {
    setCheck(null);
    setProblem(null);
    Papa.parse<Record<string, unknown>>(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: assetCsvHeader,
      complete: (parsed) => {
        const next = assetCsvRows(parsed.data);
        setRows(next);
        if (next.length === 0) setProblem("The file has no rows.");
        else if (next.length > HR_ASSET_IMPORT_MAX) setProblem(`Import up to ${HR_ASSET_IMPORT_MAX} assets at a time.`);
      }
    });
  };
  const pick = (files: File[]) => {
    setChosen(files);
    if (files[0]) return read(files[0]);
    setRows([]);
    setCheck(null);
    setProblem(null);
  };
  const ready = rows.length > 0 && rows.length <= HR_ASSET_IMPORT_MAX;
  const clean = check !== null && check.errors.length === 0;
  return (
    <HrSheet
      open
      onOpenChange={(o) => !o && !send.isPending && onClose()}
      title="Import assets"
      description="One row per asset. The file is checked before anything is added. A holder is asked to confirm."
      footer={
        <>
          <Button variant="outline" className="min-h-[44px]" disabled={send.isPending} onClick={onClose}>Cancel</Button>
          <Button variant={clean ? "outline" : "default"} className="min-h-[44px]" disabled={!ready || send.isPending} onClick={() => send.mutate(true)}>Check the file</Button>
          <Button className="min-h-[44px]" disabled={!ready || !clean || check.added === 0 || send.isPending} onClick={() => send.mutate(false)}>Import</Button>
        </>
      }
    >
      <div className="grid min-w-0 gap-3">
        <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => downloadText("assets-sample.csv", assetCsvSample())}>
          <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Download sample
        </Button>
        <HrField label="CSV file" help={`Up to ${HR_ASSET_IMPORT_MAX} rows. The holder is a work email or an employee code.`}>
          {(p) => <FileDropzone {...p} files={chosen} onChange={pick} maxFiles={1} accept={CSV_ACCEPT} disabled={send.isPending} hint="One CSV file" />}
        </HrField>
        {rows.length > 0 && <p className="text-sm">{`${rows.length} rows read.`}</p>}
        {check && clean && <p role="status" className="text-sm">{`Ready: ${check.added} to add, ${check.issued} to issue.`}</p>}
        {check && !clean && (
          <div role="alert" className="grid gap-1 text-sm text-destructive">
            <p>Nothing is added while there are errors.</p>
            <ul className="grid gap-1">
              {check.errors.map((e) => <li key={`${e.row}-${e.message}`} className="break-words">{`Row ${e.row}: ${e.message}`}</li>)}
            </ul>
          </div>
        )}
        <HrProblem text={problem} />
      </div>
    </HrSheet>
  );
}
