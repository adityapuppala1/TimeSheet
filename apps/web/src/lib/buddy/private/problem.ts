/** WHAT: why Private chat did not do something. The screens choose their sentence by `code`; there is never text of a message in it. */

export type PrivateProblemCode =
  /** The server gave a security key for this person that isn't theirs. Private chat stops until an honest answer comes. */
  | "OWN_KEYS"
  /** This device has not been accepted by the person's main device yet. */
  | "NOT_JOINED"
  /** This device has set up the identity already. */
  | "ALREADY_SET_UP"
  /** The keys that sign other devices are not on this device. */
  | "NOT_MAIN"
  /** The server has no identity for `person`. */
  | "NO_KEYS"
  /** The identity of `person` is not the one this device wrote down, or not the one that was on the screen. */
  | "IDENTITY_CHANGED"
  /** Somebody said "They don't match" about `person`. */
  | "NUMBERS_DIFFER"
  /** Numbers were compared with `person` before, so the new identity has to be compared as well. */
  | "MUST_COMPARE"
  /** The server named `device` for `person`, who has not confirmed it. */
  | "UNCONFIRMED_DEVICE"
  /** The keys of `device` are not the ones the person compared. */
  | "DEVICE_CHANGED"
  | "NOBODY_TO_SEND_TO"
  /** No session with `device`: the server gave no key for it. */
  | "NOT_SEALED"
  | "NOT_A_MESSAGE"
  /** The chat is not one with this person: the server named somebody else for its number, or doesn't list it. Nothing was done. */
  | "WRONG_CHAT"
  /** There is nothing on this device, or the library's half is gone: the browser's data was cleared. */
  | "NO_STORE"
  /** Something this device wrote down is missing or was changed. It can't know any more whom it trusted: only "Remove this device" helps. */
  | "DAMAGED"
  /** The two halves of the storage key don't open what is here. */
  | "WRONG_SHARE"
  /** Another tab holds the keys now, or the person signed out. */
  | "CLOSED"
  /** The library couldn't be loaded, or not in time. The browser doesn't try again before the page is loaded anew: "Reload the page." */
  | "NOT_LOADED";

export class PrivateProblem extends Error {
  constructor(
    readonly code: PrivateProblemCode,
    readonly about: { person?: string; device?: string } = {}
  ) {
    super(code);
    this.name = "PrivateProblem";
  }
}
