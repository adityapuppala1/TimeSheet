/**
 * The calls for what comes out of an approved month: payslips, files and the least provident fund charge.
 * A file goes straight from the answer to the reader's downloads: it is never kept in a query or mutation cache, and the server
 * answers with "no-store".
 */
import type { HrSalaryFileKind, HrSalaryFileMake, HrSalaryFileMonths, HrSalaryFilesView, HrSalaryFundCharge, HrSalaryPayslips } from "@timesheet/shared";
import { readBlobRefusal, saveBlob } from "../lib/download";
import { HR_SALARY_KEY } from "./hr-salary-api";
import { api } from "./api";

export const SALARY_FILES_KEY = [...HR_SALARY_KEY, "files"] as const;

const base = "/hr/salary";
const run = (id: string) => `${base}/runs/${encodeURIComponent(id)}`;

type Answer = { data: Blob; headers?: unknown };
/** The server's file name. Across origins the browser may hide that header, so the caller says what it is otherwise. */
function nameIn(headers: unknown): string | null {
  const header = (headers as Record<string, unknown> | undefined)?.["content-disposition"];
  const found = typeof header === "string" ? /filename="([^"\\/]+)"/i.exec(header) : null;
  return found ? found[1] : null;
}
/** Saves the file and gives back its name. A refusal arrives as JSON inside a Blob: read, so its sentence and details can be shown. */
async function save(request: Promise<Answer>, otherwise: string): Promise<string> {
  const answer = await request.catch(async (error: unknown) => {
    throw await readBlobRefusal(error);
  });
  const name = nameIn(answer.headers) ?? otherwise;
  saveBlob(answer.data, name);
  return name;
}

/** As the server names them: a list for checking says so in its name. */
export const fileNameFor = (kind: HrSalaryFileKind, month: string, format: boolean): string => {
  const what = kind.toLowerCase().replaceAll("_", "-");
  return format ? `${what}-${month}.csv` : `FOR-CHECKING-not-official-${what}-${month}.csv`;
};

export const hrSalaryFilesApi = {
  myPayslips: async () => (await api.get<HrSalaryPayslips>(`${base}/me/payslips`)).data,
  myPayslip: (month: string) => save(api.get<Blob>(`${base}/me/payslips/${encodeURIComponent(month)}`, { responseType: "blob" }), `payslip-${month}.pdf`),
  payslipOf: (runId: string, userId: string, month: string) => save(api.get<Blob>(`${run(runId)}/people/${encodeURIComponent(userId)}/payslip`, { responseType: "blob" }), `payslip-${month}.pdf`),
  months: async () => (await api.get<HrSalaryFileMonths>(`${base}/files`)).data,
  view: async (runId: string) => (await api.get<HrSalaryFilesView>(`${run(runId)}/files`)).data,
  make: (runId: string, kind: HrSalaryFileKind, month: string, body: HrSalaryFileMake) =>
    save(api.post<Blob>(`${run(runId)}/files/${kind}`, body, { responseType: "blob" }), fileNameFor(kind, month, body.format !== null)),
  fundCharge: async (month: string) => (await api.get<HrSalaryFundCharge>(`${base}/pf-charge`, { params: { month } })).data
};
