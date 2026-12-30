/** The legal rules of salary and tax in the platform console. Every answer is the whole view. */
import type { PayrollRuleInput, PayrollRulesView, PayrollProfessional } from "@timesheet/shared";
import { platformAdminApi } from "./platform-admin-api";

export const PAYROLL_RULES_KEY = ["platform-admin", "payroll-rules"] as const;
const base = "/payroll-rules";
const one = (id: string) => `${base}/${encodeURIComponent(id)}`;
const data = async (request: Promise<{ data: PayrollRulesView }>) => (await request).data;

export const payrollRulesApi = {
  list: () => data(platformAdminApi.get(base)),
  loadDrafts: () => data(platformAdminApi.post(`${base}/load-drafts`, {})),
  enter: (rule: PayrollRuleInput) => data(platformAdminApi.post(base, rule)),
  change: (id: string, version: number, rule: PayrollRuleInput) => data(platformAdminApi.put(one(id), { version, rule })),
  approve: (id: string, version: number, professional: PayrollProfessional) => data(platformAdminApi.post(`${one(id)}/approve`, { version, professional })),
  end: (id: string, version: number, to: string) => data(platformAdminApi.post(`${one(id)}/end`, { version, to })),
  withdraw: (id: string, version: number, reason: string) => data(platformAdminApi.post(`${one(id)}/withdraw`, { version, reason })),
  savePlatform: (body: { version: number; enabled: boolean; lastCheckOn: string | null }) => data(platformAdminApi.put(`${base}/platform`, body)),
  /** Records nothing yet: 202, another owner agrees in Approvals. The console asks for a reason before it is sent. */
  requestApproval: async (version: number, professional: PayrollProfessional): Promise<{ pending: true; message?: string }> => (await platformAdminApi.post(`${base}/platform/approval`, { version, professional })).data,
  takeBackApproval: (version: number) => data(platformAdminApi.post(`${base}/platform/approval/withdraw`, { version }))
};
