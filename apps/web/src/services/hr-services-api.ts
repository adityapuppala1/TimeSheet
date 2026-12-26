/** Client for /hr/services/*. Contract: packages/shared/src/hrms-connectors.ts. */
import {
  HR_SERVICE_PATHS,
  type HrCheckFinish,
  type HrCheckStart,
  type HrPostingStart,
  type HrServiceConnect,
  type HrServiceKind,
  type HrServiceLeft,
  type HrServiceLogRow,
  type HrServicePanel,
  type HrServiceSetup,
  type HrServiceSetupSaved,
  type HrServiceStep,
  type HrSignatureStart
} from "@timesheet/shared";
import { api } from "./api";

export const HR_SERVICES_KEY = ["hr", "services"] as const;
const root = "/hr/services";
const of = (kind: HrServiceKind, id: string) => `${root}/${HR_SERVICE_PATHS[kind]}/of/${encodeURIComponent(id)}`;
const at = (kind: HrServiceKind, id: string) => `${root}/${HR_SERVICE_PATHS[kind]}/${encodeURIComponent(id)}`;

export const hrServicesApi = {
  /** `id`: of the job, the application or the offer. */
  panel: async (kind: HrServiceKind, id: string) => (await api.get<HrServicePanel>(of(kind, id))).data,
  start: async (kind: HrServiceKind, id: string, input: HrPostingStart | HrCheckStart | HrSignatureStart) => (await api.post<HrServicePanel>(of(kind, id), input)).data,
  step: async (kind: HrServiceKind, id: string, step: HrServiceStep, version: number) => (await api.post<HrServicePanel>(`${at(kind, id)}/${step}`, { version })).data,
  finish: async (id: string, input: HrCheckFinish) => (await api.post<HrServicePanel>(`${at("BACKGROUND_CHECK", id)}/finish`, input)).data,
  /** `data` first, then `file`. */
  upload: async (kind: HrServiceKind, id: string, version: number, file: File) => {
    const form = new FormData();
    form.append("data", JSON.stringify({ version: String(version) }));
    form.append("file", file);
    return (await api.post<HrServicePanel>(`${at(kind, id)}/file`, form, { headers: { "Content-Type": "multipart/form-data" } })).data;
  },
  file: async (kind: HrServiceKind, id: string) => (await api.get<Blob>(`${at(kind, id)}/file`, { responseType: "blob" })).data,

  setup: async () => (await api.get<HrServiceSetup>(`${root}/setup`)).data,
  log: async (kind: HrServiceKind) => (await api.get<HrServiceLogRow[]>(`${root}/setup/${kind}/log`)).data,
  connect: async (kind: HrServiceKind, input: HrServiceConnect) => (await api.put<HrServiceSetupSaved>(`${root}/setup/${kind}`, input)).data,
  test: async (kind: HrServiceKind) => (await api.post<HrServiceSetup>(`${root}/setup/${kind}/test`, {})).data,
  newSecret: async (kind: HrServiceKind, version: number) => (await api.post<HrServiceSetupSaved>(`${root}/setup/${kind}/new-secret`, { version })).data,
  /** `leaveBehind`: the person deletes by hand what the service still has to delete. */
  disconnect: async (kind: HrServiceKind, version: number, leaveBehind: boolean) => (await api.post<HrServiceSetup>(`${root}/setup/${kind}/disconnect`, { version, ...(leaveBehind ? { leaveBehind } : {}) })).data,
  /** Still to delete at a service. Also while the module is off. */
  left: async () => (await api.get<HrServiceLeft>(`${root}/setup/left`)).data,
  /** Deleted at the service by hand. */
  removed: async (id: string) => (await api.post<HrServiceLeft>(`${root}/setup/left/${encodeURIComponent(id)}/done`, {})).data
};
