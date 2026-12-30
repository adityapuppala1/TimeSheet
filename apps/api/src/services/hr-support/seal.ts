/** Sealed text of the support modules (programme phase 7 D4, D12, D13) of clearance (phase 8 D7) and of pay records (phase 8 D16): the HR key ring, bound to the workspace, the row and the field. */
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { decryptHrField, encryptHrField, hrKeyRingConfigured } from "../../utils/hr-crypto.js";

export type HrSealedEntity = "HrSalaryBonusYear" | "HrSalaryBonusLine" | "HrCase" | "HrCaseEvent" | "HrCaseFile" | "HrReceiptFile" | "HrPrivateCase" | "HrPrivateCaseEvent" | "HrPrivateCaseReader" | "HrPrivateCaseFile" | "HrPrivateCaseAccess" | "HrExitClearance" | "HrPayRecord" | "HrPayRound" | "HrPayRoundLine" | "HrSurveyAnswer" | "HrSurveyNamedAnswer" | "HrTrainingCertificate" | "HrLearningAttempt" | "HrServiceConnection" | "HrServiceRequest" | "HrServiceFile" | "HrBenefitEvent" | "HrBenefitFamilyMember" | "HrBenefitNominee" | "HrBenefitEnrolment" | "HrBenefitFile" | "HrBenefitInsurerLine" | "HrSalaryEntry" | "HrSalaryItem" | "HrSalaryMovement" | "HrSalaryRun" | "HrSalaryResult" | "HrSalaryNote" | "HrSalaryCorrection" | "HrSalaryClaim" | "HrSalaryPreviousIncome" | "HrSalaryProof" | "HrSalaryFile" | "HrSalarySettlement";

const aad = (entity: HrSealedEntity, id: string, field: string) => ({ orgId: requireTenantContext().orgId, entity, id, field });

export const sealHrText = (entity: HrSealedEntity, id: string, field: string, text: string): string => encryptHrField(text, aad(entity, id, field));

/** null stays null: erased, or never written. */
export const openHrText = (entity: HrSealedEntity, id: string, field: string, sealed: string | null): string | null => (sealed === null ? null : decryptHrField(sealed, aad(entity, id, field)));

export function assertHrKeysReady(): void {
  if (!hrKeyRingConfigured()) throw new AppError(409, "This cannot be stored yet. Ask whoever runs the server to set HR_DATA_KEYS.", { code: "HR_KEYS_MISSING" });
}
