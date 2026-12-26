/** /app/people/assets (the register) and /app/people/assets/:id (one asset). Who may do what is the server's answer. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Download, Laptop, Package, Plus, TriangleAlert, Upload, Wrench } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { HR_ASSET_CONDITION_LABELS, HR_ASSET_PAGE_SIZE, hrAssetListViews, type HrAssetList, type HrAssetListView, type HrAssetRow } from "@timesheet/shared";
import { AssetDetail } from "../components/assets/AssetDetail";
import { AssetFormSheet, AssetImportSheet } from "../components/assets/AssetSheets";
import { HrPager } from "../components/hiring/HrPager";
import { Load } from "../components/joining/joining-ui";
import { errorStatus, useHrWrite } from "../components/joining/use-hr-write";
import { HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, HrStatTile, HrTabsList, revealProps } from "../components/people/ui";
import { Avatar, AvatarFallback } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import { saveBlob } from "../lib/download";
import { assetTag, rowButton, warrantyMonth } from "../lib/hr-assets";
import { initialsFor } from "../lib/identity-colors";
import { runInBackground } from "../lib/run-in-background";
import { HR_ASSETS_KEY, hrAssetsApi, type AssetFilters } from "../services/hr-assets-api";

const TABS: ReadonlyArray<[HrAssetListView, string]> = [["ALL", "All"], ["ISSUED", "Issued"], ["IN_STOCK", "In stock"], ["REPAIR", "Repair"]];
const MORE: ReadonlyArray<[HrAssetListView, string]> = [["RESERVED", "Reserved"], ["LOST", "Lost"], ["RETIRED", "Retired"], ["WARRANTY", "Warranty ending"], ["LEAVERS", "Not returned"], ["LOANS", "Loans past their day"], ["CONFIRM", "Waiting for confirmation"]];

const isView = (value: string | null): value is HrAssetListView => (hrAssetListViews as readonly string[]).includes(value ?? "");

export function PeopleAssetsPage() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("view");
  const view: HrAssetListView = isView(raw) ? raw : "ALL";
  const typeId = params.get("typeId") ?? "";
  const [siteId, setSiteId] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [sheet, setSheet] = useState<"add" | "import" | null>(null);
  const navigate = useNavigate();
  const q = useDebouncedValue(search.trim(), 300);
  const filters: AssetFilters = { view, typeId: typeId || undefined, siteId: siteId || undefined, q: q || undefined };
  const list = useQuery({ queryKey: [...HR_ASSETS_KEY, "list", filters, page], queryFn: () => hrAssetsApi.list({ ...filters, page }), placeholderData: keepPreviousData, retry: false });
  const exporting = useHrWrite("The file could not be made. Try again.");
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value && value !== "ALL") next.set(key, value);
    else next.delete(key);
    setPage(1);
    setParams(next, { replace: true });
  };
  const data = list.data;
  const sites = data?.sites ?? [];
  const download = () => exporting.run(async () => saveBlob(await hrAssetsApi.exportCsv(filters), "assets.csv"));
  // Somebody who is neither HR nor a keeper gets the server's 404: say so, not an empty register.
  if (!data && errorStatus(list.error) === 404) {
    return (
      <div className="grid min-w-0 gap-5">
        <HrPageHeader title="Assets" icon={Laptop} />
        <HrEmptyState title="The asset register is not open to you" description="HR and the people who look after equipment use it. What you hold is in My assets." />
        <Link to="/app/my-assets" className="focus-ring inline-flex min-h-[44px] w-fit items-center justify-self-center rounded text-sm font-medium text-primary hover:underline">Open My assets</Link>
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title="Assets"
        icon={Laptop}
        description="Company equipment, and who has it."
        actions={
          <div className="flex flex-wrap gap-2">
            {data && <Button variant="outline" className="min-h-[44px]" disabled={exporting.pending} onClick={download}><Download className="mr-1.5 h-4 w-4" aria-hidden="true" />Export</Button>}
            {data?.can.import && <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("import")}><Upload className="mr-1.5 h-4 w-4" aria-hidden="true" />Import</Button>}
            {data?.can.add && <Button className="min-h-[44px]" onClick={() => setSheet("add")}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />Add asset</Button>}
          </div>
        }
      />
      {exporting.problem && <p role="alert" className="text-sm text-destructive">{exporting.problem}</p>}
      {data && <Numbers numbers={data.numbers} onOpen={(v) => set("view", v)} />}
      <Tabs value={view} onValueChange={(v) => set("view", v)}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <HrTabsList className="h-auto flex-wrap justify-start">
            {TABS.map(([value, label]) => <TabsTrigger key={value} value={value} className="min-h-[44px]">{label}</TabsTrigger>)}
          </HrTabsList>
          <Input type="search" aria-label="Search assets" placeholder="Search assets" className="min-h-[44px] min-w-[12rem] flex-1 sm:max-w-xs" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          <select aria-label="Other lists" className={`${HR_SELECT_CLASS} !w-auto`} value={MORE.some(([v]) => v === view) ? view : ""} onChange={(e) => e.target.value && set("view", e.target.value)}>
            <option value="">Other lists</option>
            {MORE.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select aria-label="Type" className={`${HR_SELECT_CLASS} !w-auto`} value={typeId} onChange={(e) => set("typeId", e.target.value)}>
            <option value="">All types</option>
            {data?.types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          {sites.length > 0 && (
            <select aria-label="Site" className={`${HR_SELECT_CLASS} !w-auto`} value={siteId} onChange={(e) => { setSiteId(e.target.value); setPage(1); }}>
              <option value="">All sites</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
        </div>
        <TabsContent value={view}>
          <Load q={list} fallback="The assets could not be loaded.">
            {(found) => <AssetRows list={found} page={page} onPage={setPage} />}
          </Load>
        </TabsContent>
      </Tabs>
      {sheet === "add" && data && <AssetFormSheet types={data.types} sites={data.sites} asset={null} seeCost={data.can.seeCost} onClose={() => setSheet(null)} onSaved={(a) => { setSheet(null); runInBackground(Promise.resolve(navigate(`/app/people/assets/${a.id}`))); }} />}
      {sheet === "import" && <AssetImportSheet onClose={() => setSheet(null)} />}
    </div>
  );
}

function stockHint(top: HrAssetList["numbers"]["topInStock"]): string {
  if (!top) return "Ready to issue";
  const type = top.type.toLowerCase();
  return top.count === 1 ? `1 is a ${type}` : `${top.count} are ${type}s`;
}

function Numbers({ numbers: n, onOpen }: Readonly<{ numbers: HrAssetList["numbers"]; onOpen: (view: HrAssetListView) => void }>) {
  const tile = (view: HrAssetListView, label: string, value: number, hint: string, icon: ReactNode) => (
    <button type="button" className="focus-ring min-w-0 rounded-lg text-left" aria-label={`${label}: ${value}, show the list`} onClick={() => onOpen(view)}>
      <HrStatTile label={label} value={value} hint={hint} icon={icon} />
    </button>
  );
  return (
    <div {...revealProps(0, "grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4")}>
      {tile("ISSUED", "Issued", n.issued, n.issuedTo === 1 ? "to 1 person" : `to ${n.issuedTo} people`, <Laptop className="h-4 w-4" aria-hidden="true" />)}
      {tile("IN_STOCK", "In stock", n.inStock, stockHint(n.topInStock), <Package className="h-4 w-4" aria-hidden="true" />)}
      {tile("REPAIR", "In repair", n.repair, `${n.repairOver14Days} over 14 days`, <Wrench className="h-4 w-4" aria-hidden="true" />)}
      {tile("LEAVERS", "Not returned", n.notReturned, "Held by people who left", <TriangleAlert className="h-4 w-4" aria-hidden="true" />)}
    </div>
  );
}

const ROW = "grid min-w-0 grid-cols-1 items-center gap-x-3 gap-y-1 p-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_8rem_auto]";

function AssetRows({ list, page, onPage }: Readonly<{ list: HrAssetList; page: number; onPage: (page: number) => void }>) {
  if (list.items.length === 0) return <HrEmptyState title="No assets here" description="Nothing matches this list and search." />;
  return (
    <div className="grid min-w-0 gap-3">
      <div className="min-w-0 rounded-xl border border-border bg-card shadow-xs">
        <div aria-hidden="true" className={`${ROW} !hidden border-b border-border text-xs font-medium text-muted-foreground lg:!grid`}>
          <span>Asset</span><span>Holder</span><span>Condition</span><span>Warranty ends</span><span>Status</span><span />
        </div>
        <ul className="grid min-w-0 grid-cols-1 divide-y divide-border">
          {list.items.map((row) => <AssetRowItem key={row.id} row={row} />)}
        </ul>
      </div>
      <HrPager page={page} total={list.total} size={HR_ASSET_PAGE_SIZE} onPage={onPage} />
    </div>
  );
}

function AssetRowItem({ row }: Readonly<{ row: HrAssetRow }>) {
  // Who the equipment is meant for, when somebody came here from a person's page.
  const { state } = useLocation();
  const tag = assetTag(row);
  const button = rowButton(row);
  const query = button.intent ? "?do=" + button.intent : "";
  const href = `/app/people/assets/${encodeURIComponent(row.id)}${query}`;
  return (
    <li className={ROW}>
      <div className="min-w-0">
        <b className="break-words text-sm">{row.model}</b>
        <p className="break-words text-xs tabular-nums text-muted-foreground">{row.code}</p>
      </div>
      <div className="min-w-0 text-sm">
        {row.holder ? (
          <div className="flex min-w-0 items-center gap-2">
            <Avatar className="h-8 w-8 shrink-0" aria-hidden="true">
              <AvatarFallback className="text-xs">{initialsFor(row.holder.name)}</AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <p className="break-words">{row.holder.name}</p>
              <p className="break-words text-xs text-muted-foreground">{row.holder.detail}</p>
            </div>
          </div>
        ) : (
          <span className="text-muted-foreground">None</span>
        )}
      </div>
      <p className="text-sm"><span className="text-muted-foreground lg:hidden">Condition: </span>{HR_ASSET_CONDITION_LABELS[row.condition]}</p>
      <p className="text-sm"><span className="text-muted-foreground lg:hidden">Warranty ends: </span>{warrantyMonth(row.warrantyEndsOn)}</p>
      <div><Badge variant={tag.tone}>{tag.text}</Badge></div>
      <Button asChild variant={button.main ? "default" : "outline"} className="min-h-[44px] justify-self-start">
        <Link to={href} state={state} aria-label={`${button.text} ${row.code}`}>{button.text}</Link>
      </Button>
    </li>
  );
}

export function PeopleAssetPage() {
  const { id = "" } = useParams();
  const q = useQuery({ queryKey: [...HR_ASSETS_KEY, "one", id], queryFn: () => hrAssetsApi.get(id), retry: false, refetchOnWindowFocus: false });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title={q.data ? `${q.data.model} · ${q.data.code}` : "Asset"} icon={Laptop} />
      <Link to="/app/people/assets" className="focus-ring inline-flex min-h-[44px] w-fit items-center rounded text-sm font-medium text-primary hover:underline">Back to assets</Link>
      <Load q={q} fallback="This asset could not be loaded.">
        {(asset) => <AssetDetail asset={asset} reload={() => q.refetch()} />}
      </Load>
    </div>
  );
}
