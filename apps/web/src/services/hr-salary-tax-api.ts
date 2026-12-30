/**
 * The tax calls of the salary screens: the person's own (/hr/salary/me/tax) and the desk where proofs are checked
 * (/hr/salary/declarations). Every answer that shows a declaration is recorded by the server, so nothing is asked twice.
 */
import type {
  HrSalaryDeclarationDecision,
  HrSalaryDeclarationInput,
  HrSalaryDeclarationList,
  HrSalaryDeclarationView,
  HrSalaryMyTax,
  HrSalaryTaxCompare,
  HrSalaryTaxRegime
} from "@timesheet/shared";
import { readBlobRefusal } from "../lib/download";
import { HR_SALARY_KEY } from "./hr-salary-api";
import { api } from "./api";

export const MY_TAX_KEY = [...HR_SALARY_KEY, "my-tax"] as const;
export const TAX_DESK_KEY = [...HR_SALARY_KEY, "declarations"] as const;

const mine = "/hr/salary/me/tax";
const desk = "/hr/salary/declarations";
const one = (id: string) => `${desk}/${encodeURIComponent(id)}`;

/** A refused file answers with JSON inside a Blob: read it, so the server's sentence can be shown. */
const fileAt = async (url: string): Promise<Blob> =>
  (await api.get<Blob>(url, { responseType: "blob" }).catch(async (error: unknown) => { throw await readBlobRefusal(error); })).data;

export const hrSalaryTaxApi = {
  mine: async (year?: string) => (await api.get<HrSalaryMyTax>(mine, { params: year ? { year } : {} })).data,
  compare: async (year: string) => (await api.get<HrSalaryTaxCompare>(`${mine}/compare`, { params: { year } })).data,
  choose: async (body: { year: string; seen: number; regime: HrSalaryTaxRegime }) => (await api.put<HrSalaryMyTax>(`${mine}/choice`, body)).data,
  save: async (body: HrSalaryDeclarationInput) => (await api.put<HrSalaryMyTax>(`${mine}/declaration`, body)).data,
  addProof: async (data: { year: string; seen: number; itemId: string }, file: File) => {
    const body = new FormData();
    body.append("data", JSON.stringify(data));
    // A neutral name: the name on the person's disk can tell what is in it. The server needs the extension only.
    const dot = file.name.lastIndexOf(".");
    body.append("file", file, `proof${dot < 0 ? "" : file.name.slice(dot).toLowerCase()}`);
    return (await api.post<HrSalaryMyTax>(`${mine}/proofs`, body, { headers: { "Content-Type": "multipart/form-data" } })).data;
  },
  removeProof: async (proofId: string, seen: number) => (await api.post<HrSalaryMyTax>(`${mine}/proofs/${encodeURIComponent(proofId)}/remove`, { seen })).data,
  myProof: (proofId: string) => fileAt(`${mine}/proofs/${encodeURIComponent(proofId)}`),

  list: async (params: { year?: string; all?: "1"; q?: string; page: number }) => (await api.get<HrSalaryDeclarationList>(desk, { params: { ...params, page: String(params.page) } })).data,
  declaration: async (id: string) => (await api.get<HrSalaryDeclarationView>(one(id))).data,
  proof: (id: string, proofId: string) => fileAt(`${one(id)}/proofs/${encodeURIComponent(proofId)}`),
  decide: async (id: string, body: HrSalaryDeclarationDecision) => (await api.post<HrSalaryDeclarationView>(`${one(id)}/decide`, body)).data,
  open: async (body: { userId: string; year: string; until: string }) => (await api.post<HrSalaryDeclarationView>(`${desk}/open`, body)).data
};
