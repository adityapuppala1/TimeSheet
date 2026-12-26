/** The steps of a joiner's page, for the joiner and for HR (programme phase 5 D7, D8): from what is on file, nothing else. PURE. */
import {
  HR_JOINER_FIELD_GROUP,
  HR_JOINER_FIELD_GROUP_LABELS,
  HR_JOINER_SEALED_FIELDS,
  hrJoinerFieldGroups,
  hrJoinerFields,
  type HrDocumentStatus,
  type HrJoinerDetailsView,
  type HrJoinerField,
  type HrJoinerFieldGroup,
  type HrJoinerRules,
  type HrJoinerSealedField,
  type HrPortalStep,
  type HrPortalStepState
} from "@timesheet/shared";
import { bankDisplay, maskSensitive } from "../hr-profile/profile-fields.js";
import type { HrJoinerData } from "./secrets.js";

/** By field: HR asked for it again, and why. It goes when the field is given. */
export type HrAskedAgain = Partial<Record<HrJoinerField, { reason: string; at: string }>>;

export const isHrFieldGiven = (data: HrJoinerData, field: HrJoinerField): boolean => {
  const value = data[field];
  return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null;
};
export const hrGivenFields = (data: HrJoinerData): HrJoinerField[] => hrJoinerFields.filter((f) => isHrFieldGiven(data, f));

const masked = (data: HrJoinerData, field: HrJoinerSealedField): string | null => {
  if (field === "bank") return data.bank ? maskSensitive("bank", bankDisplay(data.bank)) : null;
  const value = data[field];
  return value === undefined ? null : maskSensitive(field, value);
};

export function hrDetailsViewOf(data: HrJoinerData): HrJoinerDetailsView {
  return {
    open: {
      parentName: data.parentName ?? null,
      currentAddress: data.currentAddress ?? null,
      permanentAddress: data.permanentAddress ?? null,
      nationality: data.nationality ?? null,
      maritalStatus: data.maritalStatus ?? null,
      bloodGroup: data.bloodGroup ?? null,
      emergencyContacts: data.emergencyContacts ?? []
    },
    masked: Object.fromEntries(HR_JOINER_SEALED_FIELDS.map((f) => [f, masked(data, f)])) as HrJoinerDetailsView["masked"]
  };
}

/** One type that is asked for, with the joiner's present file. */
export interface HrStepDocument {
  typeId: string;
  title: string;
  required: boolean;
  file: { status: HrDocumentStatus; rejectReason: string | null; sentAt: Date } | null;
}
export interface HrStepPolicies {
  asked: number;
  accepted: number;
  lastAt: Date | null;
}

const STATE_OF: Record<HrDocumentStatus, HrPortalStepState> = { PENDING: "CHECKING", VERIFIED: "DONE", NOT_REQUIRED: "DONE", REJECTED: "AGAIN" };
export const hrDocumentStepState = (file: HrStepDocument["file"]): HrPortalStepState => (file === null ? "TODO" : STATE_OF[file.status]);

export const hrAskedFields = (rules: HrJoinerRules): HrJoinerField[] => hrJoinerFields.filter((f) => rules.fields[f] !== "OFF");

function groupStep(group: HrJoinerFieldGroup, rules: HrJoinerRules, data: HrJoinerData, again: HrAskedAgain, savedAt: Date | null): HrPortalStep | null {
  const fields = hrAskedFields(rules).filter((f) => HR_JOINER_FIELD_GROUP[f] === group);
  if (fields.length === 0) return null;
  const required = fields.filter((f) => rules.fields[f] === "REQUIRED");
  const sentBack = fields.map((f) => (isHrFieldGiven(data, f) ? undefined : again[f])).find((a) => a !== undefined);
  // Without a required field, one that is given finishes the step.
  const done = required.length > 0 ? required.every((f) => isHrFieldGiven(data, f)) : fields.some((f) => isHrFieldGiven(data, f));
  const base = { key: group, kind: group, title: HR_JOINER_FIELD_GROUP_LABELS[group], required: required.length > 0 };
  if (sentBack) return { ...base, state: "AGAIN", reason: sentBack.reason, at: null };
  return { ...base, state: done ? "DONE" : "TODO", reason: null, at: done ? (savedAt?.toISOString() ?? null) : null };
}

export interface HrStepFacts {
  acceptedAt: Date | null;
  rules: HrJoinerRules;
  data: HrJoinerData;
  again: HrAskedAgain;
  savedAt: Date | null;
  documents: readonly HrStepDocument[];
  policies: HrStepPolicies;
}

export function hrPortalStepsOf(facts: HrStepFacts): HrPortalStep[] {
  const group = (g: HrJoinerFieldGroup) => groupStep(g, facts.rules, facts.data, facts.again, facts.savedAt) ?? [];
  const documents = facts.documents.map((d): HrPortalStep => {
    const state = hrDocumentStepState(d.file);
    return { key: d.typeId, kind: "DOCUMENT", title: d.title, state, required: d.required, reason: state === "AGAIN" ? (d.file?.rejectReason ?? null) : null, at: d.file?.sentAt.toISOString() ?? null };
  });
  const { asked, accepted, lastAt } = facts.policies;
  const read = accepted >= asked;
  const policies: HrPortalStep[] = asked === 0 ? [] : [{ key: "POLICIES", kind: "POLICIES", title: "Read our policies", state: read ? "DONE" : "TODO", required: true, reason: null, at: read ? (lastAt?.toISOString() ?? null) : null }];
  const offer: HrPortalStep = { key: "OFFER", kind: "OFFER", title: "Accept the offer", state: "DONE", required: true, reason: null, at: facts.acceptedAt?.toISOString() ?? null };
  return [offer, group("PERSONAL"), group("EMERGENCY"), documents, group("BANK"), policies].flat();
}

/** Whether every required part of the details is there (the checklist's DETAILS action). */
export const hrDetailsComplete = (steps: readonly HrPortalStep[]): boolean => {
  const parts = steps.filter((s) => (hrJoinerFieldGroups as readonly string[]).includes(s.kind));
  return parts.length > 0 && parts.every((s) => !s.required || s.state === "DONE");
};
