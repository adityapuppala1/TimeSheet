/** WHAT: how a request of Private chat fails. It holds the server's code and sentence, and never anything of the request. */
import { BUDDY_PRIVATE_CODES } from "@timesheet/shared";

/** No answer came, not in time, or not one of our server: nobody knows whether it did what was asked. */
export const NO_ANSWER = "NO_ANSWER";
/** Another person has signed in in this browser. */
export const OTHER_PERSON = "OTHER_PERSON";

/** A wait that the server asks for. Shorter would be answered the same again, and longer would be a way to silence a chat. */
const WAIT_MS = { min: 1_200, max: 5 * 60_000 } as const;
const SAY_MAX = 500;

export class PrivateRefusal extends Error {
  override name = "PrivateRefusal";
  constructor(
    /** Of BUDDY_PRIVATE_CODES, another code of the server, NO_ANSWER or OTHER_PERSON. */
    readonly code: string,
    /** undefined: there was no answer. */
    readonly status?: number,
    /** The server's sentence, to be shown as it is. */
    readonly say?: string,
    readonly details: Readonly<Record<string, unknown>> = {}
  ) {
    super(code);
  }
  /** The server looked at it and said no. Anything else may work later, or may have worked. */
  get final(): boolean {
    return this.status !== undefined && this.status < 500 && ![401, 408, 429].includes(this.status);
  }
  get retryAfterMs(): number | undefined {
    const seconds = Number(this.details.retryAfterSeconds);
    return seconds > 0 ? Math.min(Math.max(seconds * 1000, WAIT_MS.min), WAIT_MS.max) : undefined;
  }
}

/** Private chat is off for this person, and every address there answers the same. */
export const isOff = (error: unknown): boolean => error instanceof PrivateRefusal && error.code === BUDDY_PRIVATE_CODES.NOT_FOUND;

/** Of what the client threw. A proxy's error page has none of the fields of ours. */
export function refusalOf(error: unknown): PrivateRefusal {
  if (error instanceof PrivateRefusal) return error;
  const { response } = error as { response?: { status?: number; data?: unknown } };
  if (!response?.status) return new PrivateRefusal(NO_ANSWER);
  const { code, message, details } = (typeof response.data === "object" && response.data ? response.data : {}) as Record<string, unknown>;
  return new PrivateRefusal(
    typeof code === "string" && /^\w{1,80}$/.test(code) ? code : `HTTP_${response.status}`,
    response.status,
    typeof message === "string" && message.length <= SAY_MAX ? message : undefined,
    typeof details === "object" && details && !Array.isArray(details) ? (details as Record<string, unknown>) : {}
  );
}
