/**
 * What joining keeps encrypted with the HR field key (programme phase 5 D8, D16, D20): a joiner's details, their questions and the
 * answers, why they cannot join, and the note of a background check. Nothing else encrypts or reads these columns. Without keys every
 * door here is 503 HR_KEYS_MISSING. A row keeps its id when a joiner becomes an employee, so nothing is encrypted again then, except the
 * details, which are cut down to the sealed fields.
 */
import type { HrJoinerDetailsInput, HrJoinerSealedField } from "@timesheet/shared";
import { requireTenantContext } from "../../config/tenant-context.js";
import { decryptHrField, encryptHrField } from "../../utils/hr-crypto.js";

type Entity = "HrJoinerDetails" | "HrJoinerPortal" | "HrJoinerQuestion" | "HrBackgroundCheck";
type Field = "data" | "cannotJoin" | "text" | "answer" | "note";
const aad = (entity: Entity, id: string, field: Field) => ({ orgId: requireTenantContext().orgId, entity, id, field });

/** Only what was given; a cleared field is left out. */
export type HrJoinerData = { [K in keyof HrJoinerDetailsInput]?: NonNullable<HrJoinerDetailsInput[K]> };
export type HrJoinerSealedData = Pick<HrJoinerData, HrJoinerSealedField>;

export const sealHrJoinerData = (preJoinerId: string, data: HrJoinerData) => encryptHrField(JSON.stringify(data), aad("HrJoinerDetails", preJoinerId, "data"));
export const openHrJoinerData = (row: { preJoinerId: string; dataEnc: string }) => JSON.parse(decryptHrField(row.dataEnc, aad("HrJoinerDetails", row.preJoinerId, "data"))) as HrJoinerData;

export const sealHrCannotJoin = (preJoinerId: string, note: string) => encryptHrField(note, aad("HrJoinerPortal", preJoinerId, "cannotJoin"));
export const openHrCannotJoin = (preJoinerId: string, sealed: string) => decryptHrField(sealed, aad("HrJoinerPortal", preJoinerId, "cannotJoin"));

export const sealHrQuestion = (id: string, field: "text" | "answer", text: string) => encryptHrField(text, aad("HrJoinerQuestion", id, field));
export const openHrQuestion = (id: string, field: "text" | "answer", sealed: string) => decryptHrField(sealed, aad("HrJoinerQuestion", id, field));

export const sealHrCheckNote = (id: string, note: string) => encryptHrField(note, aad("HrBackgroundCheck", id, "note"));
export const openHrCheckNote = (id: string, sealed: string) => decryptHrField(sealed, aad("HrBackgroundCheck", id, "note"));
