/** The refusals of the pay routes (programme phase 8). Fixed texts, stable codes; none quotes what was typed, a name or an amount. */
import { AppError } from "../../middleware/error.js";

export const payNotFound = () => new AppError(404, "This pay record was not found.", { code: "HR_PAY_NOT_FOUND" });
export const payChanged = () => new AppError(409, "Somebody else changed this. Load the latest, then try again.", { code: "HR_PAY_CHANGED" });
export const payState = (message: string) => new AppError(409, message, { code: "HR_PAY_STATE" });
export const payWaiting = () => new AppError(409, "A change of this pay is already waiting for approval.", { code: "HR_PAY_WAITING" });
export const paySettingsChanged = () => new AppError(409, "Somebody else changed these settings. Load the latest, then make your change again.", { code: "HR_PAY_SETTINGS_CHANGED" });
export const payRoundEmpty = (message: string) => new AppError(409, message, { code: "HR_PAY_ROUND_EMPTY" });
export const payAsked = () => new AppError(409, "The managers were asked today already.", { code: "HR_PAY_ASKED" });
export const payInvalid = (message: string) => new AppError(422, message, { code: "HR_PAY_INVALID" });
export const payDate = (message: string) => new AppError(422, message, { code: "HR_PAY_DATE" });
export const payPerson = (message: string) => new AppError(422, message, { code: "HR_PAY_PERSON" });
export const payLinesOpen = (message: string) => new AppError(422, message, { code: "HR_PAY_LINES_OPEN" });
export const payOverBudget = () => new AppError(422, "The raises cost more than the budget. Say why, so that the approver knows.", { code: "HR_PAY_OVER_BUDGET" });
export const payLoadInvalid = (message: string) => new AppError(422, message, { code: "HR_PAY_LOAD_INVALID" });
export const paySelf = (message = "This is your own pay. A colleague has to prepare it.") => new AppError(403, message, { code: "HR_PAY_SELF" });
/** For the frame and for sending; the same code as for approving. */
export const payOwnLine = () => new AppError(403, "You are in this pay review yourself. A colleague has to change its frame and send it.", { code: "HR_PAY_OWN_LINE" });
export const PAY_OWN_LINE = Object.freeze({ code: "HR_PAY_OWN_LINE", message: "You are in this pay review, or worked on it. Somebody else must approve it." });
