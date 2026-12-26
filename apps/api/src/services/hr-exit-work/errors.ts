/** The refusals of the exit work routes (programme phase 8). Fixed texts, stable codes; none quotes what was typed. */
import { AppError } from "../../middleware/error.js";

export const exitChanged = () => new AppError(409, "Somebody else changed this. Load the latest, then try again.", { code: "HR_EXIT_CHANGED" });
export const exitState = (message: string) => new AppError(409, message, { code: "HR_EXIT_STATE" });
export const exitInvalid = (message: string) => new AppError(422, message, { code: "HR_EXIT_INVALID" });
export const exitForbidden = () => new AppError(403, "You can't do this for this exit.", { code: "HR_EXIT_FORBIDDEN" });
export const settlementState = (message: string) => new AppError(409, message, { code: "HR_EXIT_SETTLEMENT_STATE" });
export const clearanceOff = () => new AppError(409, "Clearance is switched off. Switch it on under Exits and probation first.", { code: "HR_CLEARANCE_OFF" });
export const clearanceNote = (message: string) => new AppError(422, message, { code: "HR_CLEARANCE_NOTE" });
export const clearanceReminded = () => new AppError(409, "These people were reminded today already.", { code: "HR_CLEARANCE_REMINDED" });
export const handoverPerson = (message: string) => new AppError(422, message, { code: "HR_HANDOVER_PERSON" });
export const exitPersonInvalid = () => new AppError(422, "Choose an active person.", { code: "HR_EXIT_PERSON_INVALID" });
export const exitSettingsChanged = () => new AppError(409, "Somebody else changed these settings. Load the latest, then make your change again.", { code: "HR_EXIT_SETTINGS_CHANGED" });
