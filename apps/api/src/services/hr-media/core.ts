/** What the media and tag services share: the three areas, whose item something is, and the refusals. */
import type { Prisma } from "@prisma/client";
import { AppError } from "../../middleware/error.js";

export type Tx = Prisma.TransactionClient;
export type HrMediaOwnerKind = "ANNOUNCEMENT" | "SURVEY" | "LESSON";
export interface HrMediaOwner {
  kind: HrMediaOwnerKind;
  id: string;
}
export type HrMediaArea = "announcements" | "surveys" | "learning";
export const AREA_OF: Record<HrMediaOwnerKind, HrMediaArea> = { ANNOUNCEMENT: "announcements", SURVEY: "surveys", LESSON: "learning" };
export const OWNER_OF: Record<HrMediaArea, HrMediaOwnerKind> = { announcements: "ANNOUNCEMENT", surveys: "SURVEY", learning: "LESSON" };

/** MINE: whoever reads it. HR: whoever writes it. Under the address of the area, so its switch, Roles & access and the rules of the access log apply. */
export type HrMediaSide = "MINE" | "HR";
export const mediaUrl = (area: HrMediaArea, side: HrMediaSide, fileId: string): string => `/api/hr/${area}${side === "MINE" ? "/mine" : ""}/media/${fileId}`;

const FILE_PATH = /^\/api\/hr\/(?:announcements|surveys|learning)\/(?:mine\/)?media\/[\w-]{1,64}\/?$/i;
/** A request of a page for one of these files, and nothing else. `path`: the whole one, without the query. */
export const asksForMediaFile = (method: string, path: string): boolean => (method === "GET" || method === "HEAD") && FILE_PATH.test(path);

export const mediaNotFound = () => new AppError(404, "This picture or video is not available.", { code: "HR_MEDIA_NOT_FOUND" });
export const mediaInvalid = (message: string) => new AppError(422, message, { code: "HR_MEDIA_INVALID" });
