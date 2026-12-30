/**
 * /app/people/salary/files and /app/people/salary/runs/:id/files: files of approved months, for whoever is named to make them. The right
 * opens these two pages and no run and no result.
 */
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FileDown } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import type { HrSalaryFileMade, HrSalaryFileOffer, HrSalaryFilesView, HrSalaryMyAccess } from "@timesheet/shared";
import { dayName, inr, monthName, noticeText, readsRuns } from "../../../lib/hr-salary";
import { serverMessage } from "../../../lib/payroll";
import { useSalaryAccess } from "../../../lib/use-hr-salary";
import { SALARY_QUERY } from "../../../services/hr-salary-api";
import { SALARY_FILES_KEY, hrSalaryFilesApi } from "../../../services/hr-salary-files-api";
import { NoteBox, Tag, WorkCard } from "../../exit-work/exit-ui";
import { errorCode, errorStatus } from "../../joining/use-hr-write";
import { PayNotFound, Restricted, RTable, type Column } from "../../pay/pay-ui";
import { HrLoadError, HR_CARD_CLASS } from "../../people/hr-org-ui";
import { HrEmptyState, HrPageHeader } from "../../people/ui";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { SalaryGate } from "../SalaryGate";
import { ApprovalEnded, Facts, TrialNote } from "../salary-ui";
import { FundCharge } from "./FundCharge";
import { MakeFileSheet } from "./MakeFileSheet";
import { NoAccount } from "./NoAccount";
import { FILES_TEXT, PART_LABELS } from "./words";

/** Both pages are for the named right only. */
function ForFiles({ children }: Readonly<{ children: (access: HrSalaryMyAccess) => React.ReactNode }>) {
  const access = useSalaryAccess();
  if (access.data && !access.data.files) return <PayNotFound />;
  if (access.isError) return <HrLoadError error={access.error} fallback="The page could not be loaded." onRetry={() => access.refetch()} />;
  if (!access.data) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the files" />;
  return children(access.data);
}

const stateText = (m: { state: "APPROVED" | "PAID"; paidOn: string | null }) => (m.state === "PAID" && m.paidOn ? `Paid on ${dayName(m.paidOn)}` : "Approved, payment not recorded yet");

export const PeopleSalaryFilesPage = () => <SalaryGate><ForFiles>{(access) => <Months access={access} />}</ForFiles></SalaryGate>;
function Months({ access }: Readonly<{ access: HrSalaryMyAccess }>) {
  const q = useQuery({ queryKey: [...SALARY_FILES_KEY, "months"], queryFn: hrSalaryFilesApi.months, ...SALARY_QUERY });
  if (errorStatus(q.error) === 404 || errorStatus(q.error) === 403) return <PayNotFound />;
  return (
    <div className="grid min-w-0 gap-4">
      {readsRuns(access) && (
        <Button asChild variant="ghost" className="min-h-[44px] justify-self-start px-2">
          <Link to="/app/people/salary"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Salary runs</Link>
        </Button>
      )}
      <HrPageHeader title="Salary files" icon={FileDown} description="Files of approved months, for a person to check and upload." actions={<Restricted />} />
      <TrialNote text={noticeText(access)} />
      <NoteBox>{FILES_TEXT}</NoteBox>
      {q.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading months" />}
      {!q.isLoading && !q.data && <HrLoadError error={q.error} fallback="The months could not be loaded." onRetry={() => q.refetch()} />}
      {q.data?.items.length === 0 && <HrEmptyState icon={FileDown} title="No approved month yet" description="Files can be made once a salary run is approved." />}
      <ul aria-label="Approved months" className="grid min-w-0 gap-3">
        {q.data?.items.map((m) => {
          const title = m.person === null ? monthName(m.month) : `${monthName(m.month)}, final settlement of ${m.person}`;
          return (
            <li key={m.runId} className={HR_CARD_CLASS}>
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h2 className="min-w-0 break-words text-base font-semibold">{title}</h2>
                <Tag tone="success">{m.state === "PAID" ? "Paid" : "Approved"}</Tag>
              </div>
              <p className="text-sm text-muted-foreground">{stateText(m)}</p>
              <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
                <Link to={`/app/people/salary/runs/${encodeURIComponent(m.runId)}/files`} aria-label={`Open the files of ${title}`}>Open</Link>
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export const PeopleSalaryRunFilesPage = () => <SalaryGate><ForFiles>{(access) => <OneRun access={access} />}</ForFiles></SalaryGate>;
function OneRun({ access }: Readonly<{ access: HrSalaryMyAccess }>) {
  const { id = "" } = useParams();
  const q = useQuery({ queryKey: [...SALARY_FILES_KEY, "run", id], queryFn: () => hrSalaryFilesApi.view(id), ...SALARY_QUERY });
  const back = (
    <Button asChild variant="ghost" className="min-h-[44px] justify-self-start px-2">
      <Link to="/app/people/salary/files"><ArrowLeft className="h-4 w-4" aria-hidden="true" />All months with files</Link>
    </Button>
  );
  if (errorStatus(q.error) === 404 || errorStatus(q.error) === 403) return <PayNotFound />;
  if (errorCode(q.error) === "HR_SALARY_STATE") return <div className="grid min-w-0 gap-4">{back}<NoteBox tone="warn" role="alert">{serverMessage(q.error, "")}</NoteBox></div>;
  return (
    <div className="grid min-w-0 gap-4">
      {back}
      {q.isLoading && <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the files" />}
      {!q.isLoading && !q.data && <HrLoadError error={q.error} fallback="The files could not be loaded." onRetry={() => q.refetch()} />}
      {q.data && <FilesOfRun view={q.data} setup={access.setup} reload={() => q.refetch()} />}
    </div>
  );
}

function FilesOfRun({ view, setup, reload }: Readonly<{ view: HrSalaryFilesView; setup: boolean; reload: () => Promise<unknown> }>) {
  const [making, setMaking] = useState<HrSalaryFileOffer | null>(null);
  const [saved, setSaved] = useState("");
  const settlement = view.payments !== null;
  return (
    <>
      <HrPageHeader title={`${settlement ? "Files of a final settlement" : "Files"}, ${monthName(view.month)}`} icon={FileDown} description="Each file is made from the approved figures when you ask. Making one is recorded." actions={<><Tag tone="success">{view.state === "PAID" ? "Paid" : "Approved"}</Tag><Restricted /></>} />
      <TrialNote text={view.notChecked} />
      <ApprovalEnded text={view.approvalEnded} />
      <NoteBox tone="warn"><span className="font-semibold">{view.warning}</span> {FILES_TEXT}</NoteBox>
      {view.payments ? (
        <WorkCard title="The two payments">
          <Facts label="The two payments" rows={view.payments.map((p) => ({ name: PART_LABELS[p.part], note: [p.dueOn && `Last day ${dayName(p.dueOn)}`, p.paidOn ? `paid on ${dayName(p.paidOn)}` : "not recorded as paid"].filter(Boolean).join(", "), value: inr(p.amount) }))} />
        </WorkCard>
      ) : (
        <p className="text-sm text-muted-foreground">{stateText(view)}</p>
      )}
      <p role="status" className="break-all text-sm font-medium empty:hidden">{saved && `Downloaded: ${saved}. It was not sent anywhere.`}</p>
      <div className="grid min-w-0 items-start gap-4 md:grid-cols-2">
        {view.offers.map((offer) => (
          <Offer key={offer.kind} offer={offer} setup={setup} onMake={() => { setSaved(""); setMaking(offer); }} />
        ))}
      </div>
      {!settlement && <FundCharge month={view.month} />}
      <Made made={view.made} />
      {making && (
        <MakeFileSheet
          view={view}
          offer={view.offers.find((o) => o.kind === making.kind) ?? making}
          onClose={() => setMaking(null)}
          onStale={() => { reload().catch(() => undefined); }}
          onMade={(name) => {
            setMaking(null);
            setSaved(name);
            reload().catch(() => undefined);
          }}
        />
      )}
    </>
  );
}

function Offer({ offer, setup, onMake }: Readonly<{ offer: HrSalaryFileOffer; setup: boolean; onMake: () => void }>) {
  return (
    <WorkCard title={offer.label}>
      <p className="text-sm">{`${offer.kind === "JOURNAL" ? "Net pay in it" : "Comes to"}: `}<span className="font-semibold tabular-nums">{inr(offer.total)}</span></p>
      {offer.noFormat ? <NoteBox>{offer.noFormat}</NoteBox> : <p className="break-words text-sm text-muted-foreground">{`Approved layouts: ${offer.formats.map((f) => f.name).join(", ")}.`}</p>}
      {offer.noAccount && <NoAccount missing={offer.noAccount} />}
      {offer.stopped ? (
        <>
          <NoteBox tone="warn">{offer.stopped}</NoteBox>
          {offer.kind === "JOURNAL" && setup && <Link className="focus-ring inline-flex min-h-[44px] items-center justify-self-start rounded text-sm font-medium underline" to="/app/people/salary/setup">Enter the accounts in Salary set-up</Link>}
        </>
      ) : (
        <Button variant="outline" className="min-h-[44px] justify-self-start" aria-label={`Make file: ${offer.label}`} onClick={onMake}>Make file…</Button>
      )}
    </WorkCard>
  );
}

const whenText = (at: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(at));
const notesOf = (m: HrSalaryFileMade): string[] => [
  ...(m.numbers ? [`Whole numbers: ${m.reason}`] : []),
  ...(m.accountsReason ? [`Changed accounts confirmed: ${m.accountsReason}`] : []),
  ...(m.afterPayment ? ["Made after the payment was recorded."] : [])
];
const KIND_LABELS: Record<HrSalaryFileMade["kind"], string> = { PF: "Provident fund", ESI: "State Insurance", PROFESSIONAL_TAX: "Professional tax", INCOME_TAX: "Income tax for the statement", BANK: "Bank payment list", JOURNAL: "Accounting journal" };
const COLUMNS: Column<HrSalaryFileMade>[] = [
  { head: "File", cell: (m) => <span className="font-medium">{m.part ? `${KIND_LABELS[m.kind]} (${PART_LABELS[m.part].toLowerCase()})` : KIND_LABELS[m.kind]}</span> },
  { head: "Layout", cell: (m) => m.formatName ?? "List for checking" },
  { head: "Made", cell: (m) => <>{whenText(m.madeAt)}<span className="block text-xs text-muted-foreground">{`by ${m.madeBy?.name ?? "somebody"}`}</span></> },
  { head: "Lines", right: true, cell: (m) => <span className="tabular-nums">{m.rows}</span> },
  {
    head: "Recorded",
    cell: (m) => (
      <>
        {notesOf(m).map((n) => <p key={n} className="break-words text-xs">{n}</p>)}
        <p className="text-xs text-muted-foreground">{`Mark of the bytes: ${m.sha256.slice(0, 12)}`}</p>
      </>
    )
  }
];
function Made({ made }: Readonly<{ made: HrSalaryFileMade[] }>) {
  return (
    <section aria-label="Files made" className={HR_CARD_CLASS}>
      <h2 className="text-base font-semibold">Files made</h2>
      <p className="text-xs text-muted-foreground">The newest 100. The content of none is kept: a file is made again when it is needed.</p>
      {made.length === 0 ? <p className="text-sm text-muted-foreground">No file of this month was made yet.</p> : <RTable label="Files made" columns={COLUMNS} rows={made} keyOf={(m) => m.id} />}
    </section>
  );
}
