/**
 * WHAT: outside services for hiring (part F item 7 of docs/superpowers/plans/2026-12-26-hrms-access-and-gaps.md), served under
 * /api/hr/services: posting a job on a board, asking for a background check, collecting a signature. Everything works by hand; a
 * connected service only does the sending and the asking. No vendor's API is assumed anywhere here.
 */
import { z } from "zod";
import { hrDay, hrOptionalPlainText, hrPlainText, hrSeenVersion } from "./hrms-audience.js";
import { hrStrictObject } from "./hrms-documents.js";
import type { HrOrgPerson } from "./hrms-organisation.js";

export const hrServiceKinds = ["JOB_BOARD", "BACKGROUND_CHECK", "E_SIGNATURE"] as const;
export type HrServiceKind = (typeof hrServiceKinds)[number];
export const HR_SERVICE_KIND_LABELS: Record<HrServiceKind, string> = { JOB_BOARD: "Job boards", BACKGROUND_CHECK: "Background checks", E_SIGNATURE: "E-signature" };
/** The part of the path that belongs to a kind: /api/hr/services/<part>. */
export const HR_SERVICE_PATHS = { JOB_BOARD: "postings", BACKGROUND_CHECK: "checks", E_SIGNATURE: "signatures" } as const satisfies Record<HrServiceKind, string>;

/** WAITING: about to be sent. OPEN: with the service, or going on by hand. */
export const hrServiceStatuses = ["WAITING", "OPEN", "DONE", "DECLINED", "CANCELLED", "FAILED"] as const;
export type HrServiceStatus = (typeof hrServiceStatuses)[number];
export const HR_SERVICE_STATUS_LABELS: Record<HrServiceKind, Record<HrServiceStatus, string>> = {
  JOB_BOARD: { WAITING: "Being sent", OPEN: "Online", DONE: "Taken down", DECLINED: "Refused by the board", CANCELLED: "Cancelled", FAILED: "Not sent" },
  BACKGROUND_CHECK: { WAITING: "Being sent", OPEN: "Under way", DONE: "Finished", DECLINED: "Refused by the service", CANCELLED: "Cancelled", FAILED: "Not sent" },
  E_SIGNATURE: { WAITING: "Being sent", OPEN: "Waiting for the signature", DONE: "Signed", DECLINED: "They did not sign", CANCELLED: "Cancelled", FAILED: "Not sent" }
};
export const isHrServiceOver = (status: HrServiceStatus): boolean => status === "DONE" || status === "DECLINED" || status === "CANCELLED";

/** What went wrong, in words. Codes are all the log and the database keep. */
export const HR_SERVICE_ERRORS = {
  NO_ANSWER: "The service did not answer.",
  BUSY: "The service is busy.",
  REFUSED: "The service refused it. Check the details, or ask them why.",
  KEY_REFUSED: "The service refused the key.",
  ADDRESS_BLOCKED: "The address of the service is not allowed.",
  BAD_ANSWER: "The service answered with something that could not be read.",
  UNCLEAR: "The service may have received it, but did not confirm. Look there first, so that it is not sent twice.",
  DISCONNECTED: "The service is no longer connected.",
  NOT_POSSIBLE: "It could not be sent any more, because something changed first.",
  FILE_REFUSED: "The file of the service could not be accepted. Ask them for another one, and upload it here.",
  FILE_MISSING: "The service says it is signed, but sent no file. Get the signed letter from them and upload it here.",
  FILE_LATER: "The file of the service could not be checked or stored just now. It is tried again later.",
  RESUME_LATER: "A résumé could not be checked or stored just now. That person is taken in later, with their file.",
  NOTICE_MISSING: "People applied on the board, but they are held back: write the candidate privacy notice in the hiring settings first. Then they come in.",
  TOO_MANY: "More people applied than are taken in at once. The rest come in later.",
  NOT_KNOWN: "It is not known whether the service has it. Look for it there, and delete it if it is there.",
  FAULT: "Something went wrong here. Try again."
} as const;
export type HrServiceErrorCode = keyof typeof HR_SERVICE_ERRORS;

/* ---------- What a person records or sends ---------- */

const address = z
  .string("Paste a web address.")
  .trim()
  .max(1000, "Use 1000 characters or fewer.")
  .refine((text) => text === "" || /^https?:\/\/[^\s]+$/i.test(text), "Paste a full web address that starts with https://.");

export const hrBackgroundCheckTypes = ["IDENTITY", "ADDRESS", "EDUCATION", "EMPLOYMENT", "COURT"] as const;
export type HrBackgroundCheckType = (typeof hrBackgroundCheckTypes)[number];
export const HR_BACKGROUND_CHECK_TYPE_LABELS: Record<HrBackgroundCheckType, string> = { IDENTITY: "Identity", ADDRESS: "Address", EDUCATION: "Education", EMPLOYMENT: "Earlier jobs", COURT: "Court records" };
export const hrConsentWays = ["FORM", "EMAIL", "LETTER"] as const;
export type HrConsentWay = (typeof hrConsentWays)[number];
export const HR_CONSENT_WAY_LABELS: Record<HrConsentWay, string> = { FORM: "A signed form", EMAIL: "An email", LETTER: "A clause in their letter" };

const BOARD_NAME = "Name the job board.";
export const hrPostingStartSchema = z.discriminatedUnion("by", [
  hrStrictObject({ by: z.literal("SERVICE") }),
  hrStrictObject({ by: z.literal("HAND"), title: hrPlainText(BOARD_NAME, 120), url: address, openedOn: hrDay })
]);
export type HrPostingStart = z.infer<typeof hrPostingStartSchema>;

/** Nothing is asked of anybody before the person has agreed. */
const consent = {
  agreed: z.literal(true, "Confirm that the person agreed. Without it no check may start."),
  consentHow: z.enum(hrConsentWays, "Choose how they agreed."),
  consentOn: hrDay,
  checks: z.array(z.enum(hrBackgroundCheckTypes)).min(1, "Choose at least one check.").max(hrBackgroundCheckTypes.length)
};
export const hrCheckStartSchema = z.discriminatedUnion("by", [
  hrStrictObject({ by: z.literal("SERVICE"), ...consent }),
  hrStrictObject({ by: z.literal("HAND"), title: hrPlainText("Name who does the check.", 120), openedOn: hrDay, ...consent })
]);
export type HrCheckStart = z.infer<typeof hrCheckStartSchema>;

export const hrSignatureStartSchema = z.discriminatedUnion("by", [
  hrStrictObject({ by: z.literal("SERVICE") }),
  hrStrictObject({ by: z.literal("HAND"), title: hrPlainText("Say how the letter went out, for example on paper.", 120), openedOn: hrDay })
]);
export type HrSignatureStart = z.infer<typeof hrSignatureStartSchema>;

export const hrCheckResults = ["CLEAR", "CONCERN", "INCOMPLETE"] as const;
export type HrCheckResult = (typeof hrCheckResults)[number];
export const HR_CHECK_RESULT_LABELS: Record<HrCheckResult, string> = { CLEAR: "No concerns", CONCERN: "Needs a decision", INCOMPLETE: "Could not be completed" };
export const hrCheckFinishSchema = hrStrictObject({ version: hrSeenVersion, result: z.enum(hrCheckResults, "Choose a result."), note: hrOptionalPlainText(1000) });
export type HrCheckFinish = z.infer<typeof hrCheckFinishSchema>;

/** Every other step names only the row it saw. */
export const hrServiceStepSchema = hrStrictObject({ version: hrSeenVersion });
export const hrServiceSteps = ["again", "changes", "close", "cancel", "refresh", "declined", "withdrawn"] as const;
export type HrServiceStep = (typeof hrServiceSteps)[number];
/** A form with a file sends its fields as text. */
export const hrServiceFileSchema = hrStrictObject({ version: z.string().regex(/^\d{1,9}$/) });

/* ---------- What a panel shows ---------- */

export interface HrServiceHistoryRow {
  at: string;
  action: HrServiceAction;
  outcome: HrServiceOutcome;
  code: HrServiceErrorCode | null;
  by: HrOrgPerson | null;
}
export interface HrServiceItem {
  id: string;
  kind: HrServiceKind;
  status: HrServiceStatus;
  /** Recorded by a person. false: a connected service has it. */
  byHand: boolean;
  /** The board, the company, or the service. */
  title: string;
  url: string | null;
  openedOn: string | null;
  doneAt: string | null;
  createdBy: HrOrgPerson | null;
  /** The job changed since it was sent. */
  outdated: boolean;
  /** The version of the offer that went out. */
  offerVersion: number | null;
  error: HrServiceErrorCode | null;
  /** Of a check. */
  consent: { on: string; how: HrConsentWay; by: HrOrgPerson | null; withdrawnOn: string | null } | null;
  checks: HrBackgroundCheckType[];
  result: HrCheckResult | null;
  note: string | null;
  file: { id: string; name: string; addedAt: string } | null;
  history: HrServiceHistoryRow[];
  version: number;
  can: Record<HrServiceStep | "finish" | "upload", boolean>;
}
export interface HrServicePanel {
  kind: HrServiceKind;
  items: HrServiceItem[];
  /** The connected service, usable now. */
  service: { name: string; test: boolean } | null;
  /** The text and the link to post by hand. */
  posting: { text: string; url: string | null } | null;
  /** Why nothing can be started now, in words. */
  blocked: string | null;
  can: { start: boolean };
}

/* ---------- Settings ---------- */

export const hrServiceActions = ["PUBLISH", "UPDATE", "CLOSE", "REQUEST", "SEND", "CANCEL", "FETCH", "TEST", "CONNECTED", "CHANGED", "DISCONNECTED", "NEW_SECRET", "MESSAGE", "APPLICATION", "RECORDED", "FINISHED", "DECLINED", "FILE", "AGAIN", "WITHDRAWN", "REMOVED"] as const;
export type HrServiceAction = (typeof hrServiceActions)[number];
export const HR_SERVICE_ACTION_LABELS: Record<HrServiceAction, string> = {
  PUBLISH: "Job sent",
  UPDATE: "Changes sent",
  CLOSE: "Taken down",
  REQUEST: "Check requested",
  SEND: "Letter sent",
  CANCEL: "Cancelled",
  FETCH: "Status asked",
  TEST: "Connection tested",
  CONNECTED: "Connected",
  CHANGED: "Connection changed",
  DISCONNECTED: "Disconnected",
  NEW_SECRET: "New signing key",
  MESSAGE: "Message received",
  APPLICATION: "Application received",
  RECORDED: "Recorded by hand",
  FINISHED: "Finished",
  DECLINED: "Declined",
  FILE: "File added",
  AGAIN: "Sent again by a person",
  WITHDRAWN: "Consent withdrawn",
  REMOVED: "Deleted at the service by hand"
};
export const hrServiceOutcomes = ["OK", "FAILED", "REFUSED", "REPEAT"] as const;
export type HrServiceOutcome = (typeof hrServiceOutcomes)[number];
export const HR_SERVICE_OUTCOME_LABELS: Record<HrServiceOutcome, string> = { OK: "Worked", FAILED: "Did not work", REFUSED: "Refused", REPEAT: "Already received" };

export interface HrServiceField {
  key: string;
  label: string;
  help: string;
  /** A secret is stored encrypted and never shown again. */
  secret: boolean;
  required: boolean;
  /** Where the key is sent: the key has to be typed again when it changes. */
  address?: boolean;
  choices: Array<{ value: string; label: string }> | null;
}
export interface HrServiceProviderView {
  id: string;
  name: string;
  fields: HrServiceField[];
}
/** A vendor that cannot be connected yet: what to ask them for. */
export interface HrServiceVendor {
  name: string;
  about: string;
}
/** The same questions for every vendor: without the answers no connection can be built. */
export const HR_SERVICE_VENDOR_QUESTIONS: Record<HrServiceKind, readonly string[]> = {
  JOB_BOARD: [
    "A recruiter or company account that includes their API, and the price per posting.",
    "The API papers: how to post, change and close a job, and how applications are handed over.",
    "A test account with its own keys, and the keys for the real one.",
    "How they sign the messages they send, and how a repeated message is recognised."
  ],
  BACKGROUND_CHECK: [
    "An agreement on data processing: what they keep, where, for how long, and how it is deleted on request.",
    "The wording of consent they need from the person.",
    "The API papers, a test account and the keys: how to ask for a check, read its status and fetch the report.",
    "How they sign the messages they send, and how a repeated request is recognised, so that no check is ordered twice."
  ],
  E_SIGNATURE: [
    "Which kind of signature their service gives, and that it is accepted for employment letters where you hire.",
    "An agreement on data processing: where letters are kept and when they are deleted.",
    "The API papers, a test account and the keys: how to send a letter, read its status and fetch the signed file.",
    "How they sign the messages they send, and how a repeated request is recognised, so that no letter goes out twice."
  ]
};
export interface HrServiceConnectionView {
  provider: string;
  name: string;
  test: boolean;
  connectedAt: string;
  connectedBy: HrOrgPerson | null;
  testedAt: string | null;
  /** "OK", an error code, or null while it was never tested. */
  testCode: "OK" | HrServiceErrorCode | null;
  /** Values that are no secret, and which secrets are stored. */
  values: Record<string, string>;
  secretsSet: string[];
  /** false: this server no longer offers it, so nothing is sent. */
  working: boolean;
  /** How many items are still with it. */
  open: number;
  /** What the service calls when something changes. */
  webhookUrl: string;
  version: number;
}
export interface HrServiceKindSetup {
  kind: HrServiceKind;
  connection: HrServiceConnectionView | null;
  providers: HrServiceProviderView[];
  vendors: HrServiceVendor[];
}
/** Something a service still holds and has to delete or take down. No name: only what is needed to find it there. */
export interface HrServiceLeftover {
  id: string;
  kind: HrServiceKind;
  provider: string;
  service: string;
  /** What the service calls it. null: it never confirmed it; `ourReference` went along with it. */
  reference: string | null;
  ourReference: string;
  /** It was sent again after a lost answer: next to the one with the reference there may be another one, under `ourReference`. */
  maybeAnother: boolean;
  since: string;
  /** TRYING: the application goes on asking. LEFT: a person has to do it. */
  state: "TRYING" | "LEFT";
  tries: number;
  code: HrServiceErrorCode | null;
}
export interface HrServiceLeft {
  left: HrServiceLeftover[];
}
export interface HrServiceSetup extends HrServiceLeft {
  kinds: HrServiceKindSetup[];
  /** A board is connected, and there is no privacy notice for the people who apply there. */
  noticeMissing: boolean;
  /** Keys stay with a super admin. */
  can: { change: boolean };
}
/** The signing key is in the answer that made it, once. */
export interface HrServiceSetupSaved {
  setup: HrServiceSetup;
  webhookSecret: string | null;
}
/** The person has read that something is still to be deleted at the service, and does that by hand. */
const leaveBehind = z.boolean().optional();
export const hrServiceDisconnectSchema = hrStrictObject({ version: hrSeenVersion, leaveBehind });
export const hrServiceConnectSchema = hrStrictObject({
  version: hrSeenVersion,
  leaveBehind,
  /** Asked with new keys while the service still holds something (409 HR_SERVICE_SAME_ACCOUNT). */
  sameAccount: z.boolean().optional(),
  provider: z.string("Choose a service.").min(1, "Choose a service.").max(40),
  /** A secret left empty keeps the stored one. */
  values: z.record(z.string().max(40), z.string().trim().max(2000, "Use 2000 characters or fewer."))
});
export type HrServiceConnect = z.infer<typeof hrServiceConnectSchema>;

export interface HrServiceLogRow {
  id: string;
  at: string;
  direction: "OUT" | "IN" | "HERE";
  action: HrServiceAction;
  outcome: HrServiceOutcome;
  code: HrServiceErrorCode | null;
}
